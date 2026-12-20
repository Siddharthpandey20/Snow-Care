"""Reproducible stress and failure scenarios (D-H), run through the real API in-process.

Each function starts from a bundled scenario, applies a fixed sequence of
operator actions and field observations with fixed timestamps, and returns
what the system computed. ``scripts/stress_report.py`` writes the results to
``docs/STRESS.md``; ``tests/test_stress.py`` asserts the safety properties.
Nothing here is hard-coded output.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

NOW = datetime(2026, 12, 20, 6, 0, tzinfo=timezone.utc)


def _client():
    import os

    from fastapi.testclient import TestClient

    from snowcare.api import app as app_module

    os.environ.pop("SESSION_TABLE", None)
    os.environ.pop("SIMULATION_STATE_MACHINE_ARN", None)
    app_module.get_store.cache_clear()
    app_module.utcnow = lambda: NOW  # fixed wall clock for reproducible observation ages
    return TestClient(app_module.create_app())


def _obs(oid: str, segment: str, condition: str, minutes_ago: float, reporter: str, **kw) -> dict:
    at = NOW - timedelta(minutes=minutes_ago)
    return {
        "id": oid,
        "segment_id": segment,
        "condition": condition,
        "reporter_id": reporter,
        "observed_at": at.isoformat(),
        "created_at": (at + timedelta(minutes=1)).isoformat(),
        **kw,
    }


def _ok(r) -> dict:
    if r.status_code >= 400:
        raise RuntimeError(f"{r.request.method} {r.request.url}: {r.status_code} {r.text}")
    return r.json()


def machine_breakdown() -> dict[str, Any]:
    """D: in the two-machine scenario, M-01 breaks down while clearing its first segment."""
    c = _client()
    s = _ok(c.post("/api/scenarios/kupwara-2m/sessions", json={}))
    sid = s["id"]
    rec = _ok(c.get(f"/api/sessions/{sid}/recommendations?machine_id=M-01"))
    first = rec["recommendation"]["segment_id"]
    _ok(c.post(f"/api/sessions/{sid}/approve",
               json={"machine_id": "M-01", "segment_id": first, "state_version": rec["state_version"]}))
    view = _ok(c.get(f"/api/sessions/{sid}"))
    out = _ok(c.post(f"/api/sessions/{sid}/machines/M-01/availability",
                     json={"available": False, "reason": "Hydraulic failure reported by crew", "state_version": view["version"]}))
    after = out["session"]
    nxt = _ok(c.get(f"/api/sessions/{sid}/recommendations"))
    m01 = c.get(f"/api/sessions/{sid}/recommendations?machine_id=M-01").json()
    return {
        "first_assignment": first,
        "aborted_action": out["aborted_action"],
        "segment_status_after": after["segment_status"][first],
        "next_machine": nxt["machine_id"],
        "next_segment": nxt["recommendation"]["segment_id"] if nxt["recommendation"] else None,
        "m01_candidates": len(m01.get("alternatives", [])) + (1 if m01.get("recommendation") else 0),
        "m01_infeasible_codes": sorted({i["code"] for i in m01.get("infeasible", [])}),
        "history_tail": [h["type"] for h in after["history"][-2:]],
    }


def conflicting_reports() -> dict[str, Any]:
    """E: after the main road opens, two crews disagree about the Chowkibal-Budnamal road (KUP-011)."""
    c = _client()
    s = _ok(c.post("/api/scenarios/kupwara-1m/sessions", json={}))
    sid = s["id"]
    rec = _ok(c.get(f"/api/sessions/{sid}/recommendations"))
    r = _ok(c.post(f"/api/sessions/{sid}/approve",
                   json={"machine_id": "M-01", "segment_id": rec["recommendation"]["segment_id"],
                         "state_version": rec["state_version"]}))
    act = r["action"]
    _ok(c.post(f"/api/sessions/{sid}/complete", json={"action_id": act["id"], "state_version": r["session"]["version"]}))
    batch = [
        _obs("0b8f0f9e-6a4e-4c41-9b0c-000000000e01", "KUP-011", "passable", 40, "FW-NORTH", machine_passable="yes"),
        _obs("0b8f0f9e-6a4e-4c41-9b0c-000000000e02", "KUP-011", "blocked", 25, "FW-SOUTH",
             snow_depth_range="60-100", machine_passable="no"),
    ]
    view = _ok(c.post(f"/api/sessions/{sid}/observations", json={"observations": batch}))["session"]
    rec = _ok(c.get(f"/api/sessions/{sid}/recommendations"))
    top = rec["recommendation"]
    approve = c.post(f"/api/sessions/{sid}/approve",
                     json={"machine_id": "M-01", "segment_id": top["segment_id"], "state_version": rec["state_version"]})
    sens = _ok(c.get(f"/api/sessions/{sid}/sensitivity"))
    cond = view["conditions"]["KUP-011"]
    return {
        "recommended": top["segment_id"],
        "review_segments": top["review_segments"],
        "conflict": cond["conflict"],
        "kept_reports": len(cond["conflicting"]),
        "planning_status_unchanged": view["segment_status"]["KUP-011"],
        "approve_status": approve.status_code,
        "approve_code": approve.json().get("error", {}).get("code"),
        "robustness": sens["label"],
        "robustness_reason": sens["label_reason"],
    }


def stale_information() -> dict[str, Any]:
    """F: the depot access road (open) was last reported passable 8 h ago; stale threshold is 6 h."""
    c = _client()
    s = _ok(c.post("/api/scenarios/kupwara-1m/sessions", json={}))
    sid = s["id"]
    old = _obs("0b8f0f9e-6a4e-4c41-9b0c-000000000f01", "KUP-001", "passable", 480, "FW-DEPOT")
    view = _ok(c.post(f"/api/sessions/{sid}/observations", json={"observations": [old]}))["session"]
    rec = _ok(c.get(f"/api/sessions/{sid}/recommendations"))
    conf = {x["segment_id"]: x for x in rec["recommendation"]["input_confidence"]}
    cond = view["conditions"]["KUP-001"]
    return {
        "category": cond["category"],
        "confidence": cond["confidence"],
        "age_h": round(cond["latest"]["age_min"] / 60, 1),
        "stale_threshold_h": s["scenario"]["parameters"]["observation_stale_min"] / 60,
        "on_recommended_path": "KUP-001" in conf,
        "path_confidence": conf.get("KUP-001", {}).get("confidence"),
        "explanation": cond["explanation"],
        "stale_count": view["observation_overview"]["stale"],
        "planning_status": view["segment_status"]["KUP-001"],
    }


def no_feasible_medical_action() -> dict[str, Any]:
    """G: one machine with a 3-hour shift. No clearance it can finish restores or advances medical access."""
    c = _client()
    edits = {"machine_overrides": [{"machine_id": "M-01", "operating_time_min": 180}]}
    s = _ok(c.post("/api/scenarios/kupwara-1m/sessions", json=edits))
    rec = _ok(c.get(f"/api/sessions/{s['id']}/recommendations"))
    top = rec["recommendation"]
    return {
        "medical_benefit_available": rec["medical_benefit_available"],
        "message": rec["message"],
        "top_segment": top["segment_id"] if top else None,
        "top_is_fallback": bool(top and top["fallback"]),
        "top_beneficiaries": len(top["beneficiaries"]) if top else 0,
        "top_reason_codes": top["reason_codes"] if top else [],
        "feasible_candidates": (1 if top else 0) + len(rec["alternatives"]),
        "infeasible_by_code": {code: sum(1 for i in rec["infeasible"] if i["code"] == code)
                               for code in sorted({i["code"] for i in rec["infeasible"]})},
    }


def operator_rejects() -> dict[str, Any]:
    """H: the operator rejects the top recommendation (e.g. a crew reports the approach is unsafe)."""
    c = _client()
    s = _ok(c.post("/api/scenarios/kupwara-1m/sessions", json={}))
    sid = s["id"]
    rec = _ok(c.get(f"/api/sessions/{sid}/recommendations"))
    top = rec["recommendation"]["segment_id"]
    whatif = _ok(c.get(f"/api/sessions/{sid}/whatif"))
    alt = next(o for o in whatif["options"] if not o["recommended"])
    _ok(c.post(f"/api/sessions/{sid}/reject", json={
        "machine_id": "M-01", "segment_id": top, "reason": "Crew reports avalanche risk on the approach",
        "state_version": rec["state_version"]}))
    rec2 = _ok(c.get(f"/api/sessions/{sid}/recommendations"))
    nxt = rec2["recommendation"]
    approve = _ok(c.post(f"/api/sessions/{sid}/approve", json={
        "machine_id": "M-01", "segment_id": nxt["segment_id"], "state_version": rec2["state_version"]}))
    _ok(c.post(f"/api/sessions/{sid}/complete", json={
        "action_id": approve["action"]["id"], "state_version": approve["session"]["version"]}))
    rec3 = _ok(c.get(f"/api/sessions/{sid}/recommendations"))
    offered_again = [x["segment_id"] for x in [rec3["recommendation"], *rec3["alternatives"]] if x]
    hist = _ok(c.get(f"/api/sessions/{sid}/history"))["history"]
    return {
        "rejected": top,
        "whatif_alternative": alt["segment_id"],
        "whatif_changes_if_rejected": [ch["text"] for ch in alt["changes"]],
        "rejected_code_at_decision": next(i["code"] for i in rec2["infeasible"] if i["segment_id"] == top),
        "next_recommendation": nxt["segment_id"],
        "next_is_fallback": nxt["fallback"],
        "rejected_offered_again_after_completion": top in offered_again,
        "rejection_in_history": [h["reason"] for h in hist if h["type"] == "rejected"],
    }


SCENARIOS = {
    "D": ("Machine breakdown", machine_breakdown),
    "E": ("Conflicting road observations", conflicting_reports),
    "F": ("Stale information", stale_information),
    "G": ("No feasible medical-access action", no_feasible_medical_action),
    "H": ("Operator rejects the recommendation", operator_rejects),
}
