"""Counterexamples for the greedy planner: cases a naive medical-access ranking gets wrong."""

from __future__ import annotations

from conftest import build, machine, node, req, seg

from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy, ReasonCode, evaluate_candidates, initial_state
from snowcare.domain.simulate import compare, simulate


def _access_gate():
    """The machine's depot is shut in. D-X (village road) is the only way towards the patient's road;
    D-Y is a national highway leading nowhere useful.

        Y —y(NH, blocked)— D —a(VR, blocked)— X —b(open)— H —v(VR, blocked)— V
    """
    Y, D, X = node("Y", -1), node("D", 0), node("X", 1)
    H, V = node("H", 2, kind="facility_access"), node("V", 2, -1, kind="village")
    return build(
        [Y, D, X, H, V],
        [
            seg("y", D, Y, cls="NH", depth=0.3),
            seg("a", D, X, depth=0.3),
            seg("b", X, H, blocked=False),
            seg("v", H, V, depth=0.3),
        ],
        machines=[machine()],
        requirements=[req("P1", "V", deadline=300)],
    )


def test_clearance_that_opens_machine_access_gets_credit():
    sc = _access_gate()
    net = RoadNetwork(sc)
    cands = evaluate_candidates(sc, net, initial_state(sc, net), "M1", Policy.snowcare)
    top = cands.best
    assert top.segment_id == "a", "the access road to the patient's blocked road must rank first"
    assert not top.fallback
    ben = top.beneficiaries[0]
    assert ben.requirement_id == "P1" and not ben.restores_now
    assert ben.remaining_clearances == ["v"]
    assert ReasonCode.ADVANCES_RESTORATION in top.reason_codes
    assert "machine access" in top.explanation


def test_access_credit_changes_the_simulated_outcome():
    sc = _access_gate()
    res = simulate(sc, Policy.snowcare)
    assert [a.segment_id for a in res.actions][:2] == ["a", "v"]
    p1 = next(a for a in res.access if a.requirement_id == "P1")
    assert p1.accessible and p1.meets_deadline
    base = simulate(sc, Policy.baseline)
    assert base.actions[0].segment_id == "y"  # road class first: the baseline is not rigged to lose


def test_unreachable_candidate_names_prerequisite_clearances():
    sc = _access_gate()
    net = RoadNetwork(sc)
    cands = evaluate_candidates(sc, net, initial_state(sc, net), "M1", Policy.snowcare)
    v = next(i for i in cands.infeasible if i.segment_id == "v")
    assert v.code == ReasonCode.UNREACHABLE
    assert v.prerequisites == ["a"]
    assert "a" in v.reason


def test_rejected_segment_is_avoided_by_restoration_plans():
    """Two routes to the village: short via s (rejected by the operator) and longer via l1+l2.
    After rejecting s, the planner must credit the alternative route instead of falling back."""
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    J, V, Z = node("J", 2, 1), node("V", 3, kind="village"), node("Z", -1)
    sc = build(
        [D, H, J, V, Z],
        [
            seg("d", D, H, blocked=False),
            seg("s", H, V, depth=0.2),
            seg("l1", H, J, depth=0.6, cls="ODR"),
            seg("l2", J, V, depth=0.6, cls="ODR"),
            seg("z", D, Z, cls="NH", depth=0.2),
        ],
        machines=[machine()],
        requirements=[req("P1", "V")],
        sid="alt",
    )
    net = RoadNetwork(sc)
    state = initial_state(sc, net)
    first = evaluate_candidates(sc, net, state, "M1", Policy.snowcare)
    assert first.best.segment_id == "s"
    after = evaluate_candidates(sc, net, state, "M1", Policy.snowcare, excluded={"s"})
    assert after.best.segment_id in {"l1", "l2"} and not after.best.fallback
    assert after.best.beneficiaries[0].remaining_clearances


