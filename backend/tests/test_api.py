import pytest
from fastapi.testclient import TestClient

from snowcare.api import app as app_module


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("SESSION_TABLE", raising=False)
    monkeypatch.delenv("SIMULATION_STATE_MACHINE_ARN", raising=False)
    app_module.get_store.cache_clear()
    return TestClient(app_module.create_app())


def new_session(client, scenario="kupwara-1m", edits=None):
    r = client.post(f"/api/scenarios/{scenario}/sessions", json=edits)
    assert r.status_code == 201, r.text
    return r.json()


def test_health(client):
    body = client.get("/health").json()
    assert body["status"] == "ok" and body["store"] == "MemoryStore" and body["comparison_runner"] == "in-process"


def test_list_and_get_scenarios(client):
    ids = {s["id"] for s in client.get("/api/scenarios").json()["scenarios"]}
    assert {"kupwara-1m", "kupwara-2m", "control-aligned"} <= ids
    body = client.get("/api/scenarios/kupwara-1m").json()
    assert body["network_report"]["components"] == 1
    assert client.get("/api/scenarios/nope").status_code == 404
    assert client.get("/api/scenarios/nope").json()["error"]["code"] == "not_found"


def test_full_approval_loop_reranks_after_completion(client):
    s = new_session(client)
    sid = s["id"]
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    first = rec["recommendation"]
    assert first["segment_id"] == "KUP-004" and first["explanation"].startswith("Selected KUP-004")

    r = client.post(f"/api/sessions/{sid}/approve",
                    json={"machine_id": "M-01", "segment_id": "KUP-004", "state_version": rec["state_version"]})
    assert r.status_code == 200, r.text
    action = r.json()["action"]
    v = r.json()["session"]["version"]

    busy = client.get(f"/api/sessions/{sid}/recommendations").json()
    assert busy["recommendation"] is None and "busy" in busy["message"]

    r = client.post(f"/api/sessions/{sid}/complete", json={"action_id": action["id"], "state_version": v})
    assert r.status_code == 200
    sess = r.json()["session"]
    assert sess["segment_status"]["KUP-004"] == "cleared"
    assert sess["machines"][0]["node"] == "J1"

    nxt = client.get(f"/api/sessions/{sid}/recommendations").json()["recommendation"]
    assert nxt["segment_id"] == "KUP-011"  # the Budnamal road becomes reachable and is ranked first
    assert nxt["start_node"] == "J1"


def test_duplicate_approval_and_completion_are_rejected(client):
    sid = new_session(client)["id"]
    body = {"machine_id": "M-01", "segment_id": "KUP-004", "state_version": 0}
    assert client.post(f"/api/sessions/{sid}/approve", json=body).status_code == 200
    dup = client.post(f"/api/sessions/{sid}/approve", json=body)
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "conflict"
    sess = client.get(f"/api/sessions/{sid}").json()
    aid = sess["actions"][0]["id"]
    ok = client.post(f"/api/sessions/{sid}/complete", json={"action_id": aid, "state_version": sess["version"]})
    assert ok.status_code == 200
    again = client.post(f"/api/sessions/{sid}/complete", json={"action_id": aid, "state_version": ok.json()["session"]["version"]})
    assert again.status_code == 409


def test_approve_must_match_current_recommendation(client):
    sid = new_session(client)["id"]
    r = client.post(f"/api/sessions/{sid}/approve", json={"machine_id": "M-01", "segment_id": "KUP-017", "state_version": 0})
    assert r.status_code == 409
    assert r.json()["error"]["details"]["recommended_segment_id"] == "KUP-004"


def test_override_requires_reason_and_feasibility(client):
    sid = new_session(client)["id"]
    short = client.post(f"/api/sessions/{sid}/override",
                        json={"machine_id": "M-01", "segment_id": "KUP-017", "reason": "x", "state_version": 0})
    assert short.status_code == 422
    unreachable = client.post(f"/api/sessions/{sid}/override",
                              json={"machine_id": "M-01", "segment_id": "KUP-012", "reason": "village request", "state_version": 0})
    assert unreachable.status_code == 422 and "unreachable" in unreachable.json()["error"]["message"]
    ok = client.post(f"/api/sessions/{sid}/override",
                     json={"machine_id": "M-01", "segment_id": "KUP-017", "reason": "Police request for eastern road", "state_version": 0})
    assert ok.status_code == 200
    a = ok.json()["action"]
    assert a["override_reason"] == "Police request for eastern road"
    assert a["recommended_candidate_id"] == "M-01:KUP-004"
    hist = client.get(f"/api/sessions/{sid}/history").json()["history"]
    assert hist[-1]["type"] == "overridden"


def test_reject_excludes_until_next_completion(client):
    sid = new_session(client)["id"]
    r = client.post(f"/api/sessions/{sid}/reject",
                    json={"machine_id": "M-01", "segment_id": "KUP-004", "reason": "bridge inspection pending", "state_version": 0})
    assert r.status_code == 200
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    assert rec["recommendation"]["segment_id"] != "KUP-004"
    assert any(i["segment_id"] == "KUP-004" and "rejected" in i["reason"] for i in rec["infeasible"])


def test_stale_version_conflicts(client):
    sid = new_session(client)["id"]
    r = client.post(f"/api/sessions/{sid}/approve", json={"machine_id": "M-01", "segment_id": "KUP-004", "state_version": 7})
    assert r.status_code == 409 and r.json()["error"]["details"]["current_version"] == 0


