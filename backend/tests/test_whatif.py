"""What-if replays: consequences of a different first clearance over the rest of the shift."""

from __future__ import annotations

import pytest
from conftest import build, machine, node, req, seg

from snowcare.domain.models import Scenario
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import Policy, evaluate_candidates, initial_state
from snowcare.domain.session import SessionEngine, new_session
from snowcare.domain.whatif import WhatIfError, what_if


def _myopic():
    """Greedy trap. s1 restores a moderate patient (loose deadline) in ~25 min; s2 restores a critical
    patient (tight deadline) in ~3.2 h. Per-hour benefit favours s1, but doing s1 first makes the
    critical patient late, while doing s2 first keeps both on time.

        B —s2 (long, blocked)— H(depot, hospital) —s1 (short, blocked)— A
    """
    H, A, B = node("H", 0, kind="facility_access"), node("A", 1, kind="village"), node("B", -5, kind="village")
    return build(
        [H, A, B],
        [seg("s1", H, A, depth=0.2), seg("s2", H, B, depth=0.5)],
        machines=[machine("M1", "H")],
        requirements=[req("P1", "A", urgency="moderate", deadline=600), req("P2", "B", deadline=220)],
    )


def _greedy(sc: Scenario) -> Scenario:
    return sc.model_copy(update={"parameters": sc.parameters.model_copy(update={"planning_mode": "greedy"})})


def test_whatif_exposes_greedy_myopia_without_changing_the_recommendation():
    sc = _greedy(_myopic())
    net = RoadNetwork(sc)
    st = initial_state(sc, net)
    assert evaluate_candidates(sc, net, st, "M1", Policy.snowcare).best.segment_id == "s1"
    r = what_if(sc, net, st, [], "M1")
    assert r.recommended_segment_id == "s1"
    assert r.greedy_differs and r.best_over_shift == "s2"
    rec = next(o for o in r.options if o.recommended)
    alt = next(o for o in r.options if o.segment_id == "s2")
    assert rec.changes == []
    assert alt.metrics.weighted_access_restored > rec.metrics.weighted_access_restored
    assert [c.change for c in alt.changes if c.requirement_id == "P2"] == ["now_on_time"]
    assert alt.sequence[0]["segment_id"] == "s2" and alt.sequence[1]["segment_id"] == "s1"
    assert "greedy" in r.statement
    assert "limited way ahead" in r.statement
    # the input state is untouched
    assert st.status["s1"].value == "blocked" and st.machines["M1"].clock_min == 0


def test_whatif_is_deterministic_and_validates_options():
    sc = _myopic()
    net = RoadNetwork(sc)
    st = initial_state(sc, net)
    assert what_if(sc, net, st, [], "M1").model_dump() == what_if(sc, net, st, [], "M1").model_dump()
    with pytest.raises(WhatIfError):
        what_if(sc, net, st, [], "M1", ["nope"])
    with pytest.raises(WhatIfError):
        what_if(sc, net, st, [], "M9")


def test_whatif_carries_other_machines_in_progress_work():
    """With M2 already clearing one road in the live session, the replay must keep that work."""
    H, A, B = node("H", 0, kind="facility_access"), node("A", 1, kind="village"), node("B", -1, kind="village")
    sc = build(
        [H, A, B],
        [seg("a", H, A, depth=0.3), seg("b", H, B, depth=0.3)],
        machines=[machine("M1", "H"), machine("M2", "H")],
        requirements=[req("PA", "A"), req("PB", "B")],
    )
    s = new_session(sc)
    eng = SessionEngine(s)
    top = eng.recommendations("M1").best
    eng.approve("M1", top.segment_id, s.version)
    r = what_if(s.scenario, eng.network, s.state, s.actions, "M2")
    opt = r.options[0]
    assert opt.metrics.restored_access == 2 and opt.metrics.cleared_links == 2
    assert s.state.status[top.segment_id].value == "in_progress"  # session untouched


