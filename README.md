# SnowCare

**Clear the road that restores critical medical access first.**

SnowCare is human-approved decision support for district winter-emergency control rooms. When prolonged snowfall cuts off villages, it recommends **which blocked road segment a snow-clearance machine should clear next**, so that people with time-critical medical needs regain a passable route to the facility a clinician assigned them. It explains every recommendation and compares it with a conventional road-class priority order under identical conditions.

> Built for **WeMakeDevs × AWS Winter Hacks 2026**. All roads in the bundled scenarios are **schematic** and all medical requirements are **synthetic**. SnowCare does not replace JKSDMA or district control rooms. It does not triage patients, dispatch ambulances, track people or control machines.

| | |
|---|---|
| Live demo | *add the CloudFront URL after `scripts/deploy.sh`* |
| Demo video | *add the YouTube link* |
| Write-up | [`docs/SUBMISSION.md`](docs/SUBMISSION.md) |
| Architecture | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Data provenance | [`docs/DATA.md`](docs/DATA.md) |
| Deploy guide | [`docs/DEPLOY.md`](docs/DEPLOY.md) |

![SnowCare dashboard: blocked roads, the recommended next clearance and the medical requirements it affects](docs/images/dashboard-initial.png)

## The problem

On 8 January 2022, Greater Kashmir reported that with the Chowkibal–Budnamal road in Kupwara blocked by snow for a fifth day, villagers carried a woman in labour on a cot through about 3 feet of snow to Baby Top, from where she was taken on horseback to Sub-District Hospital Kralpora. The bundled scenario borrows these place names, but its geometry is schematic and it does not replay the event. Road-clearance agencies have finite machines, finite shift hours and established road priorities. A low-class village road can still be the only link between a person and time-sensitive treatment.

A control room needs answers to six questions:

1. Which blocked segment should be cleared next?
2. Can the machine physically get there?
3. How long will travel and clearing take?
4. Which medical journeys does it restore, and to the correct facility?
5. Which clinician-set deadlines does it affect?
6. How does that compare with a conventional road-class order?

## What SnowCare does

- **Shows the situation on a map.** Blocked, being-cleared, cleared and open roads, plus villages with unmet needs, facilities, depots and machines. Status is shown by both colour and dash pattern.
- **Recommends the next clearance.** For each recommendation it gives the machine, its route over currently passable roads, the travel, setup and clearing estimates, and the patients who benefit, with estimated arrival against each deadline. It also gives a score and a plain-language explanation built only from computed values, plus ranked alternatives and the reason every other segment is infeasible.
- **Keeps a human in the loop.** The operator can **Approve**, **Reject** (with a reason) or **Override** (with a reason). Work is then **marked complete**, optionally with the actual duration. Every decision is versioned: a stale tab or a double-click returns `409 Conflict` and is never applied twice. Every decision is written to an audit history.
- **Re-ranks dynamically.** After each completion SnowCare updates the graph, moves the machine, and recomputes reachability, medical access and every candidate.
- **Compares against a baseline.** The road-class baseline and SnowCare replay from identical starting conditions as an AWS Step Functions workflow. The results are shown as a table, a bar chart, an on-time-access timeline and both clearance orders.
- **Works offline in the field.** Installable PWA. A field worker picks a segment and reports blocked / partial / passable / unknown, a depth range and whether a machine can pass. No photo, GPS or account needed. Reports queue on the device and sync idempotently when signal returns; failures stay visible.
- **Treats reports as evidence, not commands.** Each segment shows fresh, aging or stale reports and a confidence. Conflicting or contradicting reports flag the segment and block approval of any plan that depends on it until an operator sets the condition with a reason. Unknown stays unknown.
- **Explains and stress-tests itself.** Reason codes, why each alternative lost, the patient route opened (with its bottleneck), the confidence of the inputs on that route, and a sensitivity check: "KUP-004 ranks first in 8 of 11 tested configurations; snow depth has the largest effect."
- **Shows the consequences of a choice.** "Compare choices" replays the rest of the shift for the recommendation and its top alternatives and lists, per patient, who gains or loses access and who becomes late. If a different first move does better over the whole shift, it says so: the planner is greedy and the tool does not hide that.
- **Checks the network.** Disconnected pieces, isolated places, possible duplicate segments and requirements that have no route to their facility even with every road cleared are reported, so a data error is not mistaken for a planning result.
- **Handles bad days.** Machine breakdown aborts in-progress work and re-plans; when nothing restores medical access, it says so and falls back to road-class order. A field report whose operation has been replaced is never dropped: it waits for an explicit re-send. See [`docs/STRESS.md`](docs/STRESS.md).
- **Lets the operator change the scenario.** Operators can block or unblock segments, change snow depth, machine availability and capacity, and change deadlines. They can also add synthetic requirements. Nothing requires an account.

