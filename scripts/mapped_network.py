"""Build a SnowCare road network from the committed Overture Maps snapshot (pure Python, deterministic).

Used by scripts/build_scenarios.py for the `kupwara-mapped` scenario. Topology comes from Overture's
own connectors (shared junction IDs), so no endpoint snapping is needed. Steps, each counted in the
report:

1. keep drivable road classes inside the build box; split each Overture segment at its connectors;
2. keep the largest connected component (the others are listed);
3. snap anchors (villages, facilities, depots) to the nearest junction, refusing anything farther
   than ANCHOR_MAX_M;
4. prune dead-end stubs shorter than STUB_M that serve no anchor, repeatedly;
5. merge chains through degree-2 junctions when both sides have the same class (keeps the planning
   graph small without changing any route length);
6. validate: one component, no zero-length links, no self-loops, every anchor on the graph.

The result is road lines as mapped by OpenStreetMap contributors and TomTom. It is not a
road-authority dataset, and nothing in it describes width, snow or winter closure.
"""

from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend" / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

from ingest_roads import map_class  # noqa: E402
from snowcare.domain.geo import haversine_m, line_length_m  # noqa: E402

SNAPSHOT = ROOT / "data" / "sources" / "overture-kupwara.json"
BOX = (74.03, 34.455, 74.275, 34.55)  # Chowkibal (west) to Kupwara (east), south of the LoC sector
DRIVABLE = {"trunk", "primary", "secondary", "tertiary", "unclassified", "track"}
STUB_M = 800.0
ANCHOR_MAX_M = 500.0


def cut(coords: list[list[float]], f0: float, f1: float) -> list[list[float]]:
    """Sub-line between two fractions of the geodesic length."""
    seg = [haversine_m(a, b) for a, b in zip(coords, coords[1:])]
    total = sum(seg)
    d0, d1 = f0 * total, f1 * total
    out: list[list[float]] = []
    acc = 0.0

    def at(i: int, d: float) -> list[float]:
        a, b = coords[i], coords[i + 1]
        t = 0.0 if seg[i] == 0 else (d - acc) / seg[i]
        return [round(a[0] + (b[0] - a[0]) * t, 6), round(a[1] + (b[1] - a[1]) * t, 6)]

    for i, s in enumerate(seg):
        lo, hi = acc, acc + s
        if hi >= d0 and lo <= d1:
            if not out:
                out.append(at(i, max(d0, lo)))
            if hi <= d1:
                out.append(list(coords[i + 1]))
            else:
                out.append(at(i, d1))
                break
        acc = hi
    dedup = [out[0]] if out else []
    for p in out[1:]:
        if p != dedup[-1]:
            dedup.append(p)
    return dedup


def _inside(coords) -> bool:
    w, s, e, n = BOX
    return all(w <= x <= e and s <= y <= n for x, y in coords)


