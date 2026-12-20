"""Field observations: idempotent sync, conflict preservation, freshness and operator resolution."""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from snowcare.api import app as app_module
from snowcare.domain.models import PlannerParameters
from snowcare.domain.observations import (
    Confidence,
    Freshness,
    ObservationIn,
    freshness,
    summarise_segment,
)

NOW = datetime(2026, 12, 20, 6, 0, tzinfo=timezone.utc)


def obs(segment="KUP-011", condition="passable", minutes_ago=10.0, **kw) -> dict:
    at = NOW - timedelta(minutes=minutes_ago)
    body = {
        "id": kw.pop("id", str(uuid.uuid4())),
        "segment_id": segment,
        "condition": condition,
        "reporter_id": kw.pop("reporter_id", "FW-7KQ2"),
        "observed_at": at.isoformat(),
        "created_at": (at + timedelta(seconds=30)).isoformat(),
    }
    body.update(kw)
    return body


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("SESSION_TABLE", raising=False)
    monkeypatch.delenv("SIMULATION_STATE_MACHINE_ARN", raising=False)
    monkeypatch.setattr(app_module, "utcnow", lambda: NOW)
    app_module.get_store.cache_clear()
    return TestClient(app_module.create_app())


def session(client, scenario="kupwara-1m", edits=None):
    r = client.post(f"/api/scenarios/{scenario}/sessions", json=edits)
    assert r.status_code == 201, r.text
    return r.json()


def post(client, sid, *items):
    r = client.post(f"/api/sessions/{sid}/observations", json={"observations": list(items)})
    assert r.status_code == 200, r.text
    return r.json()


# ---------------------------------------------------------------- model rules
def test_freshness_thresholds_are_configurable():
    p = PlannerParameters(observation_fresh_min=30, observation_stale_min=90)
    assert freshness(29, p) == Freshness.fresh
    assert freshness(60, p) == Freshness.aging
    assert freshness(91, p) == Freshness.stale
    with pytest.raises(ValueError):
        PlannerParameters(observation_fresh_min=120, observation_stale_min=60)


def test_notes_with_personal_identifiers_are_rejected():
    with pytest.raises(ValueError, match="personal"):
        ObservationIn.model_validate(obs(note="call 9876543210"))
    with pytest.raises(ValueError, match="personal"):
        ObservationIn.model_validate(obs(note="driver ABCDE1234F"))
    ok = ObservationIn.model_validate(obs(note="drift near culvert, 2 m wide"))
    assert ok.note == "drift near culvert, 2 m wide"


def test_naive_timestamps_rejected():
    bad = obs()
    bad["observed_at"] = "2026-12-20T05:00:00"
    with pytest.raises(ValueError, match="timezone"):
        ObservationIn.model_validate(bad)


def test_old_blocked_report_is_stale_not_current_truth():
    p = PlannerParameters()
    o = ObservationIn.model_validate(obs(condition="blocked", minutes_ago=p.observation_stale_min + 60))
    s = summarise_segment("KUP-001", "open", [o], p, NOW)
    assert s.stale and s.latest.freshness == Freshness.stale
    assert not s.needs_review and not s.contradicts_plan  # stale reports never override the plan
    assert s.confidence == Confidence.low and s.category == "stale"


def test_unknown_report_stays_unknown():
    p = PlannerParameters()
    o = ObservationIn.model_validate(obs(condition="unknown", minutes_ago=5))
    s = summarise_segment("KUP-011", "blocked", [o], p, NOW)
    assert s.category == "reported_unknown" and not s.needs_review and s.confidence == Confidence.low


# ---------------------------------------------------------------- sync
def test_online_save_then_retry_is_idempotent(client):
    sid = session(client)["id"]
    item = obs(condition="blocked", snow_depth_range="30-60", machine_passable="no")
    first = post(client, sid, item)
    assert first["results"] == [{"id": item["id"], "status": "created"}]
    # A device that lost the response retries the same record twice: no duplicates.
    again = post(client, sid, item, item)
    assert [r["status"] for r in again["results"]] == ["duplicate", "duplicate"]
    listed = client.get(f"/api/sessions/{sid}/observations").json()
    assert len(listed["observations"]) == 1
    assert listed["observations"][0]["sync_state"] == "synced"
    assert again["session"]["observation_overview"]["total"] == 1


def test_offline_queue_batch_sync_accepts_each_record_independently(client):
    sid = session(client)["id"]
    good1, good2 = obs(minutes_ago=200), obs(segment="KUP-013", condition="blocked", minutes_ago=190)
    unknown_seg = obs(segment="KUP-999")
    future = obs(minutes_ago=-60)
    invalid = obs(condition="melted")
    res = post(client, sid, good1, unknown_seg, good2, future, invalid)["results"]
    assert [r["status"] for r in res] == ["created", "rejected", "created", "rejected", "rejected"]
    assert res[1]["code"] == "unknown_segment"
    assert res[3]["code"] == "future_timestamp"
    assert res[4]["code"] == "validation_error" and res[4]["id"] == invalid["id"]


