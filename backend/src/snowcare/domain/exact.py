"""Exact search for the best clearance order of a single machine, to measure how far the heuristics are from it.

SnowCare's planner is a heuristic (a greedy score plus a four-candidate shift lookahead) and is never claimed to
be optimal. On small single-machine instances an exhaustive search is affordable. It answers the question "how
much better could any order have been under the same model?" exactly, so the gap can be reported instead of
guessed.

Model and objective are the planner's own. A decision is "clear this feasible blocked segment next", where
feasible means reachable over passable roads and finishable within the shift, with the same travel, setup and
clearing estimates. The objective is :func:`snowcare.domain.simulate.shift_value`: urgency-weighted access (late
access discounted), then time-critical requirements on time, then the number restored. With one machine there is
nothing to gain by waiting, so every order of feasible clearances is enumerated, depth-first, with a bound that
never cuts off an optimal order (see :func:`_upper_bound`).

The result is exact **only** for this model and objective, and only for one machine. It says nothing about real
roads, and nothing about several machines, where the search space also includes which machine does what.
"""

from __future__ import annotations

from dataclasses import dataclass

from snowcare.domain.clearance import travel_minutes
from snowcare.domain.engine import complete_action, start_action
from snowcare.domain.models import Scenario
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import (
    PlanState,
    Policy,
    _facility_node,
    active_requirements,
    evaluate_candidates,
    initial_state,
)
from snowcare.domain.simulate import compute_metrics, shift_value


@dataclass
class ExactResult:
    value: tuple                       # shift_value of the best order found
    order: list[str]                   # segment IDs of that order
    nodes: int                         # search nodes expanded
    complete: bool                     # False if the node limit stopped the search (then value is a lower bound)
    leaves: int = 0
    pruned: int = 0


class ExactSearchError(ValueError):
    pass


def _min_patient_travel(scenario: Scenario, network: RoadNetwork) -> dict[str, float | None]:
    """Fastest possible patient journey per requirement if every road were open (None: no route at all)."""
    everything = set(network.segments)
    speed = scenario.parameters.patient_travel_speed_kmh
    out: dict[str, float | None] = {}
    for r in active_requirements(scenario):
        route = network.shortest_route(r.origin_node, _facility_node(scenario, r), everything)
        out[r.id] = None if route is None else travel_minutes(route.length_m, speed)
    return out


def _upper_bound(scenario: Scenario, state: PlanState, clock: float, min_travel: dict[str, float | None]) -> float:
    """Largest urgency-weighted access any continuation could reach from ``state``.

    In a replay, access is only ever gained, and a restored requirement keeps the value it was given, so that
    part is fixed. A requirement not yet restored can at best be restored at the machine's current clock and
    then travelled by the fastest route over a fully open network: if even that misses its deadline it can
    earn only the late value, and with no route at all, nothing. Every term over-estimates, so pruning on the
    bound never discards an order that could be optimal.
    """
    weights = scenario.parameters.urgency_weights
    late = scenario.parameters.late_access_value
    total = 0.0
    for r in active_requirements(scenario):
        a = state.access[r.id]
        w = weights[r.urgency]
        if a.initially_accessible:
            continue
        if a.accessible:
            total += w * (1.0 if a.meets_deadline else late)
        elif min_travel[r.id] is not None:
            total += w if clock + min_travel[r.id] <= r.deadline_min + 1e-9 else w * late
    return total


def best_single_machine_order(scenario: Scenario, node_limit: int = 250_000, prune: bool = True) -> ExactResult:
    """Exhaustive branch-and-bound over clearance orders for a scenario with exactly one available machine."""
    machines = [m for m in scenario.machines if m.available]
    if len(machines) != 1:
        raise ExactSearchError("exact search is implemented for exactly one available machine")
    mid = machines[0].id
    network = RoadNetwork(scenario)
    root = initial_state(scenario, network)
    min_travel = _min_patient_travel(scenario, network)

    best: list = [None, []]  # value, order
    stats = {"nodes": 0, "leaves": 0, "pruned": 0, "stopped": False}

    def dfs(state: PlanState, order: list[str]) -> None:
        if stats["nodes"] >= node_limit:
            stats["stopped"] = True
            return
        stats["nodes"] += 1
        here = shift_value(compute_metrics(scenario, state, []))
        if best[0] is None or here > best[0]:
            best[0], best[1] = here, list(order)
        # Every feasible clearance, whatever its benefit; the policy only orders the list, which does not matter here.
        cands = evaluate_candidates(scenario, network, state, mid, Policy.baseline).feasible
        if not cands:
            stats["leaves"] += 1
            return
        bound = _upper_bound(scenario, state, state.machines[mid].clock_min, min_travel)
        if prune and best[0] is not None and bound < best[0][0] - 1e-9:
            stats["pruned"] += 1
            return
        for cand in cands:
            nxt = state.model_copy(deep=True)
            act = cand.model_copy(deep=True)
            act.id = f"EX-{len(order) + 1:03d}"
            start_action(nxt, act)
            complete_action(scenario, network, nxt, act)
            dfs(nxt, [*order, cand.segment_id])
            if stats["stopped"]:
                return

    dfs(root, [])
    return ExactResult(value=best[0], order=best[1], nodes=stats["nodes"], complete=not stats["stopped"],
                       leaves=stats["leaves"], pruned=stats["pruned"])
