# Build status

Updated 2026-12-20 (IST). Branch `claude/ecstatic-ptolemy-1aom5w`, PR #1 (draft).

## Done and verified

| Area | Status | Evidence |
|---|---|---|
| MVP planner, approval loop, baseline comparison, AWS SAM stack | Done | 116 backend tests, moto tests for DynamoDB/S3/Step Functions |
| P0 data gate | Outcome 2: no reliable road data reachable (PMGSY, OSM, NIC MapServer, State GIS, Survey of India) | `docs/DATA.md` |
| P0 provenance | Per-segment geometry status and per-attribute sources (verified / reconstructed / synthetic / operator), shown in UI | Inspect card, Assumptions → Provenance |
| P0 reported length | `budnamal-reported-length` scenario (21 km, Kupwara Times) | Mixed result, README table |
| P1 offline PWA | Manifest, service worker, cached shell + scenario + GeoJSON, IndexedDB queue, UUID idempotency, backoff, failed-record visibility | `frontend/e2e/offline-flow.cjs`: 21 checks PASS |
| P1 conflicts | Append-only reports, freshness, conflict/contradiction review gate (409 `review_required`), operator resolution with reason | `test_observations.py`, e2e |
| P2 uncertainty | Input confidence by category, 11-configuration sensitivity, robust / sensitive / insufficient-data labels, unknown never routed | `test_sensitivity_explain.py` |
| P3 explainability | Reason codes, top-3 with why-not, route + bottleneck highlight | UI, tests |
| P4 dashboard | Overview separates simulated scenario state from real-time field reports; no live indicator | UI |
| Stress D–G | Breakdown, conflicting reports, stale info, no feasible benefit | `docs/STRESS.md` (generated, `--check` in tests) |

## Checks

`pytest` 116 passed · `ruff` clean · `build_scenarios.py --check` · `stress_report.py --check` · `tsc` clean · `vitest` 14 passed · `vite build` OK · offline e2e PASS.

## Owner actions (not done by the agent)

1. `scripts/deploy.sh` with your AWS credentials (no deploy was performed), then `python3 scripts/smoke.py https://<cloudfront>`.
2. Add the CloudFront URL and video link to README and `docs/SUBMISSION.md`.
3. Record the video (`docs/DEMO.md`) and submit before 20 Dec 2026, midnight IST.
4. Review and merge PR #1 yourself.

## Known limits

Geometry not surveyed; medical data synthetic; greedy planner; confidence labels are rules, not probabilities.
