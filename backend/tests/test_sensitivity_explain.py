"""Sensitivity analysis, reason codes, why-not explanations and route highlighting."""

import pytest
from conftest import build, machine, node, req, seg

from snowcare import scenarios
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy, ReasonCode, evaluate_candidates, initial_state
from snowcare.domain.sensitivity import (
    Robustness,
    SensitivityError,
    analyse,
    configurations,
    scaled_scenario,
)


def kup(sid="kupwara-1m"):
    sc = scenarios.get(sid)
    net = RoadNetwork(sc)
    return sc, net, initial_state(sc, net)


# ---------------------------------------------------------------- configuration set
def test_configuration_set_is_fixed_and_documented():
    cfg = configurations(0.25)
    assert len(cfg) == 11
    assert cfg[0] == ("base", {"snow_depth": 1.0, "capacity": 1.0, "travel_speed": 1.0, "setup_time": 1.0})
    names = [n for n, _ in cfg]
    assert names[1:3] == ["snow_depth x0.75", "snow_depth x1.25"]
    assert names[-2:] == ["all pessimistic", "all optimistic"]
    assert configurations(0.25) == cfg  # deterministic


@pytest.mark.parametrize("bad", [0.0, 0.01, 0.61, 2.0, -0.2])
def test_invalid_spread_rejected(bad):
    with pytest.raises(SensitivityError):
        configurations(bad)


def test_scaling_changes_only_the_named_inputs():
    sc, _, _ = kup()
    scaled = scaled_scenario(sc, {"snow_depth": 1.5, "capacity": 0.5, "travel_speed": 1.0, "setup_time": 2.0})
    s0 = {s.id: s for s in sc.segments}
    for s in scaled.segments:
        if s0[s.id].snow_depth_m is None:
            assert s.snow_depth_m is None
        else:
            assert s.snow_depth_m == pytest.approx(s0[s.id].snow_depth_m * 1.5)
    m0, m1 = sc.machines[0], scaled.machines[0]
    assert m1.capacity_m3_per_h == pytest.approx(m0.capacity_m3_per_h * 0.5)
    assert m1.travel_speed_kmh == m0.travel_speed_kmh
    assert m1.setup_min == pytest.approx(m0.setup_min * 2)


# ---------------------------------------------------------------- analysis
def test_base_configuration_matches_live_recommendation_and_counts_add_up():
    sc, net, st = kup()
    live = evaluate_candidates(sc, net, st, "M-01", Policy.snowcare).best.segment_id
    rep = analyse(sc, st, "M-01")
    assert rep.executed == len(rep.configurations) == 11
    assert rep.base_top_segment_id == live
    assert sum(rep.rank1_counts.values()) == rep.executed
    assert rep.base_top_first_in == rep.rank1_counts[live]
    assert rep.statement == f"Candidate {live} ranks first in {rep.base_top_first_in} of 11 tested configurations."
    expected = Robustness.robust if rep.base_top_first_in == 11 else Robustness.sensitive
    assert rep.label == expected
    assert rep.preferred_action_changes == (rep.base_top_first_in < 11)
    # Analysis never mutates the live state.
    assert st == initial_state(sc, net)


def test_analysis_is_deterministic():
    sc, _, st = kup("kupwara-2m")
    assert analyse(sc, st, "M-01").model_dump() == analyse(sc, st, "M-01").model_dump()


def test_sensitive_label_when_assumptions_flip_the_choice():
    """sa is near but slow to clear; sb is far but quick. Travel speed decides which ranks first."""
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    A = node("A", 2, kind="village")
    K, B = node("K", 0, -4), node("B", 0, -5, kind="village")
    sc = build(
        [D, H, A, K, B],
        [
            seg("s0", D, H, blocked=False),
            seg("sk", D, K, blocked=False),
            seg("sa", H, A, depth=0.41),
            seg("sb", K, B, depth=0.225),
        ],
        machines=[machine(capacity=3000, speed=30, setup=10)],
        requirements=[req("PA", "A", deadline=5000), req("PB", "B", deadline=5000)],
    )
    st = initial_state(sc, RoadNetwork(sc))
    rep = analyse(sc, st, "M1", spread=0.5)
    assert rep.base_top_segment_id == "sb"
    by_name = {c.name: c.top_segment_id for c in rep.configurations}
    assert by_name["travel_speed x0.5"] == "sa" and by_name["travel_speed x1.5"] == "sb"
    assert rep.label == Robustness.sensitive and rep.preferred_action_changes
    assert rep.base_top_first_in < rep.executed
    assert rep.largest_effect is not None
    eff = {e.parameter: e for e in rep.effects}
    assert eff[rep.largest_effect].top_changed == max(e.top_changed for e in rep.effects) > 0


def test_insufficient_data_when_review_needed_or_nothing_feasible():
    sc, _, st = kup()
    rep = analyse(sc, st, "M-01", review_segments=["KUP-001"])
    assert rep.label == Robustness.insufficient_data and "KUP-001" in rep.label_reason
    st.machines["M-01"].available = False
    rep = analyse(sc, st, "M-01")
    assert rep.label == Robustness.insufficient_data and rep.base_top_segment_id is None


