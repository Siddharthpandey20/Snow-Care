# Build status

Updated 2026-12-20. Branch `claude/ecstatic-ptolemy-1aom5w`, PR #1 (draft). Nothing has been deployed.

## Completed improvements

- **Planner (counterexample-tested):** credit for clearances that open machine access to a patient route; restoration plans avoid operator-rejected roads; multi-step plans defer to a free machine that restores the same patient sooner; unreachable candidates name the clearances needed first.
- **Shift what-if:** `GET /api/sessions/{sid}/whatif` and "Compare choices" in the UI; per-patient gains, losses and lateness; flags when another first move beats the greedy choice over the shift.
- **Network checks:** components, isolated places, possible duplicates, unservable and unknown-dependent requirements, in the API and the Assumptions tab.
- **Operator safety:** two-step confirmation for approve and complete; field reports orphaned by a new operation are kept and can be re-sent explicitly.
- **Performance:** union-find reachability and lazy routes; 900-node grid simulation ~2 s, what-if ~4 s, identical outputs.
- **Accessibility and mobile:** contrast, labels, headings and focus fixed (axe-core run ad hoc: 0 violations desktop and mobile); field report usable on phones.
- **AWS:** removed CloudFront custom error responses that turned API 404s into 200 HTML; managed security headers; 14-day Lambda log retention; DynamoDB point-in-time recovery; deploy script refuses stuck stack states; smoke test covers 404s, observation idempotency, sensitivity and what-if.
- **Stress H:** operator rejection added to `docs/STRESS.md`.

## Current test status

`pytest` 133 passed · `ruff` clean · `cfn-lint` clean · `build_scenarios.py --check` · `stress_report.py --check` · `tsc` clean · `vitest` 16 passed · `vite build` OK · `e2e/offline-flow.cjs` 25 checks PASS · `e2e/operator-flow.cjs` 17 checks PASS · `scripts/smoke.py` PASS against the local API.

## Remaining blockers

- No verified road geometry was reachable from the build environment (see `docs/DATA.md`); all geometry is reconstructed or synthetic and labelled so.
- The AWS deployment has not been exercised: it needs the owner's credentials.

## Actions requiring the owner

1. `scripts/deploy.sh` with your AWS credentials, then `python3 scripts/smoke.py https://<cloudfront-domain>`.
2. Put the CloudFront URL and video link in `README.md` and `docs/SUBMISSION.md`.
3. Record the video from `docs/DEMO.md` and submit before 20 Dec 2026, midnight IST.
4. Review and merge PR #1 yourself.
