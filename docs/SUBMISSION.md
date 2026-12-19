# SnowCare: submission write-up

**Tagline:** Clear the road that restores critical medical access first.

**Links:** repository (this repo) · live demo `<CloudFront URL>` · video `<YouTube URL>`

## Problem

During prolonged snowfall in Kashmir's border districts, village roads stay closed for days. In January 2022, villagers in Budnamal, Kupwara reportedly carried a pregnant woman on a makeshift cot to reach hospital. Clearance agencies have few machines, limited shift hours and fixed road priorities. A low-class village road can be the only link between a patient and time-critical care, and nothing in a road-class list shows that.

## What I built

SnowCare is a decision-support dashboard for a district control room. The operator sees blocked roads, villages with unmet medical needs, and machines on a map. SnowCare recommends the next road segment to clear, along with the machine, its route over passable roads, travel, setup and clearing estimates, the patients whose route to their **clinician-assigned** facility it restores, and the effect on each deadline. Every recommendation comes with a plain-language explanation built only from computed numbers.

The operator approves, rejects or overrides each recommendation with a reason, then marks the work complete. SnowCare updates the network, moves the machine and re-ranks everything. A comparison replays a conventional road-class baseline and the SnowCare planner under identical resources and reports the result honestly, including mixed and identical results.

## How it works

- A NetworkX road graph. Machines must reach a segment over passable roads and finish within their shift.
- A transparent clearance model: V = L×W×D, T = V/C, plus travel and setup, all with units and all configurable.
- A deterministic greedy planner. It scores each candidate by urgency-weighted, deadline-aware access restored per operating hour. It credits a patient only when a complete route to their assigned facility opens, never counts a patient twice, and uses cheapest-restoration-route lookahead for villages that need several clearances.
- Testing: 79 backend tests (domain, API, DynamoDB/S3/Step Functions via moto, data ingest), frontend tests, and a standard-library smoke test.

## AWS

CloudFront + S3 serve the web app and proxy `/api`. API Gateway HTTP API + Lambda run the FastAPI app. An **AWS Step Functions Express** workflow runs both strategies as parallel Lambda tasks on the same input and then compares them. **DynamoDB** stores session state and an immutable audit trail, written in conditional transactions so duplicate approvals are impossible. **S3** holds scenario assets. Everything is one SAM template with least-privilege roles, deployed with one script.

## Honesty and limits

- Road geometry is schematic: the PMGSY GeoSadak and OSM sources were unreachable from the build environment. An ingest tool is included for verified extracts.
- Medical data is synthetic.
- Clearance times are estimates.
- The planner is greedy, not optimal.
- Road class is a proxy for conventional priority, not any agency's real process.

SnowCare does not replace JKSDMA or district control rooms, triage patients, dispatch ambulances or act autonomously.

## AI tools used

Built with **Claude Code** (Anthropic) as an AI coding assistant from my written specification. The product itself uses no AI model; all recommendations are deterministic.
