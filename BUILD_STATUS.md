# Build status

Updated 2026-12-20. Branch `claude/ecstatic-ptolemy-1aom5w`, PR #1 (draft). **Nothing has been deployed, and no AWS
account was used.**

## In this round

- **Identity and redesign:** an original mark and favicon, ink/paper/orange colour system, Archivo, Noto Sans
  Devanagari and JetBrains Mono. A map-first console with a status ticker, a legend in the map footer, a single
  orange "next action" rail and a collapsible drawer. Editorial landing page, independent phone field mode.
- **Machine timeline and schedule chart:** approved and planned jobs per machine; per-strategy schedules in the
  comparison, with the moments a job restores patient access.
- **Mapped roads:** `kupwara-mapped` on 256 links from Overture Maps (OpenStreetMap and TomTom) on AWS Open Data,
  validated and labelled *mapped* (`docs/DATA.md`).
- **Clearance model:** mass-limited throughput with snow density, an estimate range on every recommendation, and
  per-road snow type in scenario setup.
- **Shift report and exports:** printable A4 report; GeoJSON road state with provenance; patient access and audit
  CSV (formula-injection safe).
- **Optional sign-in:** `AuthMode=cognito` with operator and field roles enforced by the API from verified claims.
  The default stack is unchanged (`docs/AUTH.md`).
- **Hindi:** glossary with a test that enforces it (`docs/HINDI_GLOSSARY.md`).
- **Optimality gap measured:** exhaustive single-machine branch-and-bound; the lookahead reaches the proven optimum on 88 of 91 random instances and on `kupwara-1m` (`docs/OPTIMALITY.md`, checked in CI).
- **Results table** generated from the planner and checked in CI (`scripts/results_table.py --check`).

## Current test status (all run locally on the final commit)

`pytest` 200 passed · `ruff` (CI rules) clean · `cfn-lint` clean · SAM template translated offline in both auth modes ·
`build_scenarios.py --check` · `stress_report.py --check` · `results_table.py --check` · `optimality_gap.py --check` · `tsc` clean · `vitest` 61
passed · `vite build` OK · e2e: `operator-flow` 22 checks, `offline-flow` 25, `language-mobile-a11y` 22,
`signin-ui` 13: all PASS.

## Remaining limits (see the README table)

- Road geometry: third-party mapping for one scenario, schematic for the others; nothing is authority-verified.
- Clearance durations: estimates, not validated against field data.
- Sign-in: not run against a real Cognito user pool; the public demo runs without it.
- Hindi: no native-speaker domain review; no Kashmiri or Urdu.
- Planner: a heuristic with a four-candidate shift lookahead, never claimed optimal.

## Actions requiring the owner

1. `scripts/deploy.sh` with your AWS credentials (default `AuthMode=none`), then
   `python3 scripts/smoke.py https://<cloudfront-domain>`.
2. Put the CloudFront URL and video link in `README.md` and `docs/SUBMISSION.md`.
3. Record the video from `docs/DEMO.md` and submit before **Sunday 20 December 2026, midnight IST (18:30 UTC)**.
4. Review and merge PR #1 yourself.
5. Optional: to try sign-in, redeploy with `AUTH_MODE=cognito`, create accounts as in `docs/AUTH.md` and run the
   smoke test with `SNOWCARE_TOKEN`.
