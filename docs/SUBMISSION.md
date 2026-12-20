# SnowCare: submission write-up

**Tagline:** Clear the road that restores critical medical access first.

**Links:** repository (this repo) · live demo `<CloudFront URL>` · video `<YouTube URL>`

> **Deadline:** WeMakeDevs × AWS Winter Hacks 2026 submissions close **Sunday 20 December 2026, midnight IST**. Required: a public repository, a YouTube video under 3 minutes (public or unlisted) that shows AWS in use, and a write-up covering the problem, what was built and how AWS is used. AI tools used must be disclosed, and third-party code credited (see `CREDITS.md`).

## Problem

During prolonged snowfall in Kashmir's border districts, village roads stay closed for days. In January 2022, with the Chowkibal–Budnamal road in Kupwara blocked by snow for five days, villagers carried a woman in labour on a cot through about 3 feet of snow, then on horseback, to Sub-District Hospital Kralpora (Greater Kashmir, 8 January 2022). Clearance agencies have few machines, limited shift hours and fixed road priorities. A low-class village road can be the only link between a patient and time-critical care, and nothing in a road-class list shows that.

## What I built

SnowCare is a decision-support console for a district control room, in English and Hindi, with a separate phone screen for field crews. The operator sees blocked roads, villages with unmet medical needs, and machines on a map. SnowCare recommends the next road segment to clear, along with the machine, its route over passable roads, travel, setup and clearing estimates, the patients whose route to their **clinician-assigned** facility it restores, and the effect on each deadline. Every recommendation comes with a plain-language explanation built only from computed numbers.

The operator approves, rejects or overrides each recommendation with a reason, then marks the work complete. SnowCare updates the network, moves the machine and re-ranks everything. Field workers can file road-condition reports from a phone even with no signal: the app is an installable PWA, reports queue on the device and sync idempotently when connectivity returns. Conflicting or contradicting reports block approval until an operator decides, with a reason. Each recommendation shows reason codes, why the alternatives lost, the patient route it opens (with its bottleneck), how confident its inputs are, and whether its rank survives changes to the assumptions.

A comparison replays a conventional road-class baseline, the SnowCare planner and its plain-greedy version under identical resources and reports the result honestly, including mixed and identical results. Every audit event records before and after values, the reason, the time and the operation version; identity is recorded only from a verified sign-in token, and the demo stack has none, so events say so.

## How it works

- A NetworkX road graph. Machines must reach a segment over passable roads and finish within their shift.
- A transparent clearance model: V = L×W×D, T = V/C, plus travel and setup, all with units and all configurable.
- A deterministic planner. It scores each candidate by urgency-weighted, deadline-aware access restored per operating hour, then replays the rest of the shift for the top four and recommends the one that does most over the shift (a heuristic lookahead, not an optimum). It credits a patient only when a complete route to their assigned facility opens, never counts a patient twice, and uses cheapest-restoration-route lookahead for villages that need several clearances.
- Counterexample-driven planner rules: it credits roads that only open the machine's way to a patient route, never plans through a road the operator rejected, and does not send two machines after the same patient.
- A shift what-if: for the recommendation and its top alternatives, replay the rest of the shift and show per patient who gains or loses access or becomes late. If a different first move does better over the shift, SnowCare says so.
- Partially passable roads: usable at a configurable share of normal speed by patients and machines.
- Network checks: disconnected parts, isolated places, possible duplicate segments and patients with no possible route are reported before anyone trusts a plan.
- Uncertainty: per-input provenance and confidence, and a deterministic sensitivity analysis over 11 fixed configurations.
- Stress scenarios: machine breakdown, conflicting reports, stale information, no feasible medical benefit and operator rejection (`docs/STRESS.md`).
- English and Hindi throughout. Explanations are composed in the browser from structured planner output; a test checks the English text equals the planner's own wording.
- Testing: 151 backend tests (domain, counterexamples, lookahead, restricted roads, audit identity, what-if, network scale, API, observations, sensitivity, stress, DynamoDB/S3/Step Functions via moto, data ingest), 51 frontend unit tests (including English/Hindi parity), three browser tests run in CI (offline-to-online field reporting; all operator workflows; landing, Hindi journey, 390 px phone layout and an axe-core WCAG scan, which does not prove accessibility) and a deploy smoke test.

## AWS

CloudFront + S3 serve the web app and proxy `/api`. API Gateway HTTP API + Lambda run the FastAPI app. An **AWS Step Functions Express** workflow runs the three strategies as parallel Lambda tasks on the same input and then compares them. **DynamoDB** stores session state, field observations (append-only, idempotent conditional writes) and an immutable audit trail, written in conditional transactions so duplicate approvals are impossible. **S3** holds scenario assets. Everything is one SAM template with least-privilege roles, deployed with one script.

## Honesty and limits

- Road geometry is reconstructed or synthetic, never verified: PMGSY GeoSadak, OSM, the NIC road MapServer, the J&K State GIS portal and Survey of India were all unreachable from the build environment. Each segment shows its provenance per attribute. The schematic Budnamal road is about 4.3 km against a reported 21 km; a separate scenario uses the reported length, and there the Budnamal patient cannot be reached in time by either strategy. An ingest tool is included for verified extracts.
- Medical data is synthetic.
- Clearance times are estimates.
- The planner is a heuristic, not optimal: the lookahead compares four first moves, not all plans. In the two-machine scenario it restores 6 requirements against plain greedy's 5 and the baseline's 3; in the one-machine scenario the result against the baseline is mixed.
- No authentication in the demo deployment: no identity provider is configured, so no login was faked.
- The Hindi text has not been reviewed by a professional translator.
- Each limitation and what was done about it is listed in the README.
- Road class is a proxy for conventional priority, not any agency's real process.

SnowCare does not replace JKSDMA or district control rooms, triage patients, dispatch ambulances or act autonomously.

## AI tools used

Built with **Claude Code** (Anthropic) as an AI coding assistant from my written specification. The product itself uses no AI model; all recommendations are deterministic.
