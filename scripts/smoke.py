#!/usr/bin/env python3
"""End-to-end smoke test against a running SnowCare deployment (standard library only).

Usage:  python3 scripts/smoke.py https://dxxxx.cloudfront.net
        python3 scripts/smoke.py http://localhost:8000

Exercises: health, scenarios, session creation, recommendation, approval,
duplicate-approval rejection, completion, dynamic re-ranking, and the
baseline-vs-SnowCare comparison (via Step Functions when deployed).
"""

from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request


def call(base: str, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method,
                                 headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read() or b"{}")


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    base = sys.argv[1]
    failures = 0

    def check(label: str, ok: bool, detail: str = "") -> None:
        nonlocal failures
        failures += 0 if ok else 1
        print(f"  [{'PASS' if ok else 'FAIL'}] {label}{' - ' + detail if detail else ''}")

    print(f"SnowCare smoke test against {base}")
    st, health = call(base, "GET", "/health")
    check("GET /health", st == 200 and health.get("status") == "ok", json.dumps(health))

    st, body = call(base, "GET", "/api/scenarios")
    ids = [s["id"] for s in body.get("scenarios", [])]
    check("GET /api/scenarios", st == 200 and "kupwara-1m" in ids, ", ".join(ids))

    st, sess = call(base, "POST", "/api/scenarios/kupwara-1m/sessions", {})
    check("POST session", st == 201, sess.get("id", str(sess)))
    if st != 201:
        return 1
    sid = sess["id"]

    st, rec = call(base, "GET", f"/api/sessions/{sid}/recommendations")
    best = rec.get("recommendation") or {}
    check("GET recommendations", st == 200 and bool(best), f"{best.get('segment_id')}: {best.get('explanation', '')[:90]}")

    decision = {"machine_id": best.get("machine_id"), "segment_id": best.get("segment_id"), "state_version": rec.get("state_version")}
    st, appr = call(base, "POST", f"/api/sessions/{sid}/approve", decision)
    check("POST approve", st == 200, appr.get("action", {}).get("id", str(appr)))
    st, dup = call(base, "POST", f"/api/sessions/{sid}/approve", decision)
    check("duplicate approve rejected (409)", st == 409)

    if "action" in appr:
        st, done = call(base, "POST", f"/api/sessions/{sid}/complete",
                        {"action_id": appr["action"]["id"], "state_version": appr["session"]["version"]})
        check("POST complete", st == 200, f"cleared {appr['action']['segment_id']}")
        st, rec2 = call(base, "GET", f"/api/sessions/{sid}/recommendations")
        nxt = rec2.get("recommendation") or {}
        check("re-ranked recommendation after completion", st == 200 and nxt.get("segment_id") != best.get("segment_id"),
              f"next {nxt.get('segment_id')} from {nxt.get('start_node')}")

    st, sim = call(base, "POST", f"/api/sessions/{sid}/simulate")
    comp = sim.get("comparison", {})
    check("POST simulate (comparison)", st == 200 and "verdict" in comp, f"runner={sim.get('runner')}")
    if "verdict" in comp:
        print(f"         {comp['verdict']}")
    st, _ = call(base, "GET", f"/api/sessions/{sid}/comparison")
    check("GET comparison", st == 200)
    st, hist = call(base, "GET", f"/api/sessions/{sid}/history")
    check("GET history", st == 200 and len(hist.get("history", [])) >= 3, f"{len(hist.get('history', []))} events")

    print("RESULT:", "PASS" if failures == 0 else f"{failures} check(s) failed")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
