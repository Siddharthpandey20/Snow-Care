"""Road network graph built on NetworkX.

The graph is an undirected ``MultiGraph`` whose edge keys are stable segment
IDs, so parallel roads between the same junctions are kept distinct. Edge
passability is never stored on the graph itself: callers pass the set of
currently passable segment IDs, which keeps the graph immutable and lets the
planner evaluate hypothetical states ("what if KUP-014 were cleared?")
without copying it.
"""

from __future__ import annotations

from collections.abc import Callable, Collection, Iterator, Mapping
from dataclasses import dataclass, field

import networkx as nx

from snowcare.domain.geo import haversine_m
from snowcare.domain.models import RoadSegment, Scenario

ENDPOINT_TOLERANCE_M = 75.0


class NetworkValidationError(ValueError):
    pass


@dataclass(frozen=True)
class Route:
    distance_m: float  # time-equivalent: a partially passable segment counts as length / speed factor
    node_ids: tuple[str, ...]
    segment_ids: tuple[str, ...]
    physical_m: float | None = None  # actual length along the route; equals distance_m without slow roads

    @property
    def length_m(self) -> float:
        return self.distance_m if self.physical_m is None else self.physical_m


@dataclass
class NetworkReport:
    nodes: int
    segments: int
    components: int
    isolated_nodes: list[str] = field(default_factory=list)
    possible_duplicates: list[tuple[str, str]] = field(default_factory=list)
    total_length_km: float = 0.0


EdgeCost = Callable[[RoadSegment], float | None]


class LazyRoutes(Mapping[str, "Route"]):
    """Shortest-path results from one source; a Route object is built only when it is read."""

    def __init__(self, network: RoadNetwork, paths: dict[str, list[str]], cost: EdgeCost,
                 slow: dict[str, float] | None = None):
        self._network, self._paths, self._cost, self._slow = network, paths, cost, slow
        self._built: dict[str, Route] = {}

    def __getitem__(self, node: str) -> Route:
        built = self._built
        if node in built:
            return built[node]
        # Dijkstra paths are prefix-consistent (path[v] == path[parent] + [v]), so each route extends its
        # parent's. Sums accumulate in path order, exactly as Network._route would add them.
        path = self._paths[node]
        start = len(path) - 1
        while start > 0 and path[start] not in built:
            start -= 1
        if start == 0 and path[0] not in built:
            built[path[0]] = Route(0, (path[0],), (), physical_m=0)  # ints, as sum() over an empty path gives
        net, slow = self._network, self._slow or {}
        for i in range(start + 1, len(path)):
            prev = built[path[i - 1]]
            key = net._best_key(path[i - 1], path[i], self._cost)
            length = net.segments[key].effective_length_m
            built[path[i]] = Route(
                distance_m=prev.distance_m + length / slow.get(key, 1.0),
                node_ids=prev.node_ids + (path[i],),
                segment_ids=prev.segment_ids + (key,),
                physical_m=prev.physical_m + length,
            )
        return built[node]

    def __contains__(self, node: object) -> bool:
        return node in self._paths

    def __iter__(self) -> Iterator[str]:
        return iter(self._paths)

    def __len__(self) -> int:
        return len(self._paths)


