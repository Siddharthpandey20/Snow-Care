import pytest
from conftest import build, machine, node, req, seg

from snowcare import scenarios
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy
from snowcare.domain.simulate import compare, simulate


def two_branch():
    """Depot at the centre: an SH branch to nowhere vs a VR branch to a critical patient."""
    D = node("D", 0)
    H = node("H", 0, 1, kind="facility_access")
    S1, S2 = node("S1", 1), node("S2", 2)
    V = node("V", -1, kind="village")
    return build(
        [D, H, S1, S2, V],
        [
            seg("dh", D, H, blocked=False),
            seg("sh1", D, S1, cls="SH", depth=0.5, width=6),
            seg("sh2", S1, S2, cls="SH", depth=0.5, width=6),
            seg("vr", D, V, cls="VR", depth=0.6, width=3.5),
        ],
        machines=[machine(capacity=1500, shift=240)],
        requirements=[req("P1", "V", deadline=150)],
    )


def test_algorithm_recalculates_after_each_action(chain):
    res = simulate(chain, Policy.snowcare)
    assert [a.segment_id for a in res.actions] == ["s2", "s3"]
    # second action starts where the first one ended, at the time it ended
    a1, a2 = res.actions
    assert a2.start_node == a1.end_node == "A"
    assert a2.start_time_min == pytest.approx(a1.finish_time_min, abs=1e-3)
    assert res.access[0].accessible and res.access[0].restored_by_action == a2.id


def test_baseline_and_snowcare_receive_identical_inputs_and_differ_only_in_ranking():
    sc = two_branch()
    cmp = compare(sc)
    assert cmp.baseline.scenario_id == cmp.snowcare.scenario_id == sc.id
    assert cmp.baseline.actions[0].segment_id == "sh1"
    assert cmp.snowcare.actions[0].segment_id == "vr"
    assert cmp.snowcare.metrics.restored_before_deadline == 1
    assert cmp.baseline.metrics.restored_before_deadline == 0
    # Same time model: the same segment from the same position costs the same in both runs.
    est_b = next(a for a in cmp.baseline.actions if a.segment_id == "sh1").estimate
    est_s = simulate(sc, Policy.baseline).actions[0].estimate
    assert est_b == est_s


def test_deterministic_inputs_give_deterministic_outputs():
    sc = scenarios.get("kupwara-2m")
    a = compare(sc).model_dump_json()
    b = compare(sc).model_dump_json()
    assert a == b


def test_shift_limit_respected_in_simulation():
    for sid in ("kupwara-1m", "kupwara-2m", "control-aligned"):
        sc = scenarios.get(sid)
        for pol in Policy:
            res = simulate(sc, pol)
            shifts = {m.id: m.operating_time_min for m in sc.machines}
            for a in res.actions:
                assert a.finish_time_min <= shifts[a.machine_id] + 1e-6


def test_machines_never_overlap_on_segments_or_time():
    res = simulate(scenarios.get("kupwara-2m"), Policy.snowcare)
    segs = [a.segment_id for a in res.actions]
    assert len(segs) == len(set(segs))
    by_machine: dict[str, list] = {}
    for a in res.actions:
        by_machine.setdefault(a.machine_id, []).append(a)
    for acts in by_machine.values():
        acts.sort(key=lambda a: a.start_time_min)
        for prev, nxt in zip(acts, acts[1:]):
            assert nxt.start_time_min >= prev.finish_time_min - 1e-6
            assert nxt.start_node == prev.end_node


def test_every_action_is_reachable_from_previous_position():
    sc = scenarios.get("kupwara-1m")
    net = RoadNetwork(sc)
    res = simulate(sc, Policy.snowcare)
    cleared: set[str] = {s.id for s in sc.segments if s.status.value == "open"}
    for a in res.actions:
        assert a.approach_node in (net.segments[a.segment_id].from_node, net.segments[a.segment_id].to_node)
        for s in a.route_segment_ids:
            assert s in cleared, f"{a.id} drove over uncleared {s}"
        cleared.add(a.segment_id)


def test_control_scenario_shows_parity():
    cmp = compare(scenarios.get("control-aligned"))
    assert cmp.baseline.metrics.restored_before_deadline == cmp.snowcare.metrics.restored_before_deadline
    assert "same medical-access outcome" in cmp.verdict


def test_metrics_are_consistent():
    res = simulate(scenarios.get("kupwara-1m"), Policy.baseline)
    m = res.metrics
    assert m.restored_access + m.initially_accessible + m.still_unreachable == m.requirements_total
    assert m.total_operational_min == pytest.approx(m.total_clearance_min + m.total_travel_min, abs=0.05)
    assert 0 <= m.machine_utilisation <= 1


def test_bundled_scenarios_are_valid_and_labelled():
    all_sc = scenarios.load_all()
    assert {"kupwara-1m", "kupwara-2m", "control-aligned"} <= set(all_sc)
    for sc in all_sc.values():
        rep = RoadNetwork(sc).report()
        assert rep.components == 1 and not rep.possible_duplicates
        assert all(r.synthetic for r in sc.requirements)
        if sc.meta.provenance.geometry_status == "mapped":
            # Third-party mapped lines: never labelled verified, and every assumption stays synthetic.
            assert all(s.geometry_status.value == "mapped" for s in sc.segments)
            assert all(s.attribute_sources["snow_depth_m"].value == "synthetic" for s in sc.segments)
            assert all(s.attribute_sources["status"].value == "synthetic" for s in sc.segments)
            assert all("OpenStreetMap" in s.geometry_source or "TomTom" in s.geometry_source for s in sc.segments)
        else:
            assert sc.meta.provenance.geometry_status == "schematic"
            assert all(s.geometry_source == "schematic" for s in sc.segments)


def test_inactive_requirements_are_ignored(chain):
    sc = chain.model_copy(update={"requirements": [chain.requirements[0].model_copy(update={"active": False})]})
    res = simulate(sc, Policy.snowcare)
    assert res.metrics.requirements_total == 0
    assert all(a.fallback for a in res.actions)


def test_reported_length_scenario_uses_documented_road_length():
    from snowcare import scenarios as sc_mod

    sc = sc_mod.get("budnamal-reported-length")
    segs = {s.id: s for s in sc.segments}
    for sid in ("KUP-011", "KUP-012"):
        assert segs[sid].length_m == 10500.0
        assert segs[sid].attribute_sources["length_m"].value == "reconstructed"
        assert segs[sid].geometry_status.value == "reconstructed"
    short = sc_mod.get("kupwara-2m")
    s2 = {s.id: s for s in short.segments}
    assert s2["KUP-011"].length_m is None and s2["KUP-011"].effective_length_m < 3000
    assert all(m.operating_time_min == 1440 for m in sc.machines)