def build(snapshot: dict, anchors: dict[str, tuple[float, float]]) -> tuple[dict, list[dict], dict[str, str], dict]:
    """Return (nodes by id, links, anchor -> node id, report)."""
    report: Counter = Counter()
    edges: dict[int, dict] = {}
    adj: dict[str, set[int]] = defaultdict(set)
    pos: dict[str, list[float]] = {}
    eid = 0
    for s in snapshot["segments"]:
        report["segments_in_snapshot"] += 1
        if s["class"] not in DRIVABLE:
            report[f"dropped_class_{s['class']}"] += 1
            continue
        if not _inside(s["geometry"]):
            report["dropped_outside_box"] += 1
            continue
        cons = sorted(s["connectors"], key=lambda c: c["at"])
        for a, b in zip(cons, cons[1:]):
            if b["at"] <= a["at"] or a["id"] == b["id"]:
                continue
            g = cut(s["geometry"], a["at"], b["at"])
            if len(g) < 2 or line_length_m(g) < 1.0:
                report["dropped_zero_length"] += 1
                continue
            pos.setdefault(a["id"], g[0])
            pos.setdefault(b["id"], g[-1])
            g[0], g[-1] = pos[a["id"]], pos[b["id"]]
            edges[eid] = {"u": a["id"], "v": b["id"], "cls": s["class"], "name": s["name"], "geom": g,
                          "len": line_length_m(g), "sources": s["sources"], "overture": [s["id"]]}
            adj[a["id"]].add(eid)
            adj[b["id"]].add(eid)
            eid += 1
    report["links_after_split"] = len(edges)

    # Largest connected component.
    seen: set[str] = set()
    comps = []
    for start in sorted(adj):
        if start in seen:
            continue
        comp, stack = set(), [start]
        while stack:
            n = stack.pop()
            if n in comp:
                continue
            comp.add(n)
            for e in adj[n]:
                stack.append(edges[e]["v"] if edges[e]["u"] == n else edges[e]["u"])
        seen |= comp
        comps.append(comp)
    comps.sort(key=len, reverse=True)
    keep = comps[0]
    report["components_found"] = len(comps)
    report["junctions_dropped_in_minor_components"] = sum(len(c) for c in comps[1:])
    for e in [e for e, d in edges.items() if d["u"] not in keep]:
        d = edges.pop(e)
        adj[d["u"]].discard(e)
        adj[d["v"]].discard(e)
    for n in [n for n in adj if n not in keep]:
        del adj[n]

    # Anchors to nearest junction.
    snapped: dict[str, str] = {}
    snap_m: dict[str, float] = {}
    for name, (lon, lat) in anchors.items():
        best = min(keep, key=lambda n: (haversine_m((lon, lat), pos[n]), n))
        dist = haversine_m((lon, lat), pos[best])
        if dist > ANCHOR_MAX_M:
            raise ValueError(f"anchor {name} is {dist:.0f} m from the nearest mapped junction (limit {ANCHOR_MAX_M:.0f} m)")
        snapped[name], snap_m[name] = best, round(dist)
    protected = set(snapped.values())

    def other(e: int, n: str) -> str:
        return edges[e]["v"] if edges[e]["u"] == n else edges[e]["u"]

    # Prune short stubs that serve no anchor.
    changed = True
    while changed:
        changed = False
        for n in sorted(adj):
            if n in adj and len(adj[n]) == 1 and n not in protected:
                (e,) = adj[n]
                if edges[e]["len"] < STUB_M:
                    m = other(e, n)
                    adj[m].discard(e)
                    del adj[n]
                    edges.pop(e)
                    report["stubs_pruned"] += 1
                    changed = True

    # Merge degree-2 chains of the same class.
    changed = True
    while changed:
        changed = False
        for n in sorted(adj):
            if n not in adj or n in protected or len(adj[n]) != 2:
                continue
            e1, e2 = sorted(adj[n])
            d1, d2 = edges[e1], edges[e2]
            a, b = other(e1, n), other(e2, n)
            if d1["cls"] != d2["cls"] or a == b or a == n or b == n:
                continue
            g1 = d1["geom"] if d1["v"] == n else d1["geom"][::-1]  # ends at n
            g2 = d2["geom"] if d2["u"] == n else d2["geom"][::-1]  # starts at n
            merged = {"u": a, "v": b, "cls": d1["cls"], "name": d1["name"] or d2["name"], "geom": g1 + g2[1:],
                      "len": d1["len"] + d2["len"], "sources": sorted(set(d1["sources"]) | set(d2["sources"])),
                      "overture": d1["overture"] + d2["overture"]}
            for e in (e1, e2):
                edges.pop(e)
                adj[a].discard(e)
                adj[b].discard(e)
            del adj[n]
            edges[eid] = merged
            adj[a].add(eid)
            adj[b].add(eid)
            eid += 1
            report["chains_merged"] += 1
            changed = True

    # Parallel duplicates: two links joining the same junctions with lengths within 5 % (e.g. both
    # carriageways or a road mapped twice). Keep the higher class / shorter one; count the rest.
    by_pair: dict[tuple[str, str], list[int]] = defaultdict(list)
    for e, d in edges.items():
        by_pair[tuple(sorted((d["u"], d["v"])))].append(e)
    rank = {c: i for i, c in enumerate(["trunk", "primary", "secondary", "tertiary", "unclassified", "track"])}
    for pair, es in sorted(by_pair.items()):
        es = sorted(es, key=lambda e: (rank[edges[e]["cls"]], edges[e]["len"], e))
        for e in es[1:]:
            if abs(edges[e]["len"] - edges[es[0]]["len"]) <= 0.05 * max(edges[e]["len"], edges[es[0]]["len"]):
                d = edges.pop(e)
                adj[d["u"]].discard(e)
                adj[d["v"]].discard(e)
                report["parallel_duplicates_dropped"] += 1

    # Validate.
    assert all(d["u"] != d["v"] for d in edges.values()), "self-loop"
    assert all(d["len"] >= 1.0 for d in edges.values()), "zero-length link"
    assert protected <= set(adj), "anchor lost"

    # Stable IDs: order by geometry midpoint west to east.
    used = sorted(adj, key=lambda n: (round(pos[n][0], 6), round(pos[n][1], 6), n))
    nid = {n: f"J{i + 1:03d}" for i, n in enumerate(used)}
    nodes = {nid[n]: {"id": nid[n], "lon": pos[n][0], "lat": pos[n][1], "overture_connector": n} for n in used}
    links = []
    for d in sorted(edges.values(), key=lambda d: (min(nid[d["u"]], nid[d["v"]]), max(nid[d["u"]], nid[d["v"]]), round(d["len"]))):
        links.append({**d, "u": nid[d["u"]], "v": nid[d["v"]], "road_class": map_class(d["cls"]) or "VR"})
    km = Counter()
    for d in links:
        km[d["cls"]] += d["len"] / 1000
    report_out = {
        "counts": dict(sorted(report.items())),
        "junctions": len(nodes),
        "links": len(links),
        "km_by_source_class": {k: round(v, 1) for k, v in sorted(km.items())},
        "anchor_snap_m": snap_m,
    }
    return nodes, links, {k: nid[v] for k, v in snapped.items()}, report_out


def load_snapshot() -> dict:
    return json.loads(SNAPSHOT.read_text(encoding="utf-8"))