def test_lookahead_mode_avoids_the_greedy_trap():
    """Default planning mode: the session recommends s2 (best over the shift) and says why."""
    sc = _myopic()
    s = new_session(sc)
    eng = SessionEngine(s)
    cands = eng.recommendations("M1")
    assert cands.best.segment_id == "s2"
    assert cands.selection is not None and cands.selection.greedy_top == "s1" and cands.selection.chosen == "s2"
    by = {o.segment_id: o for o in cands.selection.options}
    assert by["s2"].weighted_access > by["s1"].weighted_access and by["s1"].greedy_rank == 1
    best, second = cands.feasible[0], cands.feasible[1]
    assert (best.rank, second.rank) == (1, 2) and best.not_selected is None
    assert "LOOKAHEAD_BEST" in best.reason_codes and "LOWER_BENEFIT" not in best.reason_codes
    assert "LOOKAHEAD_LOWER" in second.reason_codes and "over the rest of the shift" in second.not_selected
    r = what_if(s.scenario, eng.network, s.state, s.actions, "M1")
    assert r.recommended_segment_id == "s2" and not r.greedy_differs
    eng.approve("M1", "s2", s.version)  # approval follows the lookahead recommendation


def test_whatif_on_busy_machine_is_refused():
    sc = _myopic()
    s = new_session(sc)
    eng = SessionEngine(s)
    eng.approve("M1", eng.recommendations("M1").best.segment_id, s.version)
    with pytest.raises(WhatIfError):
        what_if(s.scenario, eng.network, s.state, s.actions, "M1")


@pytest.fixture
def api(monkeypatch):
    from fastapi.testclient import TestClient

    from snowcare.api import app as app_module

    monkeypatch.delenv("SESSION_TABLE", raising=False)
    monkeypatch.delenv("SIMULATION_STATE_MACHINE_ARN", raising=False)
    app_module.get_store.cache_clear()
    return TestClient(app_module.create_app())


def test_whatif_endpoint(api):
    sid = api.post("/api/scenarios/kupwara-1m/sessions", json={}).json()["id"]
    body = api.get(f"/api/sessions/{sid}/whatif").json()
    assert body["recommended_segment_id"] == "KUP-004"
    assert body["options"][0]["recommended"] is True
    assert {o["segment_id"] for o in body["options"]} >= {"KUP-004", "KUP-017"}
    assert api.get(f"/api/sessions/{sid}/whatif?segments=KUP-017").json()["options"][0]["segment_id"] == "KUP-004"
    bad = api.get(f"/api/sessions/{sid}/whatif?segments=KUP-013")
    assert bad.status_code == 422 and "not a feasible option" in bad.json()["error"]["message"]
    assert api.get(f"/api/sessions/{sid}/whatif?segments=a,b,c,d,e").status_code == 422
    assert api.get("/api/sessions/nope/whatif").status_code == 404


@pytest.mark.parametrize("sid", ["kupwara-1m", "kupwara-2m", "budnamal-reported-length", "control-aligned"])
def test_whatif_agrees_with_the_lookahead_and_bounds_the_comparison(sid):
    """"Compare choices" and the strategy comparison answer different questions; pin how they relate.

    The recommended option's replay is exactly the value the shift lookahead computed for it (the figures the
    recommendation panel shows), and the strategy comparison, which applies the lookahead at every decision,
    never does worse than that replay at the start of an operation in the bundled scenarios.
    """
    from snowcare import scenarios
    from snowcare.domain.network import RoadNetwork
    from snowcare.domain.planner import Policy, evaluate_candidates, initial_state
    from snowcare.domain.simulate import apply_lookahead, compare, shift_value
    from snowcare.domain.whatif import what_if

    sc = scenarios.get(sid)
    net = RoadNetwork(sc)
    st = initial_state(sc, net)
    mid = sorted(m.id for m in sc.machines if m.available)[0]
    cands = apply_lookahead(sc, net, st, evaluate_candidates(sc, net, st, mid, Policy.snowcare, set()), {})
    report = what_if(sc, net, st, [], mid)
    rec = next(o for o in report.options if o.recommended)
    assert rec.segment_id == cands.best.segment_id
    if cands.selection and cands.selection.options:
        v = next(x for x in cands.selection.options if x.segment_id == rec.segment_id)
        assert v.weighted_access == rec.metrics.weighted_access_restored
        assert v.restored == rec.metrics.restored_access
    planner = compare(sc).snowcare.metrics
    assert shift_value(planner) >= shift_value(rec.metrics)
