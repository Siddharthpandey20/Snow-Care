# SnowCare: submission write-up

**Tagline:** Clear the road that restores critical medical access first.

**Links:** repository (this repo) · live demo `<CloudFront URL>` · video `<YouTube URL>`

> **Deadline:** WeMakeDevs × AWS Winter Hacks 2026 submissions close **Sunday 20 December 2026, midnight IST**. Required: a public repository, a YouTube video under 3 minutes (public or unlisted) that shows AWS in use, and a write-up covering the problem, what was built and how AWS is used. AI tools used must be disclosed, and third-party code credited (see `CREDITS.md`).

## Problem

During prolonged snowfall in Kashmir's border districts, village roads stay closed for days. In January 2022, with the Chowkibal–Budnamal road in Kupwara blocked by snow for five days, villagers carried a woman in labour on a cot through about 3 feet of snow, then on horseback, to Sub-District Hospital Kralpora (Greater Kashmir, 8 January 2022). Clearance agencies have few machines, limited shift hours and fixed road priorities. A low-class village road can be the only link between a patient and time-critical care, and nothing in a road-class list shows that.

## What I built

SnowCare is a decision-support console for a district control room, in English and Hindi, with a separate phone screen for field crews. The operator sees blocked roads, villages with unmet medical needs, and machines on a map. SnowCare recommends the next road segment to clear, along with the machine, its route over passable roads, travel, setup and clearing estimates, the patients whose route to their **clinician-assigned** facility it restores, and the effect on each deadline. Every recommendation opens with what it achieves ("First of 4 roads that reconnect Manzgam (P-02, high) to Sub-District Hospital Kralpora; estimated arrival T+4h 13m, before the T+9h deadline") and a plain-language explanation built only from computed numbers. For every patient still cut off, the console says why: which blocked roads, how much clearing, whether that alone exceeds the time to the deadline, or that only a field check of unknown roads can help. Clicking a blocked road says whether the next machine can take it and, if not, which roads it must clear first.

The operator approves, rejects or overrides each recommendation with a reason, then marks the work complete. SnowCare updates the network, moves the machine and re-ranks everything. Field workers can file road-condition reports from a phone even with no signal: the app is an installable PWA, reports queue on the device and sync idempotently when connectivity returns. An operator can share one operation with a field crew as a QR code: the link is labelled, expires within 4–72 hours, can be withdrawn, is stored only as a hash, and opens a road-only view with no medical information; reports filed through it are attributed to it, and it can list the roads the crew should check. Each report on the phone says whether it is saved on the phone, received, awaiting a control-room decision or not accepted, and the phone says when it is ready to work without signal. Crews mark hazards (drift, ice, avalanche risk, a stuck vehicle) with one tap; a hazard on a recommended road or the machine's way there appears above the approve button. A report saved by mistake can be deleted while it has never been sent; report notes never travel through a field link. Conflicting or contradicting reports block approval until an operator decides, with a reason. Each recommendation shows reason codes, why the alternatives lost, the patient route it opens (with its bottleneck), how confident its inputs are, and whether its rank survives changes to the assumptions.

A comparison replays a conventional road-class baseline, the SnowCare planner and its plain-greedy version under identical resources and reports the result honestly, including mixed and identical results. Every audit event records before and after values, the reason, the time and the operation version. Identity is recorded only from a verified sign-in token. The public demo runs without sign-in, so its events say so; an optional deployment mode adds Cognito accounts with operator and field roles.

It also runs on a **mapped road network**: 256 road links around Chowkibal, Kralpora and Kupwara, built from OpenStreetMap and TomTom lines published by Overture Maps on AWS Open Data. These are validated for connectivity and duplicates, with villages and hospitals refused if they are more than 500 m from the network, and they are labelled *mapped*, never *verified*. Each mapped road also shows its elevation profile and steepest grade from the Copernicus DEM on AWS Open Data, as terrain context that the time estimate does not use. A machine timeline shows approved and planned work per machine. A printable shift report exports road state as GeoJSON and patient access and the audit history as CSV.

## How it works

