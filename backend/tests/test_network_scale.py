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
