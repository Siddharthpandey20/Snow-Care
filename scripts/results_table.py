#!/usr/bin/env python3
"""Compute the strategy comparison for every bundled scenario and write it for the landing page.

    python scripts/results_table.py           # write frontend/src/data/results.json
    python scripts/results_table.py --check   # fail if the committed file is out of date

Every number on the landing page's results table comes from this file, and this file comes from the simulator.
Scenarios where the road-class baseline does as well or better are kept, not filtered out.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend" / "src"))

from snowcare.domain.simulate import compare  # noqa: E402
from snowcare.scenarios import _bundled  # noqa: E402

OUT = ROOT / "frontend" / "src" / "data" / "results.json"
METRICS = ["restored_access", "restored_before_deadline", "time_critical_before_deadline", "still_unreachable", "weighted_access_restored"]


def outcome(baseline: dict, planner: dict) -> str:
    """A coarse, rule-based label: which strategy restores more time-critical access on time, then more access."""
    keys = ["time_critical_before_deadline", "restored_before_deadline", "restored_access"]
    better = [planner[k] > baseline[k] for k in keys]
    worse = [planner[k] < baseline[k] for k in keys]
    if not any(better) and not any(worse):
        return "same"
    if any(better) and not any(worse):
        return "snowcare"
    if any(worse) and not any(better):
        return "baseline"
    return "mixed"


def build() -> dict:
    rows = []
    for sid, sc in _bundled().items():
        c = compare(sc)
        pick = lambda r: {m: round(getattr(r.metrics, m), 2) for m in METRICS}  # noqa: E731
        base, plan = pick(c.baseline), pick(c.snowcare)
        rows.append({
            "id": sid,
            "title": sc.meta.title,
            "geometry": sc.meta.provenance.geometry_status,
            "machines": len(sc.machines),
            "requirements": c.snowcare.metrics.requirements_total,
            "baseline": base,
            "greedy": pick(c.greedy) if c.greedy else None,
            "snowcare": plan,
            "outcome": outcome(base, plan),
        })
    return {"generated_by": "scripts/results_table.py", "metrics": METRICS, "scenarios": rows}


def main() -> int:
    text = json.dumps(build(), indent=2, ensure_ascii=False) + "\n"
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print(f"{OUT.relative_to(ROOT)} is out of date; run scripts/results_table.py", file=sys.stderr)
            return 1
        print("results table is up to date")
        return 0
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
