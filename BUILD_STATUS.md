# Build status

Updated 2026-12-20. Branch `claude/ecstatic-ptolemy-1aom5w`, PR #1 (draft). **Nothing has been deployed, and no AWS
account was used.**

## Takeover pass, 20 Dec ~13:45–14:30 UTC (pushed, tested)

Recovered the branch at `7e1d311` (local was behind; fast-forwarded, nothing lost). Completed the regression the
previous agent had started: all six e2e suites PASS on `7e1d311`, pytest 321, vitest 107. Then inspected the rendered
product (1366×768, 1100×800, phone 360 px, English and Hindi, offline and online receipts, hazards + disputed report
in the console) and fixed:

- **Explanation and opening sentence disagreed again.** The opener now leads with an equally urgent patient reached
  in time (P-01), while the explanation still sorted by deadline (P-04). Both now use urgency, then on-time first,
  then deadline (planner wording and the client's English/Hindi composition together; fixtures regenerated).
- **Medical-access impact rows:** verdict first ("before deadline · arrives … · deadline …"), route steps and patient
  travel on a smaller line, instead of one run-on line ending in the verdict.
- **"Needs you":** each patient's own urgency ("P-04 (critical)") instead of "(critical/high)"; "+1 more road" no
  longer reads "+1 more roads" (unit test).

## Final sprint: field status, sync edge cases, decisions first (pushed, tested)

Inspected in a real browser first (phone 393 and 320 px, desktop 1440 px, English and Hindi). Each item below was
reproduced, fixed and covered by an e2e check.

- **One large report status on the phone.** After Save, the form gives way to a receipt that follows the report:
  saved on this phone → sent → control room has it. Otherwise it shows not sent (link not valid) or refused, with
  what to do. It ends with "Report another road" or "Same road again". Before, the form stayed filled and asked
  for step 2, which read as if nothing had been saved. Sent and received are one event: the phone counts a report
  as sent only when the server confirms it.
- **Double tap on Save filed two reports** (reproduced: "2 pending"; each save gets a new id, so the server's
  idempotency could not catch it). Save now stays locked until the cleared form is shown.
- **A report saved during an upload stayed "Waiting to send"** until something else triggered a send (reproduced on
  a slow link: still pending after 9 s online). It is now sent as soon as that upload ends.
- **No answer from the server:** the report says the last try got no answer and that it is retried at least once
  a minute while the page is open, instead of "in a moment".
- **Road panel leads with the decision.** "Decide on field reports for KUP-013" used to open seven rows of road
  attributes, with the reports and "Set condition" below the map's fold. The order is now status, reports and
  actions, then machine reach. Attributes and sources are folded into "Road details and data sources" when
  reports exist. Its "Report condition" and "Set condition" buttons stay in view at the card's bottom edge on a
  short map (1100×800 laptop), and opening "Set condition" brings its form into view.
- **Map space on laptops:** on screens up to 900 px tall the patient-table drawer opens at 30% rather than 40%. The
  map grows from 218/248/286 px to 284/315/366 px at 1100×800, 1366×768 and 1440×900, with Approve still in view.
- **Recommendation sentence:** among equally urgent patients it now leads with one reached before the deadline. It
  adds "Of these, N only after their deadline", so a late patient is not hidden. Planner unchanged.
- **304s were defeated by report ages:** `age_min` was rounded to 0.1 min, so any view containing a field report
  changed every 6 s. A phone asking again re-downloaded the whole road picture (88 KB) instead of a 192-byte 304.
  This surfaced as a CI failure of low-bandwidth check 19. Ages are now whole minutes, covered by a new backend test
  with a controlled clock.
- **Medical-access impact** under the recommendation lists the 3 most urgent patients; the rest are behind "Show all".
- **Situation board:** the age beside the field-report count was the operation's last change ("0 · just now").
  It is now the newest report's.
- **Less text:**
  - "Roads to check" gives each reason once, as a heading.
  - No "0 pending 0 sent" before the first report.
  - "Send now" appears only when it can send.
  - Shorter footers.
  - Error messages say what to do next (reload, retry, correct values), in both languages.

## Previous round: usability for operators and field crews (pushed, tested)

Audited in a real browser (desktop 1440 and 1100 px, phone 360 px, English and Hindi) before changing anything.
Found: ten equal figures across the top of the console, the recommendation repeating its facts three times with the
estimate arithmetic above the approve button, the map squeezed to ~140 px on a 1100×800 laptop, and ~500 px of page
chrome above step 1 of the phone form with two drop-downs.

- **Situation board** (`SituationBoard.tsx`, logic in `lib/attention.ts`, 7 vitest): patients cut off from care
  first; then "Needs you", most urgent first: approval blocked by disputed reports, patients with no road at all,
  critical/high patients whose clearing cannot finish before their deadline with one machine (the server's cut-off
  analysis), patients reachable only over unchecked roads with the roads to send a crew to, disputed reports,
  hazards, the next decision, jobs under way, stale and unsent reports. Each line opens its road or panel. Other
  figures kept, smaller.
- **Recommendation:** Machine / Time (with range) / Helps rows above the approve button; "Why this road" and "How the
  time was estimated" are disclosures. "Compare choices" summarises each alternative as patients worse/better off.
- **Patient table:** short access cells (count, clearing time, a tag when it cannot finish in time); the method is
  in the footnote; the printed report keeps the full text.
- **Field phone:** numbered steps; snow depth and "can a machine pass" as large tap tiles; a hint saying what is
  missing before save; one-line readiness note; a crew's assigned roads come before the form.
- **Map legend** folds on screens under 860 px tall.
- **Map off (data saving) in the console:** no map code or tiles downloaded; everything else works and road details
  open in the page; remembered per device; default when the browser sends Save-Data (`low-bandwidth.cjs`, 3 new
  checks).
- **Smaller transfers on slow links:**
  - Gzip uses Starlette's middleware (no new dependency), on bodies of 1 KB or more.
  - The operation and field views carry an ETag. Unchanged polls get a 304 with no body, and the field link is
    checked first.
  - The console's 20 s change check uses `GET /api/sessions/{id}/version` instead of the whole operation. The
    out-of-date notice now names what changed, e.g. "Rejected KM-017 (M-01)".
  - Mapped field view: 504 KB of data → 87 KB on the wire → 192 bytes when unchanged (`low-bandwidth.cjs` checks 17–18).
  - Tests through the Mangum Lambda adapter cover the base64 gzip body API Gateway needs, and the 304.
  - Not verified here: CloudFront forwarding `Accept-Encoding` and `If-None-Match` under the managed CachingDisabled
    policy. The smoke test reports compression after deploy.
- **Heavy analysis on Lambda:**
  - The sensitivity check takes 7.5 s locally on the mapped network: 11 configurations, each re-ranked with the
    shift lookahead.
  - The browser now waits up to 29 s for sensitivity and what-if, not the 20 s read limit.
  - The API function has one full vCPU (1769 MB).
  - Lambda timing itself is unmeasured (no deployment).
- **Cut-off reasons proved on real data:** `tests/test_cutoff_invariants.py` (61 cases) re-derives every reason from
  the network on all bundled scenarios: each cut-off patient explained exactly once, named roads have the stated
  status, they are the only closed roads on the stated route, and opening them reconnects the patient.
- Machines panel names the road being cleared and its estimated finish instead of an action id.
- **Text summary (SMS / messaging group)** from the situation board: cut-off patients with reasons, reconnected
  patients (route open), what waits on the control room; short and full versions; IDs and place names only;
  labelled simulated (`lib/summary.ts`, 9 vitest; `operator-flow.cjs` checks it against the API). The short version
  keeps to the GSM SMS alphabet, so English goes 160 characters per part (704 characters = 5 SMS on `kupwara-2m`;
  Hindi is Unicode, 11 SMS), and the dialog shows the count.
- **Benchmarking:** winning-project pages (devpost.com, builder.aws.com) are not reachable from this environment's
  network, so products could not be inspected directly; only search summaries were read. The principles taken from
  them (one-screen status and alerts summary; clarity over volume; design for rural phones on unreliable signal)
  are what the changes above apply.
- **Dialogs keep keyboard focus**: Tab stays inside the share, scenario and summary dialogs, and focus returns to
  the opener on close (`lib/useDialogFocus.ts`; `operator-flow.cjs` checks it on the summary dialog).
- **Landing screenshot as WebP**, in full width and a 720 px phone copy, encoded by Chromium in `e2e/screenshots.cjs`
  (no image library): 237 KB JPEG → 136 KB, or 47 KB on a 2× phone. The JPEG remains the fallback.
- Not done (judged lower value than the risk this close to the deadline): loading Hindi messages on demand (the
  shared bundle is 173 kB, 63 kB gzipped).

## Earlier round: field-worker and low-connectivity work

Working on: field-worker and operator usability for low-connectivity use. Each item below is pushed and tested.

- Field reports state exactly what happened: saved on phone, waiting, sending, link not valid, received, received
  and awaiting a control-room decision, decided, or not accepted with the reason (`frontend/src/lib/reportState.ts`).
- Road picker: unnamed roads labelled by nearest place, grouped by place on large networks; "Roads near me" uses
  the phone's GPS (works offline; nothing sent) (`frontend/src/lib/roads.ts`).
- Field links can carry up to 20 assigned roads, shown first on the phone. "Roads to check" is capped with
  "show all" (`frontend/src/lib/roadsToCheck.ts`).

- Offline and poor-connection audit, tested in a real browser. Found and fixed: (1) a field link reloaded with no
  signal showed a **blank page**: the service worker stored files without an Origin header and the server answered
  `Vary: Origin`, so lookups missed (the console test only passed because of an extra online reload); (2) the
  precache was all-or-nothing and 1.1 MB compressed, so a crew leaving coverage soon after opening a link had
  nothing; (3) the field page downloaded the 800 KB map library although the map is hidden; (4) API requests had
  no time limit, so a weak signal left the page on "Loading" and the report queue stuck on "sending"; (5) a page
  showing its saved copy while the phone still reports "online" never retried. Now: core-first precache with a
  "Ready to work without signal" indicator, lazy map with a fallback, 20/30 s request limits, the phone's saved copy
  shown after 1.5 s on a slow connection, background retry and a Retry button, crew-specific offline wording.
  New `frontend/e2e/low-bandwidth.cjs` (14 checks, in CI); `field-link.cjs` now reloads offline.

- Operator console says why each patient is cut off and what would reconnect them (`backend/src/snowcare/domain/cutoff.py`,
  `CutOffText` in `Panels.tsx`): blocked roads with clearing work, being cleared with expected time, only over
  unchecked roads (field check needed), no road at all, unknown roads worth checking first, and a warning when the
  clearing alone exceeds the time to the deadline for one machine. On the mapped scenario this shows P-04
  (Critical, T+5h) needs ~10 h of clearing: no clearance order reaches it on time with one machine.

- Recommendation opens with what it achieves ("First of 4 roads that reconnect Manzgam (P-02, high) to Sub-District
  Hospital Kralpora. Estimated arrival T+4h 13m, before the T+9h deadline."); the lookahead note is in plain words
  with its numbers secondary; reason markers are ✓ / – instead of checkbox-like squares.

- Terrain decision: grade stays out of the time model, with the evidence in `docs/DATA.md` (11 % of links show
  >10 % grade from a 30 m surface model, i.e. hillside not road bed; no source relating grade to clearing rate;
  sensitivity already covers −25 % capacity and speed). The recommendation now flags a steep section (≥10 %) on
  the recommended road and points to the sensitivity check.

- Screenshots regenerated (new `docs/images/patient-access.png`); README, SUBMISSION and landing capabilities
  describe the new field and console features; the README limitations table has rows for poor connectivity and
  terrain.

- Field reports can mark hazards with one tap each (drift, ice, avalanche risk, rock or tree fall, vehicle stuck,
  water on road), no typing. Stored with the report (deduplicated and sorted, so a retry in another order is still
  a duplicate; reports without hazards keep their old idempotency hash) and shown to the operator on the road card.
- A field report saved by mistake (wrong road) can be deleted, only while the phone has never tried to send it
  (once a send was attempted the server may hold it), after an explicit confirmation. Tested in `offline.test.ts`
  and `offline-flow.cjs` (deleted offline, never reaches the server).
- Report and console mark English scenario text `lang="en"` on Hindi pages; a flaky wait in
  `language-mobile-a11y.cjs` fixed (it read the panel before the recommendation arrived; assertion unchanged).
- Privacy fix: a field link's view no longer carries the free-text notes of field reports (another crew could have
  typed a patient's name or condition into one); the control room still sees them
  (`test_report_notes_are_not_shown_to_a_link`).
- Road inspect card answers "Can M-01 take this road next?" with the planner's own answer: recommended, option n
  in "Compare choices", reachable but lower priority, or why not (e.g. "Unreachable: M-01 must first clear KUP-004,
  KUP-011 to get there", past the shift, rejected, unavailable). Shown only when the recommendation matches the
  operation version on screen (`operator-flow.cjs` compares it with the API).
- The phone's report list keeps every waiting or refused report visible, however old; before, only the latest 10
  were listed, so a refusal (and its reason) could scroll out of reach behind newer sent reports.
- Hazards reported on the recommended road or the machine's approach route are shown on the recommendation, above
  the approve button, with the report's age ("check with the crew before approving"); evidence, not a block.
- The explanation lists first-step patients most urgent first, so it leads with the patient the opening sentence
  names (planner wording and the client's English/Hindi composition changed together; fixtures regenerated).

Reviewed this round (no change needed or fixed above): field mode without a link (Hindi), shift report (Hindi),
destructive actions (all confirmed), planner counterexamples (covered; late access valued at 0.25), DynamoDB
round-trip of hazards, landing copy. PR #1 description updated to this state.

Next: small review items only; a final full regression (all six e2e flows, pytest, vitest, doc checks) before the
deadline. No large features: the stack must stay deployable at every pushed commit.

## Latest round (continuation)

- **Share with field crew:** per-operation links (crew label, 4–72 h, QR code drawn locally). The key is stored only
  as a SHA-256 hash and travels in the URL fragment and a header, never a query string. The phone gets a road-only
  view with no medical data. Links can be withdrawn; reports carry the link id; refusals are shown, not mistaken for
  "offline". Works with `AuthMode=cognito` through a public route that accepts only the link key (`docs/AUTH.md`).
- **Step Functions payload:** the Parallel state now outputs only the three results (largest state 138 KB, not
  250 KB). Decompression is bounded. An operation too large for the workflow runs in-process, and the console
  says so.
- **Planner consistency:** the recommendation, "Compare choices" and the strategy comparison agree on the first move
  in all five scenarios. The what-if wording now states that its replay is plain greedy (regression test).
- **Terrain:** Copernicus DEM GLO-30 (AWS Open Data) profiles, climb and steepest grade per mapped road, shown in
  the inspect card and not used in time estimates. The licence was checked against the copy shipped with the tile.
- **Map labels:** screen-space decluttering by priority (facilities, then unmet needs, villages, depots).
- **Licences re-verified per record:** Overture road segments (909 OSM, 371 TomTom, all ODbL) and both facility
  records (CDLA-Permissive-2.0).
- **Fixed:** mapped road lengths were labelled "synthetic". A second field link opened in an already open tab was
  ignored. A refused link showed "Offline".

## Earlier in this round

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

## Current test status (all run locally on `4ae14bf`, 2026-12-20 ~14:20 UTC)

`pytest` 321 passed · `ruff` (CI rules) clean · `cfn-lint` clean ·
`build_scenarios.py --check` · `stress_report.py --check` · `results_table.py --check` · `optimality_gap.py --check` ·
`tsc` clean · `vitest` 108 passed · `vite build` OK · e2e: `operator-flow` 43 checks, `offline-flow` 36,
`field-link` 39, `low-bandwidth` 20, `language-mobile-a11y` 26, `signin-ui` 13: all PASS.

## Remaining limits (see the README table)

- Road geometry: third-party mapping for one scenario, schematic for the others; nothing is authority-verified.
- Clearance durations: estimates, not validated against field data.
- Sign-in: not run against a real Cognito user pool; the public demo runs without it. Without sign-in, a field
  link limits what the phone shows but is not a security boundary: the open API is reachable anyway.
- Terrain: a 30 m surface model; shown as context, not used by the planner.
- Hindi: no native-speaker domain review; no Kashmiri or Urdu.
- Field use: not tried on real low-end phones or on the networks around Kupwara; basemap tiles are not cached offline.
- Planner: a heuristic with a four-candidate shift lookahead, never claimed optimal.

## Actions requiring the owner

1. `scripts/deploy.sh` with your AWS credentials (default `AuthMode=none`), then
   `python3 scripts/smoke.py https://<cloudfront-domain>`.
2. Put the CloudFront URL and video link in `README.md` and `docs/SUBMISSION.md`.
3. Record the video from `docs/DEMO.md` and submit before **Sunday 20 December 2026, midnight IST (18:30 UTC)**.
4. Review and merge PR #1 yourself.
5. Optional: to try sign-in, redeploy with `AUTH_MODE=cognito`, create accounts as in `docs/AUTH.md` and run the
   smoke test with `SNOWCARE_TOKEN`.