def test_version_endpoint_follows_decisions_and_is_small(client):
    sid = new_session(client)["id"]
    r = client.get(f"/api/sessions/{sid}/version")
    assert r.status_code == 200 and r.json() == {"id": sid, "version": 0} and len(r.content) < 100
    assert client.post(f"/api/sessions/{sid}/approve", json={"machine_id": "M-01", "segment_id": "KUP-004",
                                                              "state_version": 0}).status_code == 200
    assert client.get(f"/api/sessions/{sid}/version").json()["version"] == client.get(f"/api/sessions/{sid}").json()["version"] == 1
    r = client.get(f"/api/sessions/{sid}/version", params={"since": 0}).json()
    assert r["changes"] == [{"type": "approved", "segment_id": "KUP-004", "machine_id": "M-01", "state_version": 1}]
    assert r["more_changes"] == 0
    assert client.get(f"/api/sessions/{sid}/version", params={"since": 1}).json()["changes"] == []
    assert client.get(f"/api/sessions/{sid}/version", params={"since": -1}).status_code == 422
    r = client.get("/api/sessions/does-not-exist/version")
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"


def test_session_edits_change_inputs(client):
    s = new_session(client, edits={
        "segment_overrides": [{"segment_id": "KUP-004", "status": "open"}],
        "machine_overrides": [{"machine_id": "M-01", "capacity_m3_per_h": 3000}],
        "requirement_overrides": [{"requirement_id": "P-01", "deadline_min": 300}],
        "added_requirements": [{"id": "P-99", "origin_node": "V3", "urgency": "high", "facility_id": "FAC-CHC",
                                "deadline_min": 400, "journey_type": "dialysis"}],
    })
    assert s["segment_status"]["KUP-004"] == "open"
    assert any(a["requirement_id"] == "P-99" for a in s["access"])
    assert next(a for a in s["access"] if a["requirement_id"] == "P-01")["deadline_min"] == 300


def test_invalid_edits_are_rejected(client):
    r = client.post("/api/scenarios/kupwara-1m/sessions", json={"segment_overrides": [{"segment_id": "NOPE", "status": "open"}]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_request"
    r = client.post("/api/scenarios/kupwara-1m/sessions", json={"machine_overrides": [{"machine_id": "M-01", "capacity_m3_per_h": 0}]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"
    r = client.post("/api/scenarios/kupwara-1m/sessions", json={"added_requirements": [
        {"id": "P-50", "origin_node": "V3", "urgency": "high", "facility_id": "FAC-CHC", "deadline_min": 400,
         "journey_type": "dialysis", "patient_name": "x"}]})
    assert r.status_code == 422


def test_simulate_and_comparison(client):
    assert client.get("/api/scenarios/kupwara-1m/comparison").status_code == 404
    r = client.post("/api/scenarios/kupwara-1m/simulate")
    assert r.status_code == 200 and r.json()["runner"] == "in-process"
    comp = client.get("/api/scenarios/kupwara-1m/comparison").json()["comparison"]
    assert comp["baseline"]["policy"] == "baseline" and comp["snowcare"]["policy"] == "lookahead"
    assert comp["greedy"]["policy"] == "snowcare" and comp["lookahead_note"]
    assert all("greedy" in row for row in comp["summary"])
    assert "identical inputs" in comp["disclaimer"]

    sid = new_session(client, "kupwara-2m")["id"]
    assert client.get(f"/api/sessions/{sid}/comparison").status_code == 404
    assert client.post(f"/api/sessions/{sid}/simulate").status_code == 200
    assert client.get(f"/api/sessions/{sid}/comparison").status_code == 200


def test_unknown_session_and_action(client):
    assert client.get("/api/sessions/doesnotexist").status_code == 404
    sid = new_session(client)["id"]
    r = client.post(f"/api/sessions/{sid}/complete", json={"action_id": "A-999", "state_version": 0})
    assert r.status_code == 404


def test_multi_machine_assignments_do_not_overlap(client):
    sid = new_session(client, "kupwara-2m")["id"]
    r1 = client.get(f"/api/sessions/{sid}/recommendations?machine_id=M-01").json()
    a1 = client.post(f"/api/sessions/{sid}/approve", json={"machine_id": "M-01", "segment_id": r1["recommendation"]["segment_id"],
                                                           "state_version": r1["state_version"]})
    assert a1.status_code == 200
    r2 = client.get(f"/api/sessions/{sid}/recommendations").json()
    assert r2["machine_id"] == "M-02"
    assert r2["recommendation"]["segment_id"] != r1["recommendation"]["segment_id"]
    assert all(c["segment_id"] != r1["recommendation"]["segment_id"] for c in r2["alternatives"])
    busy = client.get(f"/api/sessions/{sid}/recommendations?machine_id=M-01")
    assert busy.status_code == 409


@pytest.mark.parametrize("scenario", ["kupwara-1m", "kupwara-mapped"])
def test_session_view_explains_every_cut_off_patient(client, scenario):
    s = new_session(client, scenario)
    cut = {a["requirement_id"] for a in s["access"] if not a["accessible"]}
    assert cut, "the demo scenarios start with patients cut off"
    assert set(s["cutoff"]) == cut  # one explanation per cut-off patient, none for the others
    statuses = s["segment_status"]
    for rid, c in s["cutoff"].items():
        assert c["requirement_id"] == rid
        assert c["kind"] in {"blocked", "being_cleared", "unknown", "no_road"}
        assert all(statuses[x] == "blocked" for x in c["blocked"])
        assert all(statuses[x] == "unknown" for x in c["unknown"] + c["unknown_shortcut"])
        assert set(c["blocked"]) <= set(c["route_segment_ids"])
        if c["kind"] == "blocked":
            assert c["blocked"] and c["work_min"] > 0