![After the first clearance completes, the machine has moved and the Chowkibal–Budnamal road is now the top recommendation](docs/images/dashboard-reranked.png)

## How the planner works

The engine is deterministic and independent of AWS ([`backend/src/snowcare/domain`](backend/src/snowcare/domain)).

**Road network.** The network is an undirected NetworkX `MultiGraph` keyed by stable segment IDs. Passability is never stored on the graph; queries take the set of passable segments, so hypothetical states cost nothing to evaluate.

**Machines cannot teleport.** A blocked segment is a candidate only if the machine can reach one of its ends over currently passable roads. It must also finish within the machine's shift. After clearing, the machine sits at the far end. Segments being cleared by one machine are never offered to another.

**Clearance-time model.** All terms are configurable and shown in the UI:

```
V        = L × W × D                 [m³]   length × clearance width × snow depth
T_clear  = V ÷ C × 60                [min]  C = effective capacity (m³/h)
T_travel = passable route ÷ speed    [min]
T_total  = T_travel + T_setup + T_clear
```

This is an engineering estimate, not a validated snow-removal model.

**Medical access.** A patient counts as served only when a complete passable route exists from their village to their **assigned** facility. Clearing a road to the wrong facility earns nothing. Patients who are already served, or whose route is already being cleared, are never counted again.

**Greedy ranking.** The planner does not claim global optimality. For each feasible candidate:

```
score = Σ over affected patients of  urgency_weight × deadline_factor ÷ hours until that patient's route is open
```

- `deadline_factor` is 1 if the estimated arrival is before the deadline, otherwise the configurable `late_access_value` (default 0.25).
- If no single clearance can restore a route, credit goes to the first reachable step of that patient's cheapest restoration route. The time to open the whole route is the denominator, and the UI labels these steps "step 1, +N more".
- If the machine cannot reach any blocked segment of that route, the plan starts with the clearances that open the machine's way there, and those are labelled "opens machine access".
- Plans never pass through a segment the operator rejected. A multi-step plan does not claim a patient whom another free machine can restore sooner with a single clearance.
- Ties go to road class, then shorter time, then segment ID. If no candidate helps anyone, the planner falls back to road-class order and says so.

**Baseline.** The baseline uses the same feasibility rules, time model, machines and shifts. It ranks by road class (NH > SH > MDR > ODR > VR), then machine travel time. Road class is a transparent proxy for fixed-priority ordering. It is **not** a model of any agency's actual dispatch process.

## Results on the bundled scenarios (simulated)

| Scenario | Outcome |
|---|---|
| `kupwara-1m`: one machine, 12 h shift | **Mixed.** SnowCare gets 2 time-critical requirements to on-time access against the baseline's 1, including the critical obstetric case at Budnamal. The baseline restores more requirements in total (3 against 2), mostly after their deadlines. |
| `kupwara-2m`: two machines | SnowCare restores access for 5 requirements against the baseline's 3, and leaves 2 unreachable against the baseline's 4. On-time restorations are equal (3 against 3). |
| `budnamal-reported-length`: two machines, 24 h, Budnamal road at its reported ~21 km | **Same outcome, different order.** Both restore 5 requirements (4 before deadline) and leave 2 unreachable. At this length the Budnamal obstetric case (P-01) needs about 17 h of serial clearing against an 8 h deadline, and neither plan opens it within 24 h. |
| `control-aligned`: medical routes follow the highway | **Identical** plans and outcomes. This scenario is included to show that the comparison is not rigged. |

The scenarios were authored to illustrate the trade-off. These are not evidence of real-world performance, and SnowCare is never claimed to beat a real dispatch process.

![Baseline comparison view](docs/images/comparison.png)

## Built on AWS

```mermaid
flowchart LR
  U[Operator browser] -->|HTTPS| CF[Amazon CloudFront]
  CF -->|/ static| S3W[(S3 web bucket)]
  CF -->|/api/*, /health| APIGW[API Gateway HTTP API]
  APIGW --> L1[Lambda: FastAPI API]
  L1 -->|session state + audit events, conditional transactions| DDB[(DynamoDB)]
  L1 -->|scenario assets| S3A[(S3 assets bucket)]
  L1 -->|StartSyncExecution| SFN[Step Functions Express]
  SFN -->|Parallel: baseline ‖ SnowCare| L2[Lambda: planner tasks]
  SFN -->|Compare| L2
```

| Service | What it does in SnowCare |
|---|---|
| **CloudFront + S3** | Serves the web app and proxies `/api` to the API on the same origin (no CORS, one public URL). |
| **API Gateway (HTTP API) + Lambda** | Runs the typed FastAPI app with throttling. |
| **AWS Step Functions (Express)** | Runs both policies as parallel Lambda tasks on the *same* input document, then compares them. |
| **DynamoDB** | Stores session state and the immutable audit trail of approvals, overrides, rejections and completions. Writes are guarded by a version condition inside a transaction. TTL cleans up demo data. |
| **S3 (assets)** | Holds scenario files, overlaid on the bundled scenarios at runtime. |
| **CloudWatch Logs / X-Ray** | Logs and traces for the workflow and the functions. |