class RoadNetwork:
    def __init__(self, scenario: Scenario):
        self.scenario = scenario
        self.nodes = {n.id: n for n in scenario.nodes}
        self.segments: dict[str, RoadSegment] = {s.id: s for s in scenario.segments}
        self.graph = nx.MultiGraph()
        for n in scenario.nodes:
            self.graph.add_node(n.id)
        for s in sorted(scenario.segments, key=lambda s: s.id):
            self._validate_geometry(s)
            self.graph.add_edge(s.from_node, s.to_node, key=s.id, length_m=s.effective_length_m)

    def _validate_geometry(self, s: RoadSegment) -> None:
        a, b = self.nodes[s.from_node], self.nodes[s.to_node]
        start, end = s.geometry[0], s.geometry[-1]
        forward = max(haversine_m(start, (a.lon, a.lat)), haversine_m(end, (b.lon, b.lat)))
        backward = max(haversine_m(start, (b.lon, b.lat)), haversine_m(end, (a.lon, a.lat)))
        if min(forward, backward) > ENDPOINT_TOLERANCE_M:
            raise NetworkValidationError(
                f"segment {s.id} geometry endpoints are {min(forward, backward):.0f} m from its "
                f"nodes {s.from_node}/{s.to_node} (tolerance {ENDPOINT_TOLERANCE_M:.0f} m)"
            )

    # ------------------------------------------------------------------ routing
    def _weight(self, cost: EdgeCost) -> Callable:
        segments = self.segments

        def weight(_u: str, _v: str, keyed: dict) -> float | None:
            best = None
            for key in keyed:
                c = cost(segments[key])
                if c is not None and (best is None or c < best):
                    best = c
            return best

        return weight

    def _best_key(self, u: str, v: str, cost: EdgeCost) -> str:
        options = []
        for key in self.graph[u][v]:
            c = cost(self.segments[key])
            if c is not None:
                options.append((c, key))
        return min(options)[1]

    def _route(self, node_path: list[str], cost: EdgeCost, slow: dict[str, float] | None = None) -> Route:
        seg_ids = tuple(self._best_key(node_path[i], node_path[i + 1], cost) for i in range(len(node_path) - 1))
        physical = sum(self.segments[k].effective_length_m for k in seg_ids)
        slow = slow or {}
        dist = sum(self.segments[k].effective_length_m / slow.get(k, 1.0) for k in seg_ids)
        return Route(distance_m=dist, node_ids=tuple(node_path), segment_ids=seg_ids, physical_m=physical)

    def components(self, passable: Collection[str]) -> dict[str, str]:
        """Map each node to a representative of its connected part over ``passable`` segments (union-find).

        Two nodes are connected by some passable route iff they map to the same representative.
        Much cheaper than a shortest-path search when only existence matters.
        """
        parent = {n: n for n in self.graph.nodes}

        def find(x: str) -> str:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for sid in passable:
            seg = self.segments.get(sid)
            if seg is None:
                continue
            a, b = find(seg.from_node), find(seg.to_node)
            if a != b:
                parent[a] = b
        return {n: find(n) for n in parent}

    def passable_cost(self, passable: Collection[str]) -> EdgeCost:
        slow: dict[str, float] = getattr(passable, "slow", None) or {}
        if not slow:
            return lambda s: s.effective_length_m if s.id in passable else None
        return lambda s: (s.effective_length_m / slow.get(s.id, 1.0)) if s.id in passable else None

    def shortest_route(self, source: str, target: str, passable: Collection[str]) -> Route | None:
        """Shortest route using only passable segments, or ``None`` if none exists."""
        if source == target:
            return Route(0.0, (source,), ())
        cost = self.passable_cost(passable)
        try:
            path = nx.dijkstra_path(self.graph, source, target, weight=self._weight(cost))
        except nx.NetworkXNoPath:
            return None
        return self._route(path, cost, getattr(passable, "slow", None))

    def routes_from(self, source: str, passable: Collection[str]) -> Mapping[str, Route]:
        """Shortest passable routes from ``source`` to every reachable node (built on access)."""
        cost = self.passable_cost(passable)
        _, paths = nx.single_source_dijkstra(self.graph, source, weight=self._weight(cost))
        return LazyRoutes(self, paths, cost, getattr(passable, "slow", None))

    def cheapest_route(self, source: str, target: str, cost: EdgeCost) -> Route | None:
        """Route minimising an arbitrary per-segment cost (``None`` = impassable)."""
        if source == target:
            return Route(0.0, (source,), ())
        try:
            path = nx.dijkstra_path(self.graph, source, target, weight=self._weight(cost))
        except nx.NetworkXNoPath:
            return None
        return self._route(path, cost)

    def cheapest_routes_from(self, source: str, cost: EdgeCost) -> Mapping[str, Route]:
        """Routes minimising an arbitrary per-segment cost from ``source`` to every reachable node."""
        _, paths = nx.single_source_dijkstra(self.graph, source, weight=self._weight(cost))
        return LazyRoutes(self, paths, cost)

    # ------------------------------------------------------------------ quality
    def report(self) -> NetworkReport:
        comps = list(nx.connected_components(self.graph))
        isolated = sorted(n for n in self.graph.nodes if self.graph.degree(n) == 0)
        dupes: list[tuple[str, str]] = []
        for u, v in {tuple(sorted((u, v))) for u, v, _ in self.graph.edges(keys=True)}:
            keys = sorted(self.graph[u][v])
            for i in range(len(keys)):
                for j in range(i + 1, len(keys)):
                    a, b = self.segments[keys[i]], self.segments[keys[j]]
                    if abs(a.effective_length_m - b.effective_length_m) <= 0.05 * max(
                        a.effective_length_m, b.effective_length_m
                    ):
                        dupes.append((a.id, b.id))
        return NetworkReport(
            nodes=self.graph.number_of_nodes(),
            segments=self.graph.number_of_edges(),
            components=len(comps),
            isolated_nodes=isolated,
            possible_duplicates=sorted(dupes),
            total_length_km=round(sum(s.effective_length_m for s in self.segments.values()) / 1000, 3),
        )
