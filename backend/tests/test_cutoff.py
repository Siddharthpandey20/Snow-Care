"""Why a patient is cut off, and what would reconnect them (domain/cutoff.py)."""

from __future__ import annotations

import pytest
from conftest import build, machine, node, req, seg

from snowcare.domain.clearance import estimate_clearance
from snowcare.domain.cutoff import cutoff_reasons
from snowcare.domain.engine import start_action
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy, RuntimeStatus, evaluate_candidates, initial_state


def setup(sc):
    net = RoadNetwork(sc)
    return net, initial_state(sc, net)


def work(sc, net, sid, m=0):
    """Setup + clearing minutes by the clearance model, travel excluded."""
    est = estimate_clearance(net.segments[sid], sc.machines[m], 0.0, sc.parameters)
    return est.setup_min + est.clear_min


def test_blocked_roads_listed_from_the_village_with_the_clearing_work(chain):
    net, st = setup(chain)
    c = cutoff_reasons(chain, net, st)["P1"]
    assert c.kind == "blocked"
    assert c.blocked == ["s3", "s2"]  # in route order from the patient's village V
    assert c.work_min == pytest.approx(work(chain, net, "s2") + work(chain, net, "s3"), abs=0.1)
    assert c.unknown_shortcut == [] and c.being_cleared == []


def test_accessible_patients_are_not_listed():
    D, H, V = node("D", 0), node("H", 1, kind="facility_access"), node("V", 2, kind="village")
    sc = build([D, H, V], [seg("a", D, H, blocked=False), seg("b", H, V, blocked=False)],
               machines=[machine()], requirements=[req("P1", "V")])
    net, st = setup(sc)
    assert cutoff_reasons(sc, net, st) == {}


def test_work_uses_the_fastest_available_machine_and_ignores_unavailable_ones(chain):
    data = chain.model_dump(mode="json")
    data["machines"] = [machine("SLOW", capacity=1000), machine("FAST", capacity=4000, available=False)]
    sc = type(chain).model_validate(data)
    net, st = setup(sc)
    slow = cutoff_reasons(sc, net, st)["P1"].work_min
    assert slow == pytest.approx(work(sc, net, "s2", 0) + work(sc, net, "s3", 0), abs=0.1)
    data["machines"][1]["available"] = True
    sc2 = type(chain).model_validate(data)
    net2, st2 = setup(sc2)
    fast = cutoff_reasons(sc2, net2, st2)["P1"].work_min
    assert fast < slow


def test_being_cleared_says_when_the_route_opens(chain):
    net, st = setup(chain)
    first = evaluate_candidates(chain, net, st, "M1", Policy.snowcare).best
    start_action(st, first)
    c = cutoff_reasons(chain, net, st)["P1"]
    assert c.kind == "blocked" and c.being_cleared == [first.segment_id] and c.opens_at_min is None
    # Both roads under way (a second machine on the other one): the route only waits for that work.
    other = ({"s2", "s3"} - {first.segment_id}).pop()
    st.status[other] = RuntimeStatus.in_progress
    st.in_progress_finish[other] = first.finish_time_min + 45
    c = cutoff_reasons(chain, net, st)["P1"]
    assert c.kind == "being_cleared" and c.blocked == [] and set(c.being_cleared) == {"s2", "s3"}
    assert c.opens_at_min == pytest.approx(first.finish_time_min + 45, abs=0.1)


def test_route_only_over_unknown_roads_asks_for_a_check_not_a_clearance():
    D, H, V = node("D", 0), node("H", 1, kind="facility_access"), node("V", 2, kind="village")
    u = {**seg("u", H, V, blocked=False), "status": "unknown"}
    sc = build([D, H, V], [seg("a", D, H, blocked=False), u], machines=[machine()], requirements=[req("P1", "V")])
    net, st = setup(sc)
    c = cutoff_reasons(sc, net, st)["P1"]
    assert c.kind == "unknown" and c.unknown == ["u"] and c.blocked == []
    # Consistent with the planner, which never plans a clearance of an unknown road.
    assert evaluate_candidates(sc, net, st, "M1", Policy.snowcare).best is None


def test_no_road_at_all():
    D, H, V, W = node("D", 0), node("H", 1, kind="facility_access"), node("V", 5, kind="village"), node("W", 6)
    sc = build([D, H, V, W], [seg("a", D, H, blocked=False), seg("b", V, W)], machines=[machine()],
               requirements=[req("P1", "V")])
    net, st = setup(sc)
    assert cutoff_reasons(sc, net, st)["P1"].kind == "no_road"


def test_unknown_road_that_would_avoid_clearing_is_offered_as_a_check_first():
    # H -long1(blocked, deep)- X -long2(blocked, deep)- V   and   H -u(unknown)- V
    D, H, X, V = node("D", 0), node("H", 1, kind="facility_access"), node("X", 3), node("V", 5, kind="village")
    u = {**seg("u", H, V, blocked=False), "status": "unknown"}
    sc = build([D, H, X, V], [seg("a", D, H, blocked=False), seg("long1", H, X, depth=1.5), seg("long2", X, V, depth=1.5), u],
               machines=[machine()], requirements=[req("P1", "V")])
    net, st = setup(sc)
    c = cutoff_reasons(sc, net, st)["P1"]
    assert c.kind == "blocked" and c.blocked == ["long2", "long1"]
    assert c.unknown_shortcut == ["u"] and c.shortcut_work_min == 0


def test_an_unknown_road_that_saves_nothing_is_not_suggested(chain):
    # An unknown spur that does not lead anywhere useful never appears.
    data = chain.model_dump(mode="json")
    data["nodes"].append(node("Z", 9))
    data["segments"].append({**seg("u", node("V", 3), node("Z", 9), blocked=False), "status": "unknown"})
    sc = type(chain).model_validate(data)
    net, st = setup(sc)
    assert cutoff_reasons(sc, net, st)["P1"].unknown_shortcut == []


def test_a_blocked_road_without_depth_is_named_and_its_work_not_guessed(chain):
    net, st = setup(chain)
    net.segments["s3"] = net.segments["s3"].model_copy(update={"snow_depth_m": None})
    c = cutoff_reasons(chain, net, st)["P1"]
    assert c.kind == "blocked" and c.no_depth == ["s3"] and c.work_min is None


def test_operator_rejected_or_restricted_roads_follow_runtime_status(chain):
    net, st = setup(chain)
    st.status["s3"] = RuntimeStatus.restricted  # passable slowly: only s2 still needs clearing
    c = cutoff_reasons(chain, net, st)["P1"]
    assert c.blocked == ["s2"]