def test_same_id_different_content_is_rejected_not_overwritten(client):
    sid = session(client)["id"]
    item = obs(condition="blocked")
    post(client, sid, item)
    tampered = {**item, "condition": "passable"}
    res = post(client, sid, tampered)["results"][0]
    assert res["status"] == "rejected" and res["code"] == "id_conflict"
    kept = client.get(f"/api/sessions/{sid}/observations").json()["observations"]
    assert len(kept) == 1 and kept[0]["condition"] == "blocked"


def test_batch_size_is_bounded(client):
    sid = session(client)["id"]
    r = client.post(f"/api/sessions/{sid}/observations", json={"observations": [obs() for _ in range(51)]})
    assert r.status_code == 422


# ---------------------------------------------------------------- conflicts and review
def test_conflicting_reports_are_both_preserved_and_flagged(client):
    sid = session(client)["id"]
    a = obs(segment="KUP-001", condition="passable", minutes_ago=30, reporter_id="FW-AAAA")
    b = obs(segment="KUP-001", condition="blocked", minutes_ago=20, reporter_id="FW-BBBB", snow_depth_range="60-100")
    view = post(client, sid, a, b)["session"]
    cond = view["conditions"]["KUP-001"]
    assert cond["conflict"] and cond["needs_review"] and cond["category"] == "conflicting"
    assert {o["id"] for o in cond["conflicting"]} == {a["id"], b["id"]}
    assert cond["latest"]["id"] == b["id"]
    assert len(client.get(f"/api/sessions/{sid}/observations").json()["observations"]) == 2
    # The plan itself has not changed: an observation is evidence, not truth.
    assert view["segment_status"]["KUP-001"] == "open"


