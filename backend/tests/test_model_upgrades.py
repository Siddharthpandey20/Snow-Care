"""Partially passable roads, shift lookahead, audit trail detail, plan freshness and missing-data sensitivity."""

from __future__ import annotations

import pytest
from conftest import build, machine, node, req, seg
from test_network_scale import _grid

from snowcare import scenarios
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy, RuntimeStatus, initial_state
from snowcare.domain.sensitivity import analyse
from snowcare.domain.session import CURRENT_ACTOR, SessionEdits, SessionEngine, new_session
from snowcare.domain.simulate import shift_value, simulate


def restricted(sid, a, b, **kw):
    s = seg(sid, a, b, blocked=False, **kw)
    s["status"] = "restricted"
    return s


# ------------------------------------------------------------------ partially passable roads
def _two_routes(slow_status: str = "restricted"):
    """V reaches H either directly over v1 (short) or around via J (three times longer)."""
    H, V, J = node("H", 0, kind="facility_access"), node("V", 2, kind="village"), node("J", 1, 2)
    s_v1 = restricted("v1", V, H) if slow_status == "restricted" else seg("v1", V, H, blocked=False)
    return build(
        [H, V, J],
        [s_v1, seg("a1", V, J, blocked=False), seg("a2", J, H, blocked=False)],
        machines=[machine("M1", "H")],
        requirements=[req("P1", "V", deadline=600)],
    )


def test_partially_passable_road_counts_as_access_at_reduced_speed():
    normal = _two_routes("open")
    slow = _two_routes("restricted")
    a = initial_state(normal, RoadNetwork(normal)).access["P1"]
    b = initial_state(slow, RoadNetwork(slow)).access["P1"]
    assert a.accessible and b.accessible  # a partially passable road still connects the village
    assert b.patient_travel_min > a.patient_travel_min
    # With factor 0.4 the direct road (1 unit) costs 2.5 units, still cheaper than the 2.4-unit... detour is
    # sqrt(1+4)*2 ≈ 4.5 units, so the patient keeps the slow direct road and travel time grows by 1/0.4.
    assert b.route_segment_ids == ["v1"]
    assert b.patient_travel_min == pytest.approx(a.patient_travel_min / 0.4, rel=1e-6)


def test_route_avoids_a_partially_passable_road_when_the_detour_is_faster():
    sc = _two_routes("restricted")
    sc = sc.model_copy(update={"parameters": sc.parameters.model_copy(update={"restricted_speed_factor": 0.1})})
    rec = initial_state(sc, RoadNetwork(sc)).access["P1"]
    assert rec.route_segment_ids == ["a1", "a2"]  # 10x slower direct road loses to the detour


def test_machine_travel_is_slower_over_a_partially_passable_road():
    D, X, Y = node("D", 0), node("X", 2), node("Y", 3, kind="village")
    H = node("H", 4, kind="facility_access")

    def scenario(status):
        first = restricted("r", D, X) if status == "restricted" else seg("r", D, X, blocked=False)
        return build([D, X, Y, H], [first, seg("b", X, Y), seg("c", Y, H, blocked=False)],
                     machines=[machine("M1", "D")], requirements=[req("P", "Y")])

    from snowcare.domain.planner import evaluate_candidates

    est = {}
    for status in ("open", "restricted"):
        sc = scenario(status)
        net = RoadNetwork(sc)
        c = evaluate_candidates(sc, net, initial_state(sc, net), "M1", Policy.snowcare).best
        est[status] = c.estimate["travel_min"]
    assert est["restricted"] == pytest.approx(est["open"] / 0.4, rel=1e-3)


def test_operator_can_resolve_a_road_as_partially_passable():
    sc = scenarios.get("kupwara-1m")
    s = new_session(sc)
    eng = SessionEngine(s)
    from datetime import datetime, timezone

    newly, _lost = eng.resolve_condition("KUP-004", "restricted", "Field crew: one lane usable at low speed",
                                         s.version, datetime.now(timezone.utc))
    assert s.state.status["KUP-004"] == RuntimeStatus.restricted
    assert "KUP-004" in s.state.passable() and s.state.passable().slow["KUP-004"] == 0.4
    ev = s.history[-1]
    assert ev.type == "condition_resolved"
    assert ev.changes[0].field == "segment KUP-004 status"
    assert (ev.changes[0].before, ev.changes[0].after) == ("blocked", "restricted")
    assert ev.restored == newly
    # a restricted road is usable, so it is no longer offered as a clearance candidate
    cands = eng.recommendations()
    assert all(c.segment_id != "KUP-004" for c in cands.feasible)


def test_passable_set_union_drops_cleared_segments_from_slow():
    sc = _two_routes("restricted")
    st = initial_state(sc, RoadNetwork(sc))
    p = st.passable()
    assert p.slow == {"v1": 0.4}
    assert (p | {"v1"}).slow == {}  # hypothetically cleared: normal speed
    assert (p | {"zz"}).slow == {"v1": 0.4}


# ------------------------------------------------------------------ lookahead
@pytest.mark.parametrize("sid", sorted(scenarios.load_all()))
def test_lookahead_is_never_worse_than_greedy_on_bundled_scenarios(sid):
    sc = scenarios.get(sid)
    greedy = simulate(sc, Policy.snowcare)
    look = simulate(sc, Policy.lookahead)
    assert shift_value(look.metrics) >= shift_value(greedy.metrics)


def test_lookahead_is_never_worse_than_greedy_on_random_networks():
    for seed in range(12):
        sc = _grid(5, seed, blocked_share=0.45)
        g, la = simulate(sc, Policy.snowcare), simulate(sc, Policy.lookahead)
        assert shift_value(la.metrics) >= shift_value(g.metrics), seed


