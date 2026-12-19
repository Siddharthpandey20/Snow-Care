"""Behavioural tests for reachability, access, ranking and recalculation."""

import pytest

from snowcare.domain.engine import TransitionError, complete_action, start_action
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy, RuntimeStatus, evaluate_candidates, initial_state

from conftest import build, machine, node, req, seg


def setup(sc):
    net = RoadNetwork(sc)
    return net, initial_state(sc, net)


def test_machine_cannot_teleport(chain):
    """s3 is blocked behind s2: the machine can only reach s2."""
    net, st = setup(chain)
    cands = evaluate_candidates(chain, net, st, "M1", Policy.snowcare)
    assert [c.segment_id for c in cands.feasible] == ["s2"]
    reasons = {i.segment_id: i.reason for i in cands.infeasible}
    assert reasons["s3"].startswith("unreachable")


def test_blocked_predecessor_prevents_access(chain):
    net, st = setup(chain)
    assert not st.access["P1"].accessible


def test_clearing_predecessor_unlocks_downstream_segment(chain):
    net, st = setup(chain)
    first = evaluate_candidates(chain, net, st, "M1", Policy.snowcare).best
    start_action(st, first)
    complete_action(chain, net, st, first)
    assert st.machines["M1"].node == "A"  # machine moved to the far end
    second = evaluate_candidates(chain, net, st, "M1", Policy.snowcare)
    assert [c.segment_id for c in second.feasible] == ["s3"]


def test_travel_time_follows_passable_route():
    # D —open 2 cells— J —blocked— H ; machine must drive 2 cells first
    D, J, H = node("D", 0), node("J", 2), node("H", 3, kind="facility_access")
    sc = build([D, J, H], [seg("o", D, J, blocked=False), seg("b", J, H)], machines=[machine(speed=30)])
    net, st = setup(sc)
    c = evaluate_candidates(sc, net, st, "M1", Policy.snowcare).best
    expected = net.segments["o"].effective_length_m / 1000 / 30 * 60
    assert c.estimate["travel_min"] == pytest.approx(expected, rel=1e-3)
    assert c.route_segment_ids == ["o"]


def test_patient_needs_complete_route_to_count(chain):
    """Clearing s2 alone does not restore P1 (still needs s3)."""
    net, st = setup(chain)
    c = evaluate_candidates(chain, net, st, "M1", Policy.snowcare).best
    assert c.segment_id == "s2"
    assert [b.restores_now for b in c.beneficiaries] == [False]
    assert c.beneficiaries[0].remaining_clearances == ["s3"]
    start_action(st, c)
    newly = complete_action(chain, net, st, c)
    assert newly == [] and not st.access["P1"].accessible
    c2 = evaluate_candidates(chain, net, st, "M1", Policy.snowcare).best
    assert c2.beneficiaries[0].restores_now
    start_action(st, c2)
    assert complete_action(chain, net, st, c2) == ["P1"]


def test_patient_not_counted_twice():
    """Two parallel blocked links both restore P1; each counts P1 once, and once P1 is served
    the other link earns no medical credit."""
    D, H, V = node("D", 0), node("H", 1, kind="facility_access"), node("V", 2, kind="village")
    a = seg("a", H, V)
    b = seg("b", H, V, depth=0.6)
    b["geometry"] = [[H["lon"], H["lat"]], [H["lon"] + 0.005, H["lat"] + 0.003], [V["lon"], V["lat"]]]
    sc = build([D, H, V], [seg("s", D, H, blocked=False), a, b], machines=[machine()], requirements=[req("P1", "V")])
    net, st = setup(sc)
    cands = evaluate_candidates(sc, net, st, "M1", Policy.snowcare)
    for c in cands.feasible:
        assert [x.requirement_id for x in c.beneficiaries] == ["P1"]
    best = cands.best
    start_action(st, best)
    complete_action(sc, net, st, best)
    after = evaluate_candidates(sc, net, st, "M1", Policy.snowcare)
    assert all(not c.beneficiaries for c in after.feasible)
    assert after.best.fallback


def test_initially_accessible_patient_not_credited():
    D, H, V, X = node("D", 0), node("H", 1, kind="facility_access"), node("V", 2, kind="village"), node("X", 3)
    sc = build(
        [D, H, V, X],
        [seg("s", D, H, blocked=False), seg("v", H, V, blocked=False), seg("x", V, X)],
        machines=[machine()],
        requirements=[req("P1", "V")],
    )
    net, st = setup(sc)
    assert st.access["P1"].initially_accessible
    c = evaluate_candidates(sc, net, st, "M1", Policy.snowcare).best
    assert c.beneficiaries == [] and c.score == 0


def test_destination_must_match_assigned_facility():
    """Clearing a road to the PHC does not help a patient assigned to the district hospital."""
    D, PHC, V, DH = node("D", 0), node("PHC", 1, kind="facility_access"), node("V", 2, kind="village"), node("DH", 3, kind="facility_access")
    facilities = [
        {"id": "F-PHC", "name": "PHC", "kind": "primary_health_centre", "node_id": "PHC"},
        {"id": "F-DH", "name": "DH", "kind": "district_hospital", "node_id": "DH"},
    ]
    sc = build(
        [D, PHC, V, DH],
        [seg("d", D, PHC, blocked=False), seg("to_phc", PHC, V), seg("to_dh", V, DH)],
        machines=[machine()],
        facilities=facilities,
        requirements=[req("P1", "V", facility="F-DH")],
    )
    net, st = setup(sc)
    c = evaluate_candidates(sc, net, st, "M1", Policy.snowcare).best
    assert c.segment_id == "to_phc"
    assert not any(b.restores_now for b in c.beneficiaries)
    start_action(st, c)
    assert complete_action(sc, net, st, c) == []
    assert not st.access["P1"].accessible


