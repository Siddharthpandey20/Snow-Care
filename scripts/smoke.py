#!/usr/bin/env python3
"""End-to-end smoke test against a running SnowCare deployment (standard library only).

Usage:  python3 scripts/smoke.py https://dxxxx.cloudfront.net
        python3 scripts/smoke.py http://localhost:8000

Exercises: health, scenarios, session creation, recommendation, approval,
duplicate-approval rejection, completion, dynamic re-ranking, response compression, field-report
idempotency (DynamoDB conditional writes when deployed), API errors staying
JSON (not rewritten by CloudFront), sensitivity, what-if, and the
baseline-vs-SnowCare comparison (via Step Functions when deployed).
"""

from __future__ import annotations

import gzip
import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

TOKEN = os.environ.get("SNOWCARE_TOKEN", "").strip()  # an operator's access token, only for AuthMode=cognito


def call(base: str, method: str, path: str, body: dict | None = None, token: str | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    headers = {"content-type": "application/json"}
    if token if token is not None else TOKEN:
        headers["authorization"] = f"Bearer {token if token is not None else TOKEN}"
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            status, raw, ctype = resp.status, resp.read(), resp.headers.get("content-type", "")
    except urllib.error.HTTPError as err:
        status, raw, ctype = err.code, err.read(), err.headers.get("content-type", "")
    if "json" not in ctype:
        return status, {"_non_json": raw[:80].decode(errors="replace")}
    return status, json.loads(raw or b"{}")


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
    if (health.get("auth") or {}).get("mode") == "cognito":
        st, _ = call(base, "GET", "/api/scenarios", token="")
        check("sign-in enforced: GET /api/scenarios without a token is refused (401)", st == 401, str(st))
        if not TOKEN:
            print("  Sign-in is enabled. To test the rest, set SNOWCARE_TOKEN to an operator's access token (see docs/AUTH.md).")
            print("RESULT: " + ("FAIL" if failures else "PARTIAL (sign-in enforced; signed-in checks not run)"))
            return 1 if failures else 0

    st, body = call(base, "GET", "/api/scenarios")
    ids = [s["id"] for s in body.get("scenarios", [])]
    check("GET /api/scenarios", st == 200 and "kupwara-1m" in ids, ", ".join(ids))

    st, sess = call(base, "POST", "/api/scenarios/kupwara-1m/sessions", {})
    check("POST session", st == 201, sess.get("id", str(sess)))
    if st != 201:
        return 1
    sid = sess["id"]

    # Compressed responses for slow links: the body must decode to the same operation. Whether a gzip-accepting
    # browser receives it compressed depends on CloudFront forwarding Accept-Encoding; reported, not required.
    headers = {"accept-encoding": "gzip"} | ({"authorization": f"Bearer {TOKEN}"} if TOKEN else {})
    req = urllib.request.Request(base.rstrip("/") + f"/api/sessions/{sid}", headers=headers)
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw, enc = resp.read(), resp.headers.get("content-encoding", "")
    body = json.loads(gzip.decompress(raw) if enc == "gzip" else raw)
    check("GET session with Accept-Encoding: gzip decodes to the same operation", body.get("id") == sid,
          f"{len(raw) // 1024} KB transferred, {'gzip' if enc == 'gzip' else 'not compressed on this path'}")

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

    st, missing = call(base, "GET", "/api/sessions/does-not-exist")
    check("unknown session is a JSON 404", st == 404 and missing.get("error", {}).get("code") == "not_found",
          str(missing)[:80])

    seg_id = best.get("segment_id") or "KUP-001"
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    obs = {
        "id": str(uuid.uuid4()), "segment_id": seg_id, "condition": "blocked", "snow_depth_range": "30-60",
        "machine_passable": "no", "reporter_id": "FW-SMOKE", "observed_at": now, "created_at": now,
    }
    st, first = call(base, "POST", f"/api/sessions/{sid}/observations", {"observations": [obs]})
    st2, again = call(base, "POST", f"/api/sessions/{sid}/observations", {"observations": [obs]})
    r1 = [r.get("status") for r in first.get("results", [])]
    r2 = [r.get("status") for r in again.get("results", [])]
    check("field report stored once, retry is a duplicate", st == 200 and st2 == 200 and r1 == ["created"] and r2 == ["duplicate"],
          f"{r1} then {r2}")

    st, sens = call(base, "GET", f"/api/sessions/{sid}/sensitivity")
    check("GET sensitivity", st == 200 and sens.get("executed") == 11, sens.get("statement", str(sens))[:90])
    st, wi = call(base, "GET", f"/api/sessions/{sid}/whatif")
    check("GET what-if", st in (200, 422) and ("options" in wi or "error" in wi), (wi.get("statement") or str(wi))[:90])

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