def test_lookahead_improves_the_reported_length_scenario():
    sc = scenarios.get("budnamal-reported-length")
    g, la = simulate(sc, Policy.snowcare), simulate(sc, Policy.lookahead)
    assert la.metrics.restored_access > g.metrics.restored_access
    assert la.metrics.weighted_access_restored > g.metrics.weighted_access_restored


def test_greedy_mode_keeps_the_plain_ranking():
    sc = scenarios.get("kupwara-2m")
    sc = sc.model_copy(update={"parameters": sc.parameters.model_copy(update={"planning_mode": "greedy"})})
    s = new_session(sc)
    cands = SessionEngine(s).recommendations()
    assert cands.selection is None


# ------------------------------------------------------------------ audit trail
def test_audit_events_record_changes_version_and_unverified_actor():
    sc = scenarios.get("kupwara-2m")
    s = new_session(sc, SessionEdits(segment_overrides=[{"segment_id": "KUP-004", "status": "open"}],
                                     machine_overrides=[{"machine_id": "M-02", "capacity_m3_per_h": 1800}]))
    created = s.history[0]
    fields = {c.field: (c.before, c.after) for c in created.changes}
    assert fields["segment KUP-004 status"] == ("blocked", "open")
    assert fields["machine M-02 capacity_m3_per_h"][1] == 1800
    assert created.state_version == 0 and created.actor is None and created.actor_verified is False

    eng = SessionEngine(s)
    top = eng.recommendations()
    act = eng.approve(top.machine_id, top.best.segment_id, s.version)
    ev = s.history[-1]
    assert ev.type == "approved" and ev.state_version == s.version
    assert ev.changes[0].before == "blocked" and ev.changes[0].after == "in_progress"
    eng.complete(act.id, s.version, actual_total_min=200)
    done = s.history[-1]
    assert done.changes[0].after == "cleared"
    assert done.changes[1].field.startswith("duration_min") and done.changes[1].after == 200

    aborted_machine = eng.recommendations()
    act2 = eng.override(aborted_machine.machine_id, aborted_machine.feasible[-1].segment_id, "District request", s.version)
    ev = s.history[-1]
    assert any(c.field == "recommended segment" for c in ev.changes) or act2.segment_id == aborted_machine.best.segment_id
    eng.set_machine_availability(act2.machine_id, False, "hydraulic failure", s.version)
    ev = s.history[-1]
    assert [(c.before, c.after) for c in ev.changes] == [(True, False), ("in_progress", "blocked")]


def test_actor_is_recorded_only_when_verified():
    sc = scenarios.get("kupwara-1m")
    token = CURRENT_ACTOR.set(("op-17", True))
    try:
        s = new_session(sc)
    finally:
        CURRENT_ACTOR.reset(token)
    assert s.history[0].actor == "op-17" and s.history[0].actor_verified


def test_api_takes_identity_from_verified_claims_only(monkeypatch):
    from snowcare.api.app import actor_from_scope

    assert actor_from_scope({}) == (None, False)
    assert actor_from_scope({"headers": [(b"x-user", b"mallory")]}) == (None, False)
    ev = {"requestContext": {"authorizer": {"jwt": {"claims": {"sub": "abc-123", "cognito:username": "op-17"}}}}}
    assert actor_from_scope({"aws.event": ev}) == ("op-17", True)


@pytest.fixture
def client(monkeypatch):
    from fastapi.testclient import TestClient

    from snowcare.api import app as app_module

    monkeypatch.delenv("SESSION_TABLE", raising=False)
    monkeypatch.delenv("SIMULATION_STATE_MACHINE_ARN", raising=False)
    app_module.get_store.cache_clear()
    return TestClient(app_module.create_app())


def test_recommendation_carries_freshness_and_history_carries_changes(client):
    sid = client.post("/api/scenarios/kupwara-2m/sessions").json()["id"]
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    assert rec["computed_at"] and rec["observations_as_of"] is None and rec["observation_count"] == 0
    assert rec["selection"]["method"] == "lookahead"
    body = {"machine_id": rec["machine_id"], "segment_id": rec["recommendation"]["segment_id"],
            "state_version": rec["state_version"]}
    r = client.post(f"/api/sessions/{sid}/approve", json=body)
    assert r.status_code == 200
    hist = r.json()["session"]["history"]
    assert hist[-1]["changes"][0]["after"] == "in_progress" and hist[-1]["actor_verified"] is False
    r = client.post(f"/api/sessions/{sid}/segments/KUP-013/resolve",
                    json={"status": "restricted", "reason": "One lane open, chains needed", "state_version": r.json()["session"]["version"]})
    assert r.status_code == 200 and r.json()["session"]["segment_status"]["KUP-013"] == "restricted"


# ------------------------------------------------------------------ missing data
def test_sensitivity_reports_whether_unknown_roads_would_change_the_choice():
    H, V, X = node("H", 0, kind="facility_access"), node("V", 3, kind="village"), node("X", 1, 2)
    u = seg("u", V, H, blocked=False)
    u["status"] = "unknown"
    sc = build([H, V, X], [u, seg("b1", V, X, depth=0.3), seg("b2", X, H, depth=0.3)],
               machines=[machine("M1", "H")], requirements=[req("P", "V")])
    st = initial_state(sc, RoadNetwork(sc))
    rep = analyse(sc, st, "M1")
    assert rep.unknown_roads == ["u"]
    # if the unknown road is in fact passable, P already has access and nothing medical remains to clear
    assert rep.unknown_if_passable_top != rep.base_top_segment_id or rep.unknown_changes_top is False
    assert rep.executed == 11  # the missing-data check is reported separately, not counted as a configuration