def test_unreachable_facility_remains_unreachable():
    """No road exists to the facility at all: nothing restores access."""
    D, V, H = node("D", 0), node("V", 1, kind="village"), node("H", 5, kind="facility_access")
    sc = build([D, V, H], [seg("a", D, V)], machines=[machine()], requirements=[req("P1", "V")])
    net, st = setup(sc)
    c = evaluate_candidates(sc, net, st, "M1", Policy.snowcare).best
    assert c.beneficiaries == []
    start_action(st, c)
    complete_action(sc, net, st, c)
    assert not st.access["P1"].accessible


def test_deadline_calculation():
    D, H, V = node("D", 0), node("H", 1, kind="facility_access"), node("V", 2, kind="village")
    sc = build(
        [D, H, V],
        [seg("s", D, H, blocked=False), seg("b", H, V, depth=0.5, width=4)],
        machines=[machine(capacity=3000, speed=30, setup=10)],
        requirements=[req("ON", "V", deadline=600), req("LATE", "V", urgency="high", deadline=20)],
        params={"patient_travel_speed_kmh": 20},
    )
    net, st = setup(sc)
    c = evaluate_candidates(sc, net, st, "M1", Policy.snowcare).best
    by = {b.requirement_id: b for b in c.beneficiaries}
    patient_travel = net.segments["b"].effective_length_m / 1000 / 20 * 60
    assert by["ON"].est_arrival_min == pytest.approx(c.finish_time_min + patient_travel, abs=0.01)
    assert by["ON"].meets_deadline and not by["LATE"].meets_deadline
    assert by["LATE"].value == pytest.approx(5 * 0.25)  # late access value applied
    start_action(st, c)
    complete_action(sc, net, st, c)
    assert st.access["ON"].meets_deadline is True
    assert st.access["LATE"].meets_deadline is False


def test_machine_cannot_exceed_operating_time():
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    sc = build([D, H], [seg("b", D, H, depth=5.0, width=8)], machines=[machine(capacity=200, shift=60)])
    net, st = setup(sc)
    cands = evaluate_candidates(sc, net, st, "M1", Policy.snowcare)
    assert cands.feasible == []
    assert cands.infeasible[0].reason.startswith("exceeds shift")


def test_unavailable_machine_gets_no_candidates(chain):
    sc = chain.model_copy(update={"machines": [chain.machines[0].model_copy(update={"available": False})]})
    net, st = setup(sc)
    cands = evaluate_candidates(sc, net, st, "M1", Policy.snowcare)
    assert cands.feasible == [] and cands.infeasible[0].reason == "machine unavailable"


def test_greedy_selects_highest_ranked_feasible_action():
    """Star network from the depot: critical village beats moderate village; the cheap empty road loses."""
    D = node("D", 0)
    H = node("H", 0, 1, kind="facility_access")
    C = node("C", 1, kind="village")
    M = node("M", -1, kind="village")
    E = node("E", 0, -1)
    sc = build(
        [D, H, C, M, E],
        [
            seg("dh", D, H, blocked=False),
            seg("crit", D, C, depth=0.6),
            seg("mod", D, M, depth=0.4),
            seg("empty", D, E, depth=0.1, cls="SH"),
        ],
        machines=[machine()],
        requirements=[req("PC", "C", urgency="critical"), req("PM", "M", urgency="moderate")],
    )
    net, st = setup(sc)
    cands = evaluate_candidates(sc, net, st, "M1", Policy.snowcare)
    assert cands.best.segment_id == "crit"
    scores = [c.score for c in cands.feasible]
    assert scores == sorted(scores, reverse=True)
    assert cands.feasible[-1].segment_id == "empty"
    assert "restores a complete route" in cands.best.explanation
    # The baseline, by contrast, takes the highest road class.
    assert evaluate_candidates(sc, net, st, "M1", Policy.baseline).best.segment_id == "empty"


def test_road_class_breaks_score_ties():
    D, H = node("D", 0), node("H", 0, 1, kind="facility_access")
    A, B = node("A", 1), node("B", -1)
    sc = build([D, H, A, B], [seg("dh", D, H, blocked=False), seg("a", D, A, cls="VR"), seg("b", D, B, cls="MDR")],
               machines=[machine()])
    net, st = setup(sc)
    c = evaluate_candidates(sc, net, st, "M1", Policy.snowcare)
    assert c.best.segment_id == "b" and c.best.fallback


def test_excluded_segments_are_not_offered(chain):
    net, st = setup(chain)
    cands = evaluate_candidates(chain, net, st, "M1", Policy.snowcare, excluded={"s2"})
    assert cands.feasible == []


def test_start_action_rejects_stale_or_duplicate_actions(chain):
    net, st = setup(chain)
    c = evaluate_candidates(chain, net, st, "M1", Policy.snowcare).best
    start_action(st, c)
    assert st.status["s2"] == RuntimeStatus.in_progress
    with pytest.raises(TransitionError):
        start_action(st, c)
    complete_action(chain, net, st, c)
    with pytest.raises(TransitionError):
        complete_action(chain, net, st, c)
