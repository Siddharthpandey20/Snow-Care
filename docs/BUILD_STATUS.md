# Build status (20 December 2026)

## Completed

- **Audit and fixes.** The new explanation-fidelity test found a planner bug: after a lookahead reorder, the chosen road's explanation still said "Alternative #2", and the alternatives' "not selected" text referred to the old first choice. Fixed in `apply_lookahead`, and covered by the test.
- **Frontend redesign.** Restrained navy/slate design with a muted teal accent and IBM Plex typefaces (Latin and Devanagari). Tables and sections replace stacked cards. One map symbology is used everywhere.
- **Landing page** (`#/`): problem, documented Budnamal case kept separate from the reconstructed scenario, six steps, capabilities, an "is / is not" transparency section, call to action.
- **Field mode** (`#/field`): a phone screen with large touch targets, offline queue, and a "roads to check" list.
- **English and Hindi**: every screen, form, status, error, confirmation, empty state and explanation, with a language selector (English by default; the choice is remembered on the device and sets `<html lang>`).
- **Limitation reduction**: shift lookahead planner (default), partially passable roads, audit before/after values with identity from verified tokens only, plan freshness, multi-operator stale banner, unknown-road robustness check. Every original limitation has a recorded disposition in the README.
- **Automated accessibility scan** (axe-core, WCAG 2 A/AA) in CI on every screen in both languages. It found one real issue, a map attribution link distinguished only by colour, which is now fixed.

## Important design changes

- Explanations are composed in the browser from structured planner output, so they can be shown in Hindi. A fixture test checks that the English composition equals the planner's own text on 14 recorded states.
- Hash routing (`#/`, `#/console`, `#/field`). Old `?scenario=` links still open the console.
- The comparison now shows three strategies: road-class baseline, plain greedy (reference) and SnowCare. They run as three parallel Step Functions branches.

## Test results (last run)

| Suite | Result |
|---|---|
| Backend pytest | 151 passed |
| Ruff, scenario check, stress-report check, cfn-lint | clean |
| Frontend typecheck, Vitest | clean, 51 passed (EN/HI parity, explanation fidelity, offline queue, formatting) |
| Production build | passes; legacy `.woff` fonts are excluded from the offline precache |
| `e2e/operator-flow.cjs` | 17/17 |
| `e2e/offline-flow.cjs` | 25/25 |
| `e2e/language-mobile-a11y.cjs` (landing, Hindi journey, 390 px phone, axe-core) | 21/21 |

The three browser suites run against the real API locally. They are also wired into CI as a new `e2e` job.

## Remaining limitations

- Road geometry is still schematic. OSM Overpass and PMGSY GeoSadak failed again on a third retry.
- No authentication or roles, because no identity provider is configured. No login was faked.
- The planner is a heuristic. It is not globally optimal.
- Clearance times are not validated against field data.
- The Hindi text has not been reviewed by a professional translator.
- Road and place names are shown as entered (English).
- An automated scan does not prove accessibility. No screen-reader user test was done.

## What the owner must do

1. Review the draft PR, check the CI `e2e` job, then merge it yourself.
2. Deploy: `scripts/deploy.sh`, then `python3 scripts/smoke.py https://<cloudfront-domain>`.
3. Put the CloudFront URL and the video link in `README.md` and `docs/SUBMISSION.md`.
4. Record the video with `docs/DEMO.md`. Open the app online on the phone first so it works offline.
5. Submit before **18:30 UTC (midnight IST), 20 December 2026**.
