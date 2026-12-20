# SnowCare

**Clear the road that restores critical medical access first.**

SnowCare is human-approved decision support for district winter-emergency control rooms. When prolonged snowfall cuts off villages, it recommends **which blocked road segment a snow-clearance machine should clear next**, so that people with time-critical medical needs regain a passable route to the facility a clinician assigned them. It explains every recommendation and compares it with a conventional road-class priority order under identical conditions. The interface is available in **English and Hindi**, and field crews can report road conditions from a phone with no signal.

> Built for **WeMakeDevs × AWS Winter Hacks 2026**. Road lines are **schematic** in most bundled scenarios and **mapped** in one (OpenStreetMap and TomTom via Overture Maps; not verified by a road authority). All medical requirements are **synthetic**. SnowCare does not replace JKSDMA or district control rooms. It does not triage patients, dispatch ambulances, track people or control machines.

| | |
|---|---|
| Live demo | *add the CloudFront URL after `scripts/deploy.sh`* |
| Demo video | *add the YouTube link* |
| Write-up | [`docs/SUBMISSION.md`](docs/SUBMISSION.md) |
| Architecture | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Data provenance | [`docs/DATA.md`](docs/DATA.md) |
| Deploy guide | [`docs/DEPLOY.md`](docs/DEPLOY.md) |
| Optional sign-in and roles | [`docs/AUTH.md`](docs/AUTH.md) |
| Hindi glossary | [`docs/HINDI_GLOSSARY.md`](docs/HINDI_GLOSSARY.md) |
| Optimality gap | [`docs/OPTIMALITY.md`](docs/OPTIMALITY.md) |

![SnowCare operations console: blocked roads, the recommended next clearance and the medical requirements it affects](docs/images/dashboard-initial.png)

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