- A NetworkX road graph. Machines must reach a segment over passable roads and finish within their shift.
- A transparent clearance model: V = L×W×D, with throughput limited by mass (capacity stated at 300 kg/m³ and scaled by snow density), plus travel and setup. Every estimate shows a range from settled to wind-packed snow, and operators can set the snow type per road. The figures are estimates from published densities and vendor ratings, not validated predictions.
- A deterministic planner. It scores each candidate by urgency-weighted, deadline-aware access restored per operating hour, then replays the rest of the shift for the top four and recommends the one that does most over the shift (a heuristic lookahead, not an optimum). It credits a patient only when a complete route to their assigned facility opens, never counts a patient twice, and uses cheapest-restoration-route lookahead for villages that need several clearances.
- A measured optimality gap: for one machine, an exhaustive branch-and-bound finds the true optimum on small instances. On 91 random instances the lookahead reaches it in 88 (worst 85%), plain greedy in 81 and the road-class baseline in 29; on `kupwara-1m` SnowCare's plan is the proven single-machine optimum for its objective. Several machines remain heuristic only (`docs/OPTIMALITY.md`).
- Counterexample-driven planner rules: it credits roads that only open the machine's way to a patient route, never plans through a road the operator rejected, and does not send two machines after the same patient.
- A shift what-if: for the recommendation and its top alternatives, replay the rest of the shift and show per patient who gains or loses access or becomes late. If a different first move does better over the shift, SnowCare says so.
- Partially passable roads: usable at a configurable share of normal speed by patients and machines.
- Network checks: disconnected parts, isolated places, possible duplicate segments and patients with no possible route are reported before anyone trusts a plan.
- Uncertainty: per-input provenance and confidence, and a deterministic sensitivity analysis over 11 fixed configurations.
- Stress scenarios: machine breakdown, conflicting reports, stale information, no feasible medical benefit and operator rejection (`docs/STRESS.md`).
- English and Hindi throughout. Explanations are composed in the browser from structured planner output; a test checks the English text equals the planner's own wording.
- Testing: 254 backend tests (domain, exhaustive-search checks, counterexamples, lookahead, restricted roads, snow density, audit identity, role enforcement, field links, what-if, network scale and terrain, API, observations, sensitivity, stress, DynamoDB/S3/Step Functions via moto including payload limits, data ingest) and 90 frontend unit tests (English/Hindi parity and a Hindi glossary, exports, sign-in, field links, report states, road labels, request time limits, map-label placement). Six browser tests run in CI: offline-to-online field reporting; a poor connection (download budget, map unavailable, slow and unanswered server); all operator workflows including the report and exports; sharing with a field crew by link and QR code; landing, Hindi journey, 390 px phone layout and an axe-core WCAG scan, which does not prove accessibility; and the optional sign-in screens. There is also a deploy smoke test.

## AWS

CloudFront + S3 serve the web app and proxy `/api`. API Gateway HTTP API + Lambda run the FastAPI app. An **AWS Step Functions Express** workflow runs the three strategies as parallel Lambda tasks on the same input and then compares them. **DynamoDB** stores session state, field observations (append-only, idempotent conditional writes) and an immutable audit trail, written in conditional transactions so duplicate approvals are impossible. **S3** holds scenario assets. The mapped road network comes from the **Overture Maps release on the AWS Open Data registry**, read once into a committed snapshot, and road terrain from the **Copernicus DEM GLO-30 on the AWS Open Data registry**. **Amazon Cognito** is optional (`AuthMode=cognito`): a user pool with operator and field groups and an API Gateway JWT authorizer, which the public demo leaves off. Everything is one SAM template with least-privilege roles, deployed with one script.

## Honesty and limits

- No road geometry is verified. `kupwara-mapped` uses third-party mapping (OpenStreetMap and TomTom via Overture Maps), not a road-authority dataset; PMGSY GeoSadak, the NIC road MapServer, the J&K State GIS portal and Survey of India were unreachable. The Budnamal scenarios stay schematic because Budnamal could not be located reliably. The schematic Budnamal road is about 4.3 km against a reported 21 km; a separate scenario uses the reported length, and there the Budnamal patient cannot be reached in time by any strategy. Each segment shows its provenance per attribute.
- Medical data is synthetic.
- Clearance times are estimates with a density range, not validated against field data.
- The planner is a heuristic, not optimal: the lookahead compares four first moves, not all plans. In the two-machine scenario it restores 6 requirements against plain greedy's 5 and the baseline's 3; on the mapped network 6 against 5 and 0; in the one-machine and reported-length scenarios the result against the baseline is mixed, and in the control scenario all three are identical.
- The public demo has no sign-in. The optional Cognito mode is implemented and tested with synthetic verified claims and a browser test, but it has not been run against a real user pool ([`AUTH.md`](AUTH.md)).
- The Hindi text follows a tested glossary and its rendering was checked in a browser, but it has not been reviewed by a native-speaker domain expert.
- Each limitation and what was done about it is listed in the README.
- Road class is a proxy for conventional priority, not any agency's real process.

SnowCare does not replace JKSDMA or district control rooms, triage patients, dispatch ambulances or act autonomously.

## AI tools used

Built with **Claude Code** (Anthropic) as an AI coding assistant from my written specification. The product itself uses no AI model; all recommendations are deterministic.
