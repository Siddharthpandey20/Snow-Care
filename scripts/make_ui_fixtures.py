"""Regenerate frontend/src/lib/__fixtures__/recommendations.json from the real API.

The frontend composes explanations in English and Hindi from structured planner output; its test
checks that the English text equals the planner's own wording on these states (the opening state
and successive approved states of three scenarios, including lookahead reorderings).

    PYTHONPATH=backend/src python scripts/make_ui_fixtures.py
"""

import json
from pathlib import Path

from fastapi.testclient import TestClient
from snowcare.api.app import create_app

OUT = Path(__file__).resolve().parents[1] / "frontend/src/lib/__fixtures__/recommendations.json"


def main() -> None:
    client = TestClient(create_app())
    out: dict = {"scenarios": {}, "cases": {}}
    for sc in ["kupwara-1m", "kupwara-2m", "budnamal-reported-length"]:
        s = client.post(f"/api/scenarios/{sc}/sessions", json={}).json()
        out["scenarios"][sc] = s["scenario"]
        for step in range(8):
            r = client.get(f"/api/sessions/{s['id']}/recommendations", params={"limit": 20}).json()
            rec = r.get("recommendation")
            if not rec:
                break
            if step == 0 or len(r["alternatives"]) >= 2:
                out["cases"][f"{sc}-step{step}"] = {"scenario_id": sc, "recs": r}
            body = {"machine_id": rec["machine_id"], "segment_id": rec["segment_id"], "state_version": r["state_version"]}
            s = client.post(f"/api/sessions/{s['id']}/approve", json=body).json()["session"]
            if all(m["action_id"] for m in s["machines"] if m["available"]):
                act = min((a for a in s["actions"] if a["status"] == "in_progress"), key=lambda a: a["finish_time_min"])
                body = {"action_id": act["id"], "state_version": s["version"]}
                s = client.post(f"/api/sessions/{s['id']}/complete", json=body).json()["session"]
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {len(out['cases'])} cases to {OUT}")


if __name__ == "__main__":
    main()