def test_shared_road_credits_every_dependent_patient_once():
    """Three patients behind one road: one clearance, three beneficiaries, no double counting later."""
    D, H, V = node("D", 0), node("H", 1, kind="facility_access"), node("V", 2, kind="village")
    sc = build(
        [D, H, V],
        [seg("d", D, H, blocked=False), seg("s", H, V)],
        machines=[machine(), machine("M2")],
        requirements=[req("P1", "V"), req("P2", "V", urgency="high"), req("P3", "V", urgency="moderate")],
    )
    res = simulate(sc, Policy.snowcare)
    assert [a.segment_id for a in res.actions] == ["s"]
    assert len(res.actions[0].beneficiaries) == 3
    assert res.metrics.restored_access == 3


def test_control_with_no_medical_dependency_gives_identical_plans():
    sc = _access_gate()
    sc.requirements.clear()
    cmp = compare(sc)
    assert [a.segment_id for a in cmp.baseline.actions] == [a.segment_id for a in cmp.snowcare.actions]


def test_multi_step_plan_defers_to_a_better_placed_free_machine():
    """M1 sits at the far end and could reach V only via two clearances; M2 can restore V with one.
    M1 must not claim V for its long plan.

        D1 —a— X —b— V —c— H(D2)      (a, b, c blocked; W behind w needs only M1)
    """
    D1, X = node("D1", 0), node("X", 1)
    V, H = node("V", 2, kind="village"), node("H", 3, kind="facility_access")
    W = node("W", 0, 1, kind="village")
    sc = build(
        [D1, X, V, H, W],
        [
            seg("a", D1, X, depth=0.2),
            seg("b", X, V, depth=0.2),
            seg("c", V, H, depth=0.2),
            seg("w", D1, W, depth=0.4),
            seg("h", W, H, blocked=False),
        ],
        machines=[machine("M1", "D1"), machine("M2", "H")],
        requirements=[req("PV", "V"), req("PW", "W", urgency="moderate")],
    )
    net = RoadNetwork(sc)
    st = initial_state(sc, net)
    m1 = evaluate_candidates(sc, net, st, "M1", Policy.snowcare)
    a = next(c for c in m1.feasible if c.segment_id == "a")
    assert all(b.requirement_id != "PV" for b in a.beneficiaries), "M2 restores PV sooner with one clearance"
    assert not any(b.requirement_id == "PV" for c in m1.feasible for b in c.beneficiaries)
    m2 = evaluate_candidates(sc, net, st, "M2", Policy.snowcare)
    assert m2.best.segment_id == "c" and m2.best.beneficiaries[0].restores_now


def test_network_quality_flags_requirements_no_clearance_can_serve():
    """V2 sits on a separate road network from the hospital: no clearance can ever help it.
    V3 is reachable only over a road of unknown condition."""
    from snowcare.domain.planner import network_quality

    D, H, V = node("D", 0), node("H", 1, kind="facility_access"), node("V", 2, kind="village")
    V2, X = node("V2", 0, 5, kind="village"), node("X", 1, 5)
    V3 = node("V3", 1, -1, kind="village")
    unknown = seg("u", H, V3, blocked=False)
    unknown["status"] = "unknown"
    sc = build(
        [D, H, V, V2, X, V3],
        [seg("d", D, H, blocked=False), seg("s", H, V), seg("island", V2, X), unknown],
        machines=[machine()],
        requirements=[req("P1", "V"), req("P2", "V2"), req("P3", "V3")],
    )
    net = RoadNetwork(sc)
    q = network_quality(sc, net, initial_state(sc, net))
    assert q.components == 2
    assert q.unservable_requirements == ["P2"]
    assert q.unknown_dependent_requirements == ["P3"]
    assert any("P2" in w for w in q.warnings) and any("unknown" in w for w in q.warnings)
    # The planner never invents a way to help P2.
    cands = evaluate_candidates(sc, net, initial_state(sc, net), "M1", Policy.snowcare)
    assert all(b.requirement_id != "P2" for c in cands.feasible for b in c.beneficiaries)


def test_bundled_scenarios_have_no_structural_warnings():
    from snowcare import scenarios as sc_mod
    from snowcare.domain.planner import network_quality

    for sid in ("kupwara-1m", "kupwara-2m", "budnamal-reported-length", "control-aligned"):
        sc = sc_mod.get(sid)
        q = network_quality(sc, RoadNetwork(sc))
        assert q.components == 1 and not q.unservable_requirements, sid