- **Opens with what matters.** The console's first band shows how many patients are cut off from care (and how many are critical or high), then a short "Needs you" list in order of urgency: approval blocked by disputed field reports, urgent patients whose clearing cannot finish before their deadline with one machine, patients reachable only over unchecked roads (with the roads to send a crew to), hazards, then the next decision. Each line opens the road or panel it is about. Routine figures stay small, and the recommendation puts machine, time and who it helps above the approve button, with the arithmetic one click away.
- **Shows the situation on a map.** Blocked, being-cleared, partially passable, cleared, open and unknown roads, plus villages with unmet needs, facilities, depots and machines. Status is shown by both colour and dash pattern, with a legend, and the same symbols are used in every view.
- **Recommends the next clearance.** For each recommendation it gives the machine, its route over currently passable roads, the travel, setup and clearing estimates, and the patients who benefit, with estimated arrival against each deadline. It also gives a score and a plain-language explanation built only from computed values, plus ranked alternatives and the reason every other segment is infeasible.
- **Keeps a human in the loop.** The operator can **Approve**, **Reject** (with a reason) or **Override** (with a reason). Work is then **marked complete**, optionally with the actual duration. Every decision is versioned: a stale tab or a double-click returns `409 Conflict` and is never applied twice, and a console that another operator has moved on shows a banner to load the latest state.
- **Keeps an audit history.** Every event records what changed (before and after values), the reason, the simulated and wall-clock time and the operation version. Who made a change is recorded only from a sign-in token API Gateway has verified. The public demo runs without sign-in, so events say "identity not verified" rather than trusting a name typed in the browser. Deployed with `AuthMode=cognito`, the stack adds a Cognito user pool with **operator** and **field** roles: field staff can read the situation and file road reports, and only operators can change the operation ([`docs/AUTH.md`](docs/AUTH.md)).
- **Re-ranks dynamically.** After each completion SnowCare updates the graph, moves the machine, and recomputes reachability, medical access and every candidate.
- **Compares strategies.** The road-class baseline, SnowCare and plain greedy SnowCare (for reference) replay from identical starting conditions as three parallel branches of an AWS Step Functions workflow. The results are shown as a table, a bar chart, an on-time-access timeline and every clearance order.
- **Field reports in a few taps.** A dedicated phone screen (*Field mode*, `#/field`) with numbered steps and large tap targets: pick a road (unnamed roads are labelled by the nearest village; "Roads near me" uses the phone's position without sending it), then blocked / partially passable / passable / unknown, a depth range and whether a machine can pass (one tap each, no drop-downs), and hazards with one tap each (drift, ice, avalanche risk, rock or tree fall, vehicle stuck, water on road). No photo or account needed. A "roads to check" list puts roads the control room assigned first, then disputed, unknown and stale roads. A hazard reported on a recommended road or on the machine's way there is shown on the recommendation, above the approve button.
- **Works offline in the field.** Installable PWA. The phone says when it is "Ready to work without signal"; it then reopens with no signal, shows its saved copy at once on a slow connection, and gives up on a server that does not answer instead of hanging. Reports queue on the device and sync idempotently when signal returns; a double tap files one report, and a report saved during an upload is sent right after it. After saving, one large status follows the report from "saved on this phone" to "control room has it", then offers the next road. Each report says where it is: saved on this phone, sending, received, awaiting a control-room decision, decided, or not accepted with the reason; waiting and refused reports stay listed until resolved. A report saved by mistake can be deleted while it has never been sent, after a confirmation that says the control room will not see it.
- **Hands the situation on as text.** *Text summary (SMS)* on the console's first band gives the situation as plain text to paste into SMS or a messaging group where the console cannot be opened. It includes the cut-off patients with their reasons, patients reconnected (route open, so transport can go) and what waits on the control room. It uses requirement IDs and place names only, and is labelled simulated when the operation is. The short version lists only critical and high patients, in plain GSM characters, so an English SMS carries 160 characters per part rather than 70. On `kupwara-2m` it is 704 characters, 5 SMS, against about 1,600 in full. Hindi is always sent as Unicode: 728 characters, 11 SMS. The dialog shows the count.
- **Works on a slow office connection.** The console can run with the map off: it then downloads no map code (about 230 KB compressed) or tiles, and the recommendation, patient list, field reports, decisions and road details all still work, with the inspect card in the page instead of over the map. The choice is remembered on the device, and the map starts off when the browser asks to save data (Save-Data). Tested in `frontend/e2e/low-bandwidth.cjs`. The server keeps transfers small too. API responses are gzip-compressed: the field road picture on the mapped network is 504 KB of data and 87 KB on the wire. A phone or console asking again when nothing has changed gets a 304 of about 200 bytes. The console checks for other operators' changes by polling a version number, not the whole operation. This is tested in the browser and through the Lambda adapter; `scripts/smoke.py` reports whether compression reaches the browser through CloudFront.
- **Shares an operation with a field crew by QR code.** *Share with field crew* creates a link for one operation, labelled with a crew code and valid for 4–72 hours, and shows it as a QR code. The phone opens a road-only view: no medical requirements, decisions or audit history. Only a hash of the key is stored; the key never appears in a URL a server sees; operators can withdraw a link at any time, and reports filed after that stay on the phone instead of being sent another way ([`docs/AUTH.md`](docs/AUTH.md#field-links-share-with-a-field-crew)).
- **Shows the terrain of each mapped road.** On `kupwara-mapped`, the inspect card shows each road's elevation profile, climb and steepest grade from the Copernicus DEM GLO-30 on AWS Open Data, flagging grades of 10 % or more. It is a 30 m surface model, so this is terrain context: it is not used in the clearance-time estimate (the measured reasons are in the data notes), the card says so, and a recommended road with a steep section carries a note pointing to the sensitivity check ([`docs/DATA.md`](docs/DATA.md#terrain-on-the-mapped-roads-copernicus-dem-glo-30-2026-12-20)).
- **Speaks the operator's language.** Every screen, form, status, error, confirmation and explanation is available in English and Hindi, and the choice is remembered on the device. Explanations are composed in the browser from the planner's structured output, and a test checks that the English text is identical to the planner's own wording, so the Hindi text describes the same computation. Road and place names stay as entered.
- **Treats reports as evidence, not commands.** Each segment shows fresh, aging or stale reports and a confidence. Conflicting or contradicting reports flag the segment and block approval of any plan that depends on it until an operator sets the condition with a reason. Unknown stays unknown.
- **Says why each patient is cut off.** "Cut off by 11 blocked roads, about 10.3 h of clearing; more than the time left before the deadline for one machine." Or: reachable only over unchecked roads, so send a field crew; or an unknown road worth checking first because it could avoid clearing. Clicking a blocked road says whether the next machine can take it and, if not, why: "Unreachable: M-01 must first clear KUP-004, KUP-011 to get there".
- **Explains and stress-tests itself.** Reason codes, why each alternative lost, the patient route opened (with its bottleneck), the confidence of the inputs on that route, and a sensitivity check: "KUP-004 ranks first in 8 of 11 tested configurations; snow depth has the largest effect."
- **Shows the consequences of a choice.** "Compare choices" replays the rest of the shift for the recommendation and its top alternatives and lists, per patient, who gains or loses access and who becomes late. If a different first move does better over the whole shift, it says so: the planner is a heuristic (a short lookahead, not an exhaustive search) and the tool does not hide that.
- **Checks the network.** Disconnected pieces, isolated places, possible duplicate segments and requirements that have no route to their facility even with every road cleared are reported, so a data error is not mistaken for a planning result.
- **Handles bad days.** Machine breakdown aborts in-progress work and re-plans; when nothing restores medical access, it says so and falls back to road-class order. A field report whose operation has been replaced is never dropped: it waits for an explicit re-send. See [`docs/STRESS.md`](docs/STRESS.md).
- **Lets the operator change the scenario.** Operators can block or unblock segments, change snow depth, machine availability and capacity, and change deadlines. They can also add synthetic requirements. Nothing requires an account.

![Patient access: ten patients cut off; P-04 (critical) needs about 10.3 h of clearing over 11 blocked roads, more than the time left before its deadline](docs/images/patient-access.png)

![After the first clearance completes, the machine has moved and the Chowkibal–Budnamal road is now the top recommendation](docs/images/dashboard-reranked.png)

## How the planner works

The engine is deterministic and independent of AWS ([`backend/src/snowcare/domain`](backend/src/snowcare/domain)).

**Road network.** The network is an undirected NetworkX `MultiGraph` keyed by stable segment IDs. Passability is never stored on the graph; queries take the set of passable segments, so hypothetical states cost nothing to evaluate.

**Partially passable roads.** A road can be *restricted*: usable by patients and machines at a configurable share of normal speed (`restricted_speed_factor`, default 0.4). Routes and travel estimates use the slower time, and a faster detour wins when one exists. Restricted roads are not clearance candidates.

**Machines cannot teleport.** A blocked segment is a candidate only if the machine can reach one of its ends over currently passable roads. It must also finish within the machine's shift. After clearing, the machine sits at the far end. Segments being cleared by one machine are never offered to another.

**Clearance-time model.** All terms are configurable and shown in the UI:

```
V        = L × W × D                 [m³]   length × clearance width × snow depth
C_eff    = C × ρ_ref ÷ ρ             [m³/h] capacity C is stated at ρ_ref; throughput is mass-limited
T_clear  = V ÷ C_eff × 60            [min]
T_travel = passable route ÷ speed    [min]
T_total  = T_travel + T_setup + T_clear
```

Rotary snow blowers are rated by mass (tonnes per hour), so a machine moves fewer cubic metres of dense snow. Machine capacity is therefore stated at a reference density (settled snow, `reference_snow_density_kg_m3` = 300), and a segment can carry its own `snow_density_kg_m3` (operators pick fresh, damp, settled or wind-packed snow when editing an operation). Every estimate also carries a **range**: the time recomputed at the ends of the scenario's density band (200–400 kg/m³, settled to wind-packed), shown next to the point estimate. The bundled machines at 2,400 m³/h correspond to about 720 t/h at the reference density; for scale, manufacturer ratings for loader-mounted blowers are 1,300–3,000 t/h under ideal conditions, and a 1978 FAA airport specification classes blowers from under 600 to over 2,500 t/h.

Typical snow densities (Paterson, *The Physics of Glaciers*): new snow 50–70 kg/m³ in calm, cold conditions, damp new snow 100–200, settled 200–300, wind-packed 350–400.

This is an engineering estimate, not a validated snow-removal model: ice, gradient, avalanche debris, operator skill and weather are not modelled, and no field data was available to calibrate it. Operators can record the actual duration when they mark a job complete.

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

**Shift lookahead (default).** The greedy score is myopic. Before recommending, SnowCare replays the rest of the shift (all machines, including work already in progress) for each of the top four greedy candidates. It picks the one with the most urgency-weighted access over the shift, then time-critical on-time access, then restorations. If that is not the highest immediate score, the recommendation says so and explains why. Tests check that, on the bundled scenarios and on random networks, the lookahead is never worse than plain greedy on that ordering. It is still a heuristic: four options replayed greedily is not a search over all plans, and no plan is claimed to be optimal. `planning_mode: "greedy"` switches it off.

**How far from optimal?** For one machine the exact optimum can be found by exhaustive search on small instances ([`domain/exact.py`](backend/src/snowcare/domain/exact.py): branch-and-bound over every feasible clearance order, with a bound that provably never cuts off an optimal order). [`docs/OPTIMALITY.md`](docs/OPTIMALITY.md) reports the gap on 91 random instances and on the bundled one-machine scenarios. It is a measuring tool, run offline and in tests, not in the live recommendation.

**Baseline.** The baseline uses the same feasibility rules, time model, machines and shifts. It ranks by road class (NH > SH > MDR > ODR > VR), then machine travel time. Road class is a transparent proxy for fixed-priority ordering. It is **not** a model of any agency's actual dispatch process.

## Results on the bundled scenarios (simulated)

| Scenario | Baseline | Plain greedy | SnowCare (lookahead) |
|---|---|---|---|
| `kupwara-1m`: one machine, 12 h shift | 3 restored, 1 time-critical on time | 2 restored, 2 time-critical on time | same as greedy |
| `kupwara-2m`: two machines | 3 restored (3 before deadline), 4 unreachable | 5 restored (3), 2 unreachable | **6 restored (5), 1 unreachable** |
| `budnamal-reported-length`: two machines, 24 h, Budnamal road at its reported ~21 km | 5 restored (4 before deadline), 2 unreachable | same as baseline | 7 restored (3 before deadline), 0 unreachable |
| `control-aligned`: medical routes follow the highway | 2 restored | identical | identical |
| `kupwara-mapped`: 256 mapped road links (Overture Maps), two machines, 11 requirements | 0 restored, 10 unreachable | 5 restored (5), 5 unreachable | **6 restored (6), 4 unreachable** |

- **`kupwara-1m` is mixed.** SnowCare gets the critical obstetric case at Budnamal to on-time access; the baseline restores more requirements in total, mostly after their deadlines. The lookahead finds nothing better than greedy here.
- **`budnamal-reported-length` is also mixed.** SnowCare reaches every requirement within 24 h, but one fewer before its deadline. At 21 km the Budnamal obstetric case (P-01) needs about 17 h of serial clearing against an 8 h deadline, and no plan opens it in time.
- **`kupwara-mapped`** runs on real mapped road lines (OpenStreetMap and TomTom via Overture Maps) instead of a schematic network. Snow, machines and requirements are still assumptions. The road-class baseline spends 24 of its 25 jobs on district roads (MDR and ODR) and reconnects no village, because the routes from the villages also need unclassified village roads, which it ranks last (SnowCare's restored routes needed 10 of them). This is the scenario where the difference is largest, and it comes from the assumed blockage pattern, not from verified winter conditions.
- **`control-aligned`** is included to show that the comparison is not rigged: when medical routes follow the highway, all three produce the same plan.

The scenarios were authored to illustrate the trade-off. These are not evidence of real-world performance, and SnowCare is never claimed to beat a real dispatch process.

![Strategy comparison: road-class baseline, plain greedy and SnowCare from identical inputs](docs/images/comparison.png)

| Hindi console | Field mode on a phone (Hindi) |
|---|---|
| ![Operations console in Hindi](docs/images/console-hindi.png) | ![Field mode on a phone, in Hindi](docs/images/mobile.png) |

| Mapped road network (`kupwara-mapped`, Overture Maps) | Printable shift report with GeoJSON and CSV exports |
|---|---|
| ![Console on 256 mapped road links around Chowkibal, Kralpora and Kupwara; the recommendation is a tertiary road on the way to several villages](docs/images/console-mapped.png) | ![Shift report: summary, approved jobs, machines and patient access, marked as a simulation](docs/images/report.png) |

| Share with a field crew: link and QR code, shown once | The crew's phone: road-only view opened from the link |
|---|---|
| ![Share dialog: crew label CREW-1, expiry, the link and its QR code, and the list of links with a Withdraw button](docs/images/share-dialog.png) | ![Phone opened from a field link: banner with crew label and expiry, report form, no medical information](docs/images/field-link-phone.png) |

![Inspect card of a mapped road: elevation profile, climb and descent, steepest grade, with the note that the grade is not used in the time estimate](docs/images/terrain.png)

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
  SFN -->|Parallel: baseline ‖ SnowCare ‖ greedy| L2[Lambda: planner tasks]
  SFN -->|Compare| L2
```

| Service | What it does in SnowCare |
|---|---|
| **CloudFront + S3** | Serves the web app and proxies `/api` to the API on the same origin (no CORS, one public URL). |
| **API Gateway (HTTP API) + Lambda** | Runs the typed FastAPI app with throttling. |
| **AWS Step Functions (Express)** | Runs the three strategies as parallel Lambda tasks on the *same* input document, then compares them. |
| **DynamoDB** | Stores session state and the immutable audit trail of approvals, overrides, rejections and completions. Writes are guarded by a version condition inside a transaction. TTL cleans up demo data. |
| **S3 (assets)** | Holds scenario files, overlaid on the bundled scenarios at runtime. |
| **Amazon Cognito** (optional, `AuthMode=cognito`; off in the public demo) | User pool with operator and field groups. An API Gateway JWT authorizer verifies tokens before the Lambda runs, and the API enforces the role. |
| **CloudWatch Logs / X-Ray** | Logs and traces for the workflow and the functions. |

All infrastructure is defined in one AWS SAM template ([`infra/template.yaml`](infra/template.yaml)). Runtime roles have least privilege: CRUD on one table, read on one bucket, `StartSyncExecution` on one state machine. No Bedrock or other AI service is used: recommendations are safety-relevant and must be deterministic and explainable.

## Run it locally (no AWS needed)

```bash
make setup                     # Python venv + npm install
make test                      # 321 backend tests + scenario check + frontend typecheck and 108 unit tests
make api                       # terminal 1: API on :8000 (in-memory store, in-process comparison)
make web                       # terminal 2: web app on http://localhost:5173
python3 scripts/smoke.py http://localhost:8000
```

Browser tests against the real API, also run in CI:

- the offline-to-online flow (service worker, IndexedDB queue, reload while offline, idempotent retry, review, resolve, approve, re-send to a new operation)
- a poor connection (`low-bandwidth.cjs`): what the field page downloads, the map failing to load, a slow server (the phone's saved copy is shown at once), a server that never answers (time limit, retry, report sent once)
- the operator workflows (override, reject, what-if, breakdown and return to service, confirmed approve and complete, inspector, audit reasons, comparison, scenario edits)
- sharing with a field crew (link and QR code, phone opens a road-only view, offline report attributed to the link, withdraw, refusal shown in both languages)
- the optional sign-in screens
- the landing page, the Hindi journey (switch, persist, approve, audit, field report on a phone), layout at 390 px and 320 px in both languages, and an [axe-core](https://github.com/dequelabs/axe-core) scan for WCAG 2 A/AA rules on every screen in both languages. An automated scan finds only some accessibility problems; passing it does not prove the interface is accessible.

```bash
make api                                   # terminal 1
(cd frontend && npx vite build && npx vite preview --port 4173)   # terminal 2
node frontend/e2e/offline-flow.cjs         # 36 checks
node frontend/e2e/operator-flow.cjs        # 43 checks
node frontend/e2e/field-link.cjs           # 39 checks
node frontend/e2e/low-bandwidth.cjs        # 20 checks
node frontend/e2e/language-mobile-a11y.cjs # 26 checks
node frontend/e2e/signin-ui.cjs            # 13 checks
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
frontend/e2e/                  offline, poor-connection, operator, field-link, sign-in and language/phone/accessibility browser tests (Playwright, axe-core)
frontend/src/i18n/             English and Hindi messages, typed keys, plurals
frontend/                      React + TypeScript + Vite + Tailwind + MapLibre + Recharts
infra/template.yaml            AWS SAM template
scripts/                       build, deploy, smoke test, destroy, scenario generator, road-data ingest
docs/                          architecture, data provenance, deploy guide, demo script, write-up
```

## Limitations and what was done about them

Every limitation listed in the previous version of this README is kept here with a disposition. *Eliminable*: can be removed in this codebase. *Reducible*: can be narrowed but not removed. *Externally constrained*: needs data, an identity provider or an organisation SnowCare does not have. *Fundamental*: a property of the problem or a deliberate design choice. Each improvement points to the code and tests that support it.

| Limitation | Disposition | What was done | What remains |
|---|---|---|---|
| **Road geometry was reconstructed or synthetic** | Reduced; verification externally constrained | New `kupwara-mapped` scenario on 256 road links (237 km) from the Overture Maps release on AWS Open Data. These are OpenStreetMap and TomTom lines with Overture's own junction topology, in a committed and reproducible snapshot. The build keeps one connected component, drops duplicates and refuses any village, facility or depot more than 500 m from a mapped junction (snap distances are listed in the scenario's provenance). It is labelled **mapped**, never "verified" ([`docs/DATA.md`](docs/DATA.md)). | The mapped lines are third-party mapping, not a road-authority dataset (PMGSY GeoSadak returned 502 on every retry). Budnamal could not be located reliably, so the Budnamal scenarios stay schematic. Snow, widths and closures are assumptions everywhere. |
| **Clearance durations are estimates** | Reduced; validation externally constrained | All terms are parameters shown in the UI. Throughput is mass-limited (density-aware), every estimate shows a range over settled-to-wind-packed snow, operators can set snow type, depth and machine capacity per operation, actual durations can be recorded on completion, and the robustness check varies snow depth, capacity, speed and setup by ±25%. | Not validated against field data; no such data was available. |
| **The greedy planner is myopic** | Reducible | Shift lookahead is the default: the top four candidates are each replayed over the rest of the shift and the best is recommended, with the reason shown. On `kupwara-2m` it restores 6 requirements against plain greedy's 5; on `budnamal-reported-length` 7 against 5 (`test_model_upgrades.py`: never worse than greedy on bundled and random networks). **Gap measured:** for one machine, an exhaustive branch-and-bound over every clearance order gives the true optimum on small instances. On 91 random instances the lookahead reaches it in 88 (worst 85% of it), plain greedy in 81 and the baseline in 29. On `kupwara-1m` SnowCare's plan is the proven optimum for its objective ([`docs/OPTIMALITY.md`](docs/OPTIMALITY.md), generated and checked in CI). | Still a heuristic. With several machines or larger networks no optimum is known, some small instances show a gap, and no plan is claimed optimal in general. |
| **Partially passable roads were not modelled** | Eliminated, for the meaning used here | New *restricted* status: usable at a configurable share of normal speed for patients and machines; routing prefers a faster detour; operators can set it in scenario setup and when resolving field reports (`test_model_upgrades.py`). | One speed factor per operation, not a per-road function of snow depth. |
| **No authentication** | Reduced; not verified on a live user pool | Optional sign-in (`AuthMode=cognito`): Cognito user pool with administrator-created accounts, operator and field groups, and an API Gateway JWT authorizer on `/api/*`. The API enforces roles from verified claims only, and a sign-in screen appears only when the deployment requires it (`test_auth.py`, `auth.test.ts`, `e2e/signin-ui.cjs`). The default stack is unchanged, which was checked by translating the template offline. | The public demo runs with sign-in off, so its sessions are isolated only by unguessable IDs. Sign-in has not been run against a real user pool. There is no MFA or SSO federation yet, and the audit store is not tamper-evident ([`docs/AUTH.md`](docs/AUTH.md)). |
| **The multi-machine model is simple** | Reducible | Lookahead replays all machines jointly, including work already in progress; several operators on one operation get version conflicts instead of silent overwrites, and a banner when another operator has changed the state. | Machines are still assigned one at a time as they become free; no joint optimisation or crew/fuel logistics. |
| **Medical data is synthetic** | Fundamental (by design) | No names, phone numbers or identifiers are stored; urgency, facility and deadline are operator inputs and are never inferred. | Real use needs the organisation's clinical data governance. SnowCare deliberately does not triage. |
| **Confidence labels are rules, not probabilities** | Reducible | Labels are documented as rules; the robustness check now also tests whether the first choice changes if every road of unknown condition is actually passable. | No probabilities can be given without outcome data; 11 fixed configurations are not a statistical distribution. |
| **Field use on poor connectivity** | Reduced; real-network testing externally constrained | Tested in a real browser against the real API: an offline reload of a field link (which exposed a blank-page bug, now fixed), a slow server (the phone's saved copy is shown after 1.5 s), a server that never answers (20 s / 30 s limits, then retry; the report is sent exactly once), the map library failing to load, and a download budget for the field page (`e2e/low-bandwidth.cjs`, `e2e/field-link.cjs`). The phone says when it is ready to work without signal. | Not tried on real low-end phones or on the networks around Kupwara. Basemap tiles are not cached (tile-usage policy), so offline the map shows the road lines without a background. |
| **Terrain is not in the time model** | Deliberate, with evidence | Grade from the 30 m Copernicus surface model is shown per road and flagged on a recommendation when 10 % or steeper, but kept out of the estimate: 11 % of links show more than 10 %, which reflects the hillside rather than the road bed, and no source relating grade to clearing rate was found ([`docs/DATA.md`](docs/DATA.md#terrain-on-the-mapped-roads-copernicus-dem-glo-30-2026-12-20)). | Needs a surveyed road profile and clearance times recorded by grade. |
| **No live feed** | Externally constrained | Field reports carry real timestamps and ages; each recommendation states when it was computed, for which operation version and from how many field reports; the audit history shows before and after values. | No weather, road-sensor or vehicle-telematics feed was available; scenario state is simulated. |

New in this version, with the same honesty rules: English and Hindi throughout (Hindi strings are tested for parity, placeholders, plural forms and a [one-term-per-concept glossary](docs/HINDI_GLOSSARY.md), and their rendering is checked in a browser, but they have not been reviewed by a native-speaker domain expert); a dedicated phone screen for field crews; and an automated accessibility scan in CI, which does not prove the interface is accessible.

## AI tools disclosure

This project was built with **Claude Code** (Anthropic) as an AI coding assistant, working from the owner's written specification. The running product uses no AI model.

## Licence

MIT. See [`LICENSE`](LICENSE). Third-party libraries and data are credited in [`CREDITS.md`](CREDITS.md). Basemap tiles are © OpenStreetMap contributors (ODbL).
