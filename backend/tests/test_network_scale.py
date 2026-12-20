"""Connectivity shortcut correctness and a performance guard on a larger synthetic network."""

from __future__ import annotations

import random
import time

from conftest import build, machine, node, req, seg

from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy
from snowcare.domain.simulate import simulate


def _grid(n: int, seed: int, blocked_share: float = 0.35):
    rnd = random.Random(seed)
    nodes = {(i, j): node(f"n{i}_{j}", i * 2, j * 2, kind="village" if (i * j) % 7 == 3 else "junction")
             for i in range(n) for j in range(n)}
    nodes[(0, 0)] = node("H", 0, 0, kind="facility_access")
    segs, k = [], 0
    for (i, j), a in nodes.items():
        for di, dj in ((1, 0), (0, 1)):
            b = nodes.get((i + di, j + dj))
            if b:
                k += 1
                segs.append(seg(f"s{k}", a, b, blocked=rnd.random() < blocked_share,
                                depth=round(rnd.uniform(0.1, 0.6), 2), cls=rnd.choice(["NH", "SH", "MDR", "ODR", "VR"])))
    villages = [v for v in nodes.values() if v["kind"] == "village"][:25]
    reqs = [req(f"P{i}", v["id"], urgency=rnd.choice(["critical", "high", "moderate"]), deadline=rnd.choice([240, 480, 720]))
            for i, v in enumerate(villages)]
    return build(list(nodes.values()), segs, machines=[machine(f"M{i}", "H") for i in range(3)], requirements=reqs, sid=f"grid{n}")


def test_components_agree_with_shortest_route_existence():
    for seed in range(5):
        sc = _grid(7, seed)
        net = RoadNetwork(sc)
        rnd = random.Random(seed)
        ids = list(net.segments)
        for _ in range(10):
            passable = {s for s in ids if rnd.random() < 0.5}
            comp = net.components(passable)
            for _ in range(15):
                a, b = rnd.sample(list(net.nodes), 2)
                assert (comp[a] == comp[b]) == (net.shortest_route(a, b, passable) is not None)


def test_planner_scales_to_a_few_hundred_road_segments():
    sc = _grid(16, 1)  # 256 places, 480 segments, ~160 blocked, 25 requirements, 3 machines
    start = time.perf_counter()
    res = simulate(sc, Policy.snowcare)
    elapsed = time.perf_counter() - start
    assert res.actions, "the planner should find work on this network"
    assert elapsed < 20, f"simulation took {elapsed:.1f} s"  # generous: ~1 s on a laptop-class CPU


def test_mapped_roads_carry_terrain_from_the_elevation_model():
    """Terrain from Copernicus DEM GLO-30 is attached per mapped road, attributed, and plausible for Kupwara."""
    from snowcare import scenarios

    sc = scenarios.get("kupwara-mapped")
    assert all(s.terrain is not None for s in sc.segments)
    for s in sc.segments:
        t = s.terrain
        assert 1400 < t.elev_min_m <= t.elev_max_m < 3000  # Kupwara town is about 1,615 m above sea level
        assert t.elev_min_m <= min(t.elev_from_m, t.elev_to_m) and max(t.elev_from_m, t.elev_to_m) <= t.elev_max_m
        assert 0 <= t.max_grade_pct < 40 and len(t.profile_m) == 16
        assert "Copernicus" in t.source
    assert "Copernicus" in sc.meta.provenance.licence and "Airbus" in sc.meta.provenance.licence
    # The schematic scenarios have no terrain rather than invented terrain.
    assert all(s.terrain is None for s in scenarios.get("kupwara-1m").segments)


def test_cutoff_explanations_scale_to_a_larger_network():
    from snowcare.domain.cutoff import cutoff_reasons
    from snowcare.domain.planner import initial_state

    sc = _grid(30, 2, blocked_share=0.6)  # 900 places, ~1,740 segments, 25 requirements
    net = RoadNetwork(sc)
    st = initial_state(sc, net)
    start = time.perf_counter()
    out = cutoff_reasons(sc, net, st)
    elapsed = time.perf_counter() - start
    assert out, "some villages are cut off on this network"
    assert elapsed < 2, f"cut-off explanations took {elapsed:.2f} s"  # computed on every session view