def test_sensitivity_endpoint(client_obs):
    c = client_obs
    sid = c.post("/api/scenarios/kupwara-1m/sessions", json={}).json()["id"]
    body = c.get(f"/api/sessions/{sid}/sensitivity").json()
    assert body["executed"] == 11 and body["base_top_segment_id"] == "KUP-004"
    assert body["label"] in ("robust", "sensitive")
    assert c.get(f"/api/sessions/{sid}/sensitivity?spread=0.9").status_code == 422
    assert c.get(f"/api/sessions/{sid}/sensitivity?spread=abc").status_code == 422


# ---------------------------------------------------------------- reason codes and why-not
def test_reason_codes_follow_computed_values():
    sc, net, st = kup()
    cands = evaluate_candidates(sc, net, st, "M-01", Policy.snowcare)
    top = cands.best
    assert ReasonCode.HIGHEST_BENEFIT in top.reason_codes and top.not_selected is None
    min_total = min(c.estimate["total_min"] for c in cands.feasible)
    for c in cands.feasible:
        now = [b for b in c.beneficiaries if b.restores_now]
        assert (ReasonCode.RESTORES_ROUTE in c.reason_codes) == bool(now)
        assert (ReasonCode.NO_COMPLETE_ROUTE in c.reason_codes) == (not now)
        assert (ReasonCode.BEFORE_DEADLINE in c.reason_codes) == any(b.meets_deadline for b in now)
        assert (ReasonCode.LOWEST_COST in c.reason_codes) == (c.estimate["total_min"] <= min_total + 1e-6)
        if c.rank > 1:
            assert c.not_selected and c.not_selected.startswith("Not selected:")
            assert (ReasonCode.LOWER_BENEFIT in c.reason_codes) == (c.score < top.score - 1e-6)
            if not c.beneficiaries:
                assert "does not currently restore or advance a complete route" in c.not_selected
            else:
                assert f"{c.score:.2f} vs {top.score:.2f}" in c.not_selected or "same benefit" in c.not_selected


def test_no_complete_route_claim_is_true_on_the_graph():
    """'Does not restore a complete route' must hold: opening the segment alone opens no unmet requirement."""
    sc, net, st = kup()
    cands = evaluate_candidates(sc, net, st, "M-01", Policy.snowcare)
    unmet = [r for r in sc.requirements if not st.access[r.id].accessible]
    for c in cands.feasible:
        if ReasonCode.NO_COMPLETE_ROUTE in c.reason_codes:
            after = st.passable() | {c.segment_id}
            for r in unmet:
                assert net.shortest_route(r.origin_node, sc.facility(r.facility_id).node_id, after) is None


def test_beneficiary_route_matches_graph_output():
    sc, net, st = kup()
    st.status["KUP-004"] = st.status["KUP-004"].__class__("cleared")
    st.machines["M-01"].node = "J1"
    cands = evaluate_candidates(sc, net, st, "M-01", Policy.snowcare)
    for c in cands.feasible:
        for b in c.beneficiaries:
            r = next(x for x in sc.requirements if x.id == b.requirement_id)
            assert b.origin_node == r.origin_node and b.facility_node == sc.facility(r.facility_id).node_id
            # Either on the patient's route, or a clearance that opens machine access to it.
            assert (c.segment_id in b.route_segment_ids) != (c.segment_id in b.access_clearances)
            assert not set(b.access_clearances) & set(b.route_segment_ids)
            if b.restores_now:
                route = net.shortest_route(b.origin_node, b.facility_node, st.passable() | {c.segment_id})
                assert route is not None and list(route.segment_ids) == b.route_segment_ids
            # The route is connected from origin to facility.
            nodes = {b.origin_node}
            for sid in b.route_segment_ids:
                s = net.segments[sid]
                assert s.from_node in nodes or s.to_node in nodes
                nodes |= {s.from_node, s.to_node}
            assert b.facility_node in nodes


def test_api_top_three_match_engine_order(client_obs):
    c = client_obs
    sid = c.post("/api/scenarios/kupwara-2m/sessions", json={}).json()["id"]
    rec = c.get(f"/api/sessions/{sid}/recommendations?limit=2").json()
    sc, net, st = kup("kupwara-2m")
    engine = evaluate_candidates(sc, net, st, rec["machine_id"], Policy.snowcare)
    api_order = [rec["recommendation"]["segment_id"], *[a["segment_id"] for a in rec["alternatives"]]]
    assert api_order == [x.segment_id for x in engine.feasible[:3]]
    assert rec["reason_text"]["RESTORES_ROUTE"].startswith("Restores")


@pytest.fixture
def client_obs(monkeypatch):
    from fastapi.testclient import TestClient

    from snowcare.api import app as app_module

    monkeypatch.delenv("SESSION_TABLE", raising=False)
    monkeypatch.delenv("SIMULATION_STATE_MACHINE_ARN", raising=False)
    app_module.get_store.cache_clear()
    return TestClient(app_module.create_app())