def test_conflict_on_recommended_path_blocks_approval_until_resolved(client):
    s = session(client)
    sid = s["id"]
    # KUP-001 (depot access) is on M-01's approach to the recommended KUP-004.
    post(client, sid, obs(segment="KUP-001", condition="passable", minutes_ago=30),
         obs(segment="KUP-001", condition="blocked", minutes_ago=20, reporter_id="FW-BBBB"))
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    top = rec["recommendation"]
    assert top["segment_id"] == "KUP-004" and top["review_segments"] == ["KUP-001"]
    r = client.post(f"/api/sessions/{sid}/approve",
                    json={"machine_id": "M-01", "segment_id": "KUP-004", "state_version": rec["state_version"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "review_required"

    ids = [o["id"] for o in client.get(f"/api/sessions/{sid}/observations").json()["observations"]]
    r = client.post(f"/api/sessions/{sid}/segments/KUP-001/resolve",
                    json={"status": "open", "reason": "Crew lead confirmed by radio", "state_version": rec["state_version"],
                          "observation_ids": ids})
    assert r.status_code == 200, r.text
    view = r.json()["session"]
    assert view["conditions"]["KUP-001"]["needs_review"] is False
    assert view["resolutions"]["KUP-001"]["observation_ids"] == sorted(ids)
    assert view["history"][-1]["type"] == "condition_resolved"
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    assert rec["recommendation"]["review_segments"] == []
    r = client.post(f"/api/sessions/{sid}/approve",
                    json={"machine_id": "M-01", "segment_id": "KUP-004", "state_version": rec["state_version"]})
    assert r.status_code == 200


def test_resolution_rejects_unknown_observation_ids_and_missing_depth(client):
    s = session(client)
    sid, v = s["id"], s["version"]
    r = client.post(f"/api/sessions/{sid}/segments/KUP-002/resolve",
                    json={"status": "open", "reason": "checked", "state_version": v,
                          "observation_ids": [str(uuid.uuid4())]})
    assert r.status_code == 422
    # KUP-002 is open with no depth: planning it as blocked needs an explicit depth.
    r = client.post(f"/api/sessions/{sid}/segments/KUP-002/resolve",
                    json={"status": "blocked", "reason": "drift reported", "state_version": v})
    assert r.status_code == 422 and "snow_depth_m" in r.json()["error"]["message"]


def test_field_report_resolved_open_reranks_recommendations(client):
    s = session(client)
    sid = s["id"]
    # Villagers report the upper hamlet track cleared by hand.
    post(client, sid, obs(segment="KUP-013", condition="passable", machine_passable="yes", minutes_ago=15))
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    cond = client.get(f"/api/sessions/{sid}").json()["conditions"]["KUP-013"]
    assert cond["contradicts_plan"] and cond["category"] == "contradicted"
    before = {b["requirement_id"]: b["remaining_clearances"] for c in [rec["recommendation"], *rec["alternatives"]]
              for b in c["beneficiaries"]}
    r = client.post(f"/api/sessions/{sid}/segments/KUP-013/resolve",
                    json={"status": "open", "reason": "Field report confirmed by panchayat", "state_version": rec["state_version"]})
    assert r.status_code == 200
    view = r.json()["session"]
    assert view["segment_status"]["KUP-013"] == "open"
    seg = next(x for x in view["scenario"]["segments"] if x["id"] == "KUP-013")
    assert seg["attribute_sources"]["status"] == "operator"
    after = client.get(f"/api/sessions/{sid}/recommendations").json()
    p04 = [b for c in [after["recommendation"], *after["alternatives"]] for b in c["beneficiaries"] if b["requirement_id"] == "P-04"]
    assert p04 and all("KUP-013" not in b["remaining_clearances"] for b in p04)
    assert "KUP-013" in (before.get("P-04") or ["KUP-013"])


def test_reblocking_a_road_withdraws_access(client):
    s = session(client)
    sid = s["id"]
    p07 = next(a for a in s["access"] if a["requirement_id"] == "P-07")
    assert p07["accessible"]
    r = client.post(f"/api/sessions/{sid}/segments/KUP-003/resolve",
                    json={"status": "blocked", "snow_depth_m": 0.5, "reason": "Avalanche debris reported",
                          "state_version": s["version"]})
    assert r.status_code == 200
    body = r.json()
    assert "P-07" in body["lost_access"]
    assert next(a for a in body["session"]["access"] if a["requirement_id"] == "P-07")["accessible"] is False


def test_unknown_condition_is_never_routed_or_planned(client):
    s = session(client)
    sid = s["id"]
    r = client.post(f"/api/sessions/{sid}/segments/KUP-011/resolve",
                    json={"status": "unknown", "reason": "No report for two days", "state_version": s["version"]})
    assert r.status_code == 200
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    segs = {c["segment_id"] for c in [rec["recommendation"], *rec["alternatives"]]}
    assert "KUP-011" not in segs
    inf = next(i for i in rec["infeasible"] if i["segment_id"] == "KUP-011")
    assert inf["code"] == "INSUFFICIENT_DATA"
    gap = next(g for g in rec["data_gaps"] if g["segment_id"] == "KUP-011")
    assert {"P-01", "P-04"} <= set(gap["requirement_ids"])
    for c in [rec["recommendation"], *rec["alternatives"]]:
        for b in c["beneficiaries"]:
            assert "KUP-011" not in b["route_segment_ids"]
    view = client.get(f"/api/sessions/{sid}").json()
    assert view["conditions"]["KUP-011"]["confidence"] == "none"
    assert view["observation_overview"]["unknown"] == 1


# ------------------------------------------------------------------ hazards (one tap, no typing)
def test_hazards_are_a_fixed_list_normalised_and_shown_to_the_operator(client):
    sid = session(client)["id"]
    item = obs(segment="KUP-013", condition="blocked", hazards=["ice", "drift", "ice"])
    assert post(client, sid, item)["results"][0]["status"] == "created"
    stored = client.get(f"/api/sessions/{sid}/observations").json()["observations"][0]
    assert stored["hazards"] == ["drift", "ice"]  # deduplicated, in a fixed order
    brief = client.get(f"/api/sessions/{sid}").json()["conditions"]["KUP-013"]["latest"]
    assert brief["hazards"] == ["drift", "ice"]
    bad = obs(hazards=["wolves"])
    assert post(client, sid, bad)["results"][0]["code"] == "validation_error"


def test_hazard_order_does_not_matter_but_a_different_set_is_an_id_conflict(client):
    sid = session(client)["id"]
    item = obs(condition="blocked", hazards=["ice", "drift"])
    post(client, sid, item)
    assert post(client, sid, {**item, "hazards": ["drift", "ice"]})["results"][0]["status"] == "duplicate"
    res = post(client, sid, {**item, "hazards": ["drift"]})["results"][0]
    assert res["status"] == "rejected" and res["code"] == "id_conflict"


def test_reports_without_hazards_keep_their_idempotency_hash():
    """A report queued on a phone before hazards existed must still be recognised as a duplicate."""
    import hashlib
    import json

    body = obs(condition="blocked", snow_depth_range="30-60")
    o = ObservationIn.model_validate(body)
    legacy = {k: v for k, v in o.model_dump(mode="json").items() if k != "hazards"}
    expected = hashlib.sha256(json.dumps(legacy, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    assert o.payload_hash() == expected
    assert ObservationIn.model_validate({**body, "hazards": []}).payload_hash() == expected