All infrastructure is defined in one AWS SAM template ([`infra/template.yaml`](infra/template.yaml)). Runtime roles have least privilege: CRUD on one table, read on one bucket, `StartSyncExecution` on one state machine. No Bedrock or other AI service is used: recommendations are safety-relevant and must be deterministic and explainable.

## Run it locally (no AWS needed)

```bash
make setup                     # Python venv + npm install
make test                      # 133 backend tests + scenario check + frontend typecheck/tests
make api                       # terminal 1: API on :8000 (in-memory store, in-process comparison)
make web                       # terminal 2: web app on http://localhost:5173
python3 scripts/smoke.py http://localhost:8000
```

Browser tests against the real API: the offline-to-online flow (service worker, IndexedDB queue, reload while offline, idempotent retry, review, resolve, approve, re-send to a new operation) and the operator workflows (override, reject, what-if, breakdown and return to service, confirmed approve and complete, inspector, audit reasons, comparison, scenario edits):

```bash
make api                                   # terminal 1
(cd frontend && npx vite build && npx vite preview --port 4173)   # terminal 2
node frontend/e2e/offline-flow.cjs         # 25 checks
node frontend/e2e/operator-flow.cjs        # 17 checks
```

## Deploy to AWS

The only requirements are AWS CLI v2 with credentials, Python 3.11+ and Node 20+. No Docker or SAM CLI is needed.

```bash
scripts/deploy.sh                          # stack "snowcare" in ap-south-1 (Mumbai)
python3 scripts/smoke.py https://<cloudfront-domain>
scripts/destroy.sh                         # remove everything
```

See [`docs/DEPLOY.md`](docs/DEPLOY.md) for permissions, cost notes and troubleshooting.

## Repository layout

```
backend/src/snowcare/domain/   models, network, clearance model, planner, simulation, human-approval session
backend/src/snowcare/api/      FastAPI app (structured errors, optimistic concurrency)
backend/src/snowcare/store/    in-memory and DynamoDB session stores
backend/src/snowcare/aws/      Lambda entry points (API, Step Functions tasks)
backend/src/snowcare/data/     bundled scenarios (generated by scripts/build_scenarios.py)
backend/tests/                 domain, API, observations, sensitivity, stress, AWS (moto) and ingest tests
frontend/e2e/                  offline and operator browser tests (Playwright)
frontend/                      React + TypeScript + Vite + Tailwind + MapLibre + Recharts
infra/template.yaml            AWS SAM template
scripts/                       build, deploy, smoke test, destroy, scenario generator, road-data ingest
docs/                          architecture, data provenance, deploy guide, demo script, write-up
```

## Honest limitations

- **Road geometry is reconstructed or synthetic, never verified.** PMGSY GeoSadak, OpenStreetMap, the NIC road MapServer, the J&K State GIS portal and Survey of India could not be reached from the build environment. Provenance is shown per segment and attribute. The schematic Budnamal road is about 4.3 km; the reported road is about 21 km (`budnamal-reported-length` uses it). [`scripts/ingest_roads.py`](scripts/ingest_roads.py) converts a verified extract when one is available (see [`docs/DATA.md`](docs/DATA.md)).
- **Clearance durations are estimates** from a transparent volume ÷ capacity model, not predictions.
- **The greedy planner is myopic.** It looks one restoration route ahead per patient and is not globally optimal. The what-if compares a handful of first moves over the shift; it is not a search over all plans.
- **Roads are planned as open, blocked or unknown.** A "partially passable" field report is evidence for the operator to resolve; reduced speed on a partly cleared road is not modelled.
- **No authentication.** This is a demo deployment: sessions are isolated only by unguessable random IDs. A real control room needs single sign-on and separate operator and field roles.
- **The multi-machine model is simple.** Each machine plans when it becomes free. In-progress work by other machines counts as "being served" to avoid double counting.
- **Medical data is synthetic.** Urgency and destination are operator inputs, never inferred.
- **Confidence labels are rules, not probabilities.** Sensitivity covers 11 fixed configurations, not a statistical distribution.
- **No live feed.** Scenario state is simulated; only field reports carry real timestamps.

## AI tools disclosure

This project was built with **Claude Code** (Anthropic) as an AI coding assistant, working from the owner's written specification. The running product uses no AI model.

## Licence

MIT. See [`LICENSE`](LICENSE). Third-party libraries and data are credited in [`CREDITS.md`](CREDITS.md). Basemap tiles are © OpenStreetMap contributors (ODbL).
