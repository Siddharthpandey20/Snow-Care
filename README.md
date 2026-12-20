<p align="center">
  <img src="docs/images/banner.svg" alt="SnowCare: clear the road that restores critical medical access first" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Siddharthpandey20/Snow-Care/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Siddharthpandey20/Snow-Care/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <img alt="Tests: 321 backend, 108 frontend, 177 browser checks" src="https://img.shields.io/badge/tests-321%20backend%20%C2%B7%20108%20web%20%C2%B7%20177%20browser-1f6f43?style=flat-square">
  <a href="https://main.d24xogrppk4lkf.amplifyapp.com/"><img alt="Live on AWS" src="https://img.shields.io/badge/live-on%20AWS-c2410c?style=flat-square"></a>
  <img alt="Languages: English and Hindi" src="https://img.shields.io/badge/UI-English%20%C2%B7%20Hindi-1d5c96?style=flat-square">
  <a href="LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-555c66?style=flat-square"></a>
</p>

<p align="center">
  <a href="#the-problem">Problem</a> ·
  <a href="#key-numbers">Key numbers</a> ·
  <a href="#what-it-does">Capabilities</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#run-it-locally">Run locally</a> ·
  <a href="#scope-and-current-limitations">Scope</a> ·
  <a href="#project-resources">Docs</a>
</p>

**SnowCare is decision support for district winter-emergency control rooms.** When snow closes village roads and machines are scarce, it recommends which blocked road a snow-clearance machine should clear next so that patients with time-critical needs regain a passable route to the facility their clinician assigned. Every recommendation is explained, compared with a conventional road-class order, and approved by a person. Field crews report road conditions from a phone, with or without signal, in English or Hindi.

<p align="center">
  <img src="docs/images/dashboard-initial.png" alt="SnowCare operations console: patients cut off from care, the 'Needs you' list, the map of blocked roads and the recommended next clearance with machine, time and the patients it helps" width="100%">
</p>

---

## The problem

In January 2022, with the Chowkibal–Budnamal road in Kupwara blocked by snow for a fifth day, villagers carried a woman in labour on a cot through about three feet of snow, then on horseback, to Sub-District Hospital Kralpora (*Greater Kashmir*, 8 January 2022).

Clearance agencies work with a few machines, fixed shift hours and a road-class priority list. A low-class village road can still be the only link between a patient and time-critical care, and nothing in that list shows it.

| | Road-class priority order | SnowCare |
|---|---|---|
| **Ranks roads by** | Road class (NH › SH › MDR › ODR › village), then travel time | Urgency-weighted medical access restored, per hour of machine work |
| **A patient counts when** | Not modelled | A complete passable route to their *assigned* facility opens |
| **Deadlines** | Not considered | Estimated arrival is checked against each clinician-set deadline |
| **Machine constraints** | Same rules: reachability over passable roads, shift limit | Same rules, plus a lookahead over the rest of the shift |
| **Output** | An ordered list | One recommendation with its arithmetic, alternatives, and why other roads are infeasible |
| **Who decides** | The operator | Still the operator: approve, reject or override, each with a reason |

Both strategies run on identical inputs inside SnowCare, so the comparison is like-for-like. Road class is a transparent stand-in for fixed-priority dispatch, not a model of any agency's actual process.

## Key numbers

<table>
  <tr>
    <td align="center" width="25%"><h3>237 km</h3>mapped road network<br><sub>256 links · 195 junctions</sub></td>
    <td align="center" width="25%"><h3>6 vs 0</h3>patients reconnected<br><sub>SnowCare vs road-class order, mapped scenario</sub></td>
    <td align="center" width="25%"><h3>88 / 91</h3>random instances at the<br>proven optimum<br><sub>road-class order: 29 / 91</sub></td>
    <td align="center" width="25%"><h3>606</h3>automated tests and checks<br><sub>321 backend · 108 web · 177 browser</sub></td>
  </tr>
  <tr>
    <td align="center"><h3>87 KB</h3>on the wire for a<br>504 KB road picture<br><sub>192 bytes when unchanged</sub></td>
    <td align="center"><h3>5 + 5</h3>planning scenarios<br>+ stress scenarios<br><sub>breakdown, conflicts, stale data, no benefit, rejection</sub></td>
    <td align="center"><h3>11</h3>input configurations in every<br>sensitivity check<br><sub>depth, capacity, speed, setup ±25 %</sub></td>
    <td align="center"><h3>0</h3>AI models in the<br>decision path<br><sub>deterministic, explainable planner</sub></td>
  </tr>
</table>

<details>
<summary><b>Where each number comes from</b></summary>

| Number | Kind | Source |
|---|---|---|
| 237 km, 256 links, 195 junctions | **Mapped data** (OpenStreetMap and TomTom lines via Overture Maps; not verified by a road authority) | `kupwara-mapped` scenario, built by [`scripts/mapped_network.py`](scripts/mapped_network.py); see [`docs/DATA.md`](docs/DATA.md) |
| 6 vs 0 patients reconnected | **Synthetic scenario** on mapped roads: snow, machines and 11 medical requirements are assumptions | Two machines, 12 h shift. Baseline 0 restored; plain greedy 5; SnowCare 6, all before deadline. Generated by [`scripts/results_table.py`](scripts/results_table.py), checked in CI |
| 88 / 91 at the optimum | **Benchmark**, one machine, small random grids | Exhaustive branch-and-bound gives the true optimum. Lookahead 88, plain greedy 81, road-class 29; lookahead worst case 85 % of optimum. [`docs/OPTIMALITY.md`](docs/OPTIMALITY.md), regenerated and checked in CI |
| 321 · 108 · 177 | **Test results**, CI | `pytest` (321), `vitest` (108 in 14 files), six Playwright suites with 43 + 36 + 39 + 20 + 26 + 13 checks |
| 87 KB / 504 KB / 192 B | **Measurement** in a real browser against the real API | `kupwara-mapped` field view, gzip and ETag/304. [`frontend/e2e/low-bandwidth.cjs`](frontend/e2e/low-bandwidth.cjs) checks 18–19 |
| 5 + 5 scenarios | **Synthetic scenarios** | Planning scenarios in [`backend/src/snowcare/data/scenarios`](backend/src/snowcare/data/scenarios); stress scenarios D–H in [`docs/STRESS.md`](docs/STRESS.md) |
| 11 configurations | **Implementation** | [`domain/sensitivity.py`](backend/src/snowcare/domain/sensitivity.py) |

The scenario results are not evidence of real-world performance. In two of the five planning scenarios the outcome against the baseline is mixed, and in the control scenario all strategies produce the same plan. Full table below under [Results on the bundled scenarios](#results-on-the-bundled-scenarios).

</details>

## Product tour

| After a clearance, everything re-ranks | Mapped road network (`kupwara-mapped`) |
|---|---|
| ![After the first clearance completes, the machine has moved and the Chowkibal–Budnamal road is now the top recommendation](docs/images/dashboard-reranked.png) | ![Console on 256 mapped road links around Chowkibal, Kralpora and Kupwara](docs/images/console-mapped.png) |
| **The console in Hindi** | **Share with a field crew by QR code** |
| ![Operations console in Hindi](docs/images/console-hindi.png) | ![Share dialog with crew label, expiry, link and QR code, and a Withdraw button](docs/images/share-dialog.png) |

<p align="center">
  <img src="docs/images/patient-access.png" alt="Patient access table: ten patients cut off; P-04 (critical) needs about 10.3 h of clearing over 11 blocked roads, more than the time left before its deadline" width="100%">
  <br><sub>Every patient still cut off is explained: which roads, how much clearing, and whether one machine can make the deadline</sub>
</p>

<p align="center">
  <img src="docs/images/mobile.png" alt="Field mode on a phone, in Hindi" width="30%">
  &nbsp;
  <img src="docs/images/field-link-phone.png" alt="Phone opened from a field link: road-only view with no medical information" width="30%">
  <br><sub>Field mode on a phone (Hindi), and the road-only view a crew opens from a shared link</sub>
</p>

<details>
<summary><b>Strategy comparison view</b></summary>
<br>
<p align="center">
  <img src="docs/images/comparison.png" alt="Strategy comparison: road-class baseline, plain greedy and SnowCare replayed from the same starting conditions, with outcome bars, an on-time timeline and each machine's clearance order" width="75%">
</p>

</details>

## What it does

<table>
  <tr>
    <td width="33%" valign="top"><b>Medical-access-aware clearance</b><br>Credits a road only when it opens a full route to the patient's assigned facility, weighted by urgency and deadline.</td>
    <td width="33%" valign="top"><b>Machine-aware planning</b><br>A machine must reach the road over passable roads and finish within its shift. It moves to the far end after clearing.</td>
    <td width="33%" valign="top"><b>Explainable recommendations</b><br>Machine, route, travel, setup and clearing time with a range, the patients helped, reason codes and why each alternative lost.</td>
  </tr>
  <tr>
    <td valign="top"><b>Human approval and audit</b><br>Approve, reject or override with a reason. Every event stores before and after values and the version; stale or double submissions get <code>409</code>.</td>
    <td valign="top"><b>Map of the situation</b><br>Blocked, partial, cleared, open and unknown roads by colour <i>and</i> dash pattern, with villages, facilities and machines. Can be switched off to save data.</td>
    <td valign="top"><b>Field reporting in a few taps</b><br>Numbered steps and one-tap answers on a phone. Reports are evidence: conflicting reports block approval until an operator decides.</td>
  </tr>
  <tr>
    <td valign="top"><b>Offline-first</b><br>Installable PWA. Reports queue on the phone and sync exactly once when signal returns; the phone says when it is ready to work without signal.</td>
    <td valign="top"><b>Hazard reporting</b><br>Drift, ice, avalanche risk, rock or tree fall, a stuck vehicle or water on the road, one tap each. A hazard on the recommended route appears above Approve.</td>
    <td valign="top"><b>English and Hindi</b><br>Every screen, status and explanation, composed from the planner's structured output and tested for parity against a glossary.</td>
  </tr>
  <tr>
    <td valign="top"><b>Scenario comparison</b><br>Road-class order, SnowCare and plain greedy replay the same shift side by side, with clearance orders and an on-time timeline.</td>
    <td valign="top"><b>Uncertainty, shown</b><br>Input confidence per route, a sensitivity check over 11 configurations, and a shift what-if listing who gains or loses access.</td>
    <td valign="top"><b>Hand-off outside the console</b><br>A GSM-safe SMS summary, a printable shift report, and GeoJSON and CSV exports.</td>
  </tr>
</table>

## Architecture

The planning engine is pure Python with no AWS or HTTP imports. The same code runs in unit tests, the local API, the API Lambda and the Step Functions tasks.

```mermaid
flowchart TB
  subgraph Clients
    OP["Operations console<br/>React · MapLibre"]
    FW["Field mode PWA<br/>service worker · IndexedDB queue"]
  end

  subgraph AWS["AWS · one SAM template"]
    CF["CloudFront"]
    S3W[("S3<br/>web app")]
    APIGW["API Gateway<br/>HTTP API"]
    COG["Cognito<br/>optional sign-in"]
    API["Lambda<br/>FastAPI app"]
    DDB[("DynamoDB<br/>sessions · reports · audit")]
    S3A[("S3<br/>scenario assets")]
    SFN["Step Functions Express<br/>parallel comparison"]
    TASK["Lambda<br/>planner tasks"]
  end

  subgraph Engine["Planning engine · pure Python"]
    DOM["Road graph · clearance model<br/>planner · lookahead · sensitivity"]
  end

  subgraph Offline["Built offline, committed"]
    OVT["Overture Maps<br/>AWS Open Data"]
    DEM["Copernicus DEM<br/>AWS Open Data"]
    SCN["Scenario files"]
  end

  OP -->|HTTPS| CF
  FW -->|HTTPS · field-link key| CF
  CF --> S3W
  CF -->|/api| APIGW
  COG -.->|JWT, if enabled| APIGW
  APIGW --> API
  API --> DOM
  API -->|versioned transactions| DDB
  API --> S3A
  API -->|StartSyncExecution| SFN
  SFN --> TASK
  TASK --> DOM
  OVT --> SCN
  DEM --> SCN
  SCN --> API
```

The deployed site is served by AWS Amplify Hosting while CloudFront awaits account verification, and calls API Gateway directly. Locally, the same API runs with an in-memory store and an in-process comparison, so no AWS account is needed. Step Functions is used only for the comparison: three independent replays of the same input map to a Parallel state, while the interactive approve-and-recompute loop stays in the API for a synchronous answer. Design decisions are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

### Operator and field-crew workflow

```mermaid
sequenceDiagram
  autonumber
  actor Crew as Field crew (phone)
  participant App as SnowCare
  actor Op as Control-room operator

  Op->>App: Open operation
  App-->>Op: Patients cut off, "Needs you" list, recommended next clearance
  Op->>Crew: Share field link (QR code, expires within 72 h)
  Crew->>App: Road report and hazards (queued offline, synced once)
  App-->>Op: Reports as evidence (conflicts block approval)
  Op->>App: Set road condition, with a reason
  App-->>Op: Re-ranked recommendation with explanation
  Op->>App: Approve, reject or override, with a reason
  App->>App: Audit event recorded (before/after, version)
  Op->>App: Mark clearance complete
  App-->>Op: Network updated, machine moved, everything re-ranked
  Op->>Crew: SMS summary or shift report
```

## Technology

<table>
  <tr><td><b>Frontend</b></td><td>
    <img alt="React" src="https://img.shields.io/badge/React_18-20232a?style=flat-square&logo=react&logoColor=61dafb">
    <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-20232a?style=flat-square&logo=typescript&logoColor=3178c6">
    <img alt="Vite" src="https://img.shields.io/badge/Vite-20232a?style=flat-square&logo=vite&logoColor=a78bfa">
    <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind_CSS-20232a?style=flat-square&logo=tailwindcss&logoColor=38bdf8">
    <img alt="Recharts" src="https://img.shields.io/badge/Recharts-20232a?style=flat-square">
    <img alt="PWA" src="https://img.shields.io/badge/PWA-20232a?style=flat-square&logo=pwa&logoColor=white">
  </td></tr>
  <tr><td><b>Backend</b></td><td>
    <img alt="Python" src="https://img.shields.io/badge/Python_3.12-20232a?style=flat-square&logo=python&logoColor=ffd43b">
    <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-20232a?style=flat-square&logo=fastapi&logoColor=009688">
    <img alt="Pydantic" src="https://img.shields.io/badge/Pydantic-20232a?style=flat-square&logo=pydantic&logoColor=e92063">
    <img alt="NetworkX" src="https://img.shields.io/badge/NetworkX-20232a?style=flat-square">
    <img alt="Mangum" src="https://img.shields.io/badge/Mangum-20232a?style=flat-square">
  </td></tr>
  <tr><td><b>Storage</b></td><td>
    <img alt="Amazon DynamoDB" src="https://img.shields.io/badge/DynamoDB-20232a?style=flat-square">
    <img alt="Amazon S3" src="https://img.shields.io/badge/S3-20232a?style=flat-square">
    <img alt="IndexedDB" src="https://img.shields.io/badge/IndexedDB_(on_device)-20232a?style=flat-square">
  </td></tr>
  <tr><td><b>Cloud</b></td><td>
    <img alt="AWS Lambda" src="https://img.shields.io/badge/Lambda-20232a?style=flat-square">
    <img alt="Amazon API Gateway" src="https://img.shields.io/badge/API_Gateway-20232a?style=flat-square">
    <img alt="AWS Step Functions" src="https://img.shields.io/badge/Step_Functions-20232a?style=flat-square">
    <img alt="Amazon CloudFront" src="https://img.shields.io/badge/CloudFront-20232a?style=flat-square">
    <img alt="Amazon Cognito" src="https://img.shields.io/badge/Cognito_(optional)-20232a?style=flat-square">
    <img alt="AWS SAM" src="https://img.shields.io/badge/AWS_SAM-20232a?style=flat-square">
  </td></tr>
  <tr><td><b>Geospatial</b></td><td>
    <img alt="MapLibre GL" src="https://img.shields.io/badge/MapLibre_GL-20232a?style=flat-square&logo=maplibre&logoColor=white">
    <img alt="Overture Maps" src="https://img.shields.io/badge/Overture_Maps-20232a?style=flat-square">
    <img alt="OpenStreetMap" src="https://img.shields.io/badge/OpenStreetMap-20232a?style=flat-square&logo=openstreetmap&logoColor=7ebc6f">
    <img alt="Copernicus DEM GLO-30" src="https://img.shields.io/badge/Copernicus_DEM-20232a?style=flat-square">
  </td></tr>
  <tr><td><b>Testing</b></td><td>
    <img alt="pytest" src="https://img.shields.io/badge/pytest-20232a?style=flat-square&logo=pytest&logoColor=0a9edc">
    <img alt="moto" src="https://img.shields.io/badge/moto-20232a?style=flat-square">
    <img alt="Vitest" src="https://img.shields.io/badge/Vitest-20232a?style=flat-square&logo=vitest&logoColor=fcc72b">
    <img alt="Playwright" src="https://img.shields.io/badge/Playwright-20232a?style=flat-square">
    <img alt="axe-core" src="https://img.shields.io/badge/axe--core-20232a?style=flat-square">
    <img alt="Ruff" src="https://img.shields.io/badge/Ruff-20232a?style=flat-square&logo=ruff&logoColor=d7ff64">
    <img alt="GitHub Actions" src="https://img.shields.io/badge/GitHub_Actions-20232a?style=flat-square&logo=githubactions&logoColor=2088ff">
  </td></tr>
</table>

## Engineering highlights

| | |
|---|---|
| **Offline queue and sync** | Reports are stored in IndexedDB and synced in batches of up to 50 with capped backoff. A double tap files one report, and one saved during an upload is sent right after it. Refused reports stay visible, never silently dropped. |
| **Idempotency and conflicts** | The client-generated report ID is the idempotency key: a retry returns `duplicate`, the same ID with different content returns `id_conflict`. Decisions carry a state version; DynamoDB writes state and audit events in one conditional transaction, so two concurrent approvals cannot both succeed. |
| **Low bandwidth** | Gzip on responses over 1 KB, ETag/304 revalidation, version-only polling between operators, and a map-off mode that skips about 230 KB of compressed map code. Requests time out after 20 s or 30 s and fall back to the phone's saved copy. |
| **Field-link security** | A link covers one operation, expires within 72 hours and can be withdrawn at any time. Only a SHA-256 hash of the key is stored, the key never reaches a server in a URL, and the view contains roads only, with no medical data. |
| **Authentication** | Optional Cognito mode with `operator` and `field` roles, enforced by an API Gateway JWT authorizer and in the API. The audit actor is taken only from verified claims, never from the browser. |
| **Planner design** | A transparent greedy score plus a four-candidate shift lookahead. Counterexample tests cover machine-access prerequisites, rejected roads and two machines chasing the same patient. An exhaustive solver measures the gap offline. |
| **Data provenance** | Every road attribute carries its source. Mapped roads are built reproducibly from a committed Overture snapshot; villages and facilities more than 500 m from the network are refused. Labels say *mapped*, never *verified*. |
| **Tests and CI** | Every push and pull request runs backend, frontend and six browser suites, plus freshness checks that regenerate the scenarios, results table and optimality report, a ruff lint, a SAM template lint and a Lambda package build. |

<details>
<summary><b>How the planner scores a road</b></summary>

**Clearance time.** All terms are configurable and shown in the console.

```
V        = L × W × D                 [m³]   length × clearance width × snow depth
C_eff    = C × ρ_ref ÷ ρ             [m³/h] capacity is stated at a reference density
T_clear  = V ÷ C_eff × 60            [min]
T_total  = T_travel + T_setup + T_clear
```

Every estimate also shows a range across the scenario's density band (settled to wind-packed snow, 200–400 kg/m³). It is an engineering estimate: ice, gradient, avalanche debris and weather are not modelled, and no field data was available to calibrate it.

**Score.** For each feasible candidate:

```
score = Σ over affected patients of  urgency_weight × deadline_factor ÷ hours until that patient's route is open
```

`deadline_factor` is 1 if the estimated arrival is before the deadline, otherwise `late_access_value` (default 0.25). A patient counts only when a complete route to their assigned facility opens, and is never counted twice. When a village needs several clearances in series, credit goes to the first reachable step of its cheapest restoration route.

**Lookahead.** Before recommending, SnowCare replays the rest of the shift for the top four candidates (all machines, including work in progress) and picks the one with the most urgency-weighted access, then on-time critical access, then restorations. If that differs from the highest immediate score, the recommendation says so. Tests check that it is never worse than plain greedy on bundled and random networks. It is still a heuristic.

**Baseline.** Same feasibility rules, time model, machines and shifts; ranks by road class, then machine travel time.

</details>

<a id="results-on-the-bundled-scenarios"></a>
<details>
<summary><b>Results on the bundled scenarios (simulated)</b></summary>

| Scenario | Road-class baseline | Plain greedy | SnowCare (lookahead) |
|---|---|---|---|
| `kupwara-1m`: one machine, 12 h | 3 restored, 1 time-critical on time | 2 restored, 2 time-critical on time | same as greedy |
| `kupwara-2m`: two machines | 3 restored (3 before deadline), 4 unreachable | 5 restored (3), 2 unreachable | **6 restored (5), 1 unreachable** |
| `budnamal-reported-length`: two machines, 24 h, road at its reported ~21 km | 5 restored (4 before deadline), 2 unreachable | same as baseline | 7 restored (3 before deadline), 0 unreachable |
| `control-aligned`: medical routes follow the highway | 2 restored | identical | identical |
| `kupwara-mapped`: 256 mapped links, two machines, 11 requirements | 0 restored, 10 unreachable | 5 restored (5), 5 unreachable | **6 restored (6), 4 unreachable** |

- **`kupwara-1m` is mixed.** SnowCare gets the critical obstetric case to on-time access; the baseline restores more in total, mostly after their deadlines. SnowCare's plan here is the proven single-machine optimum for its objective ([`docs/OPTIMALITY.md`](docs/OPTIMALITY.md)).
- **`budnamal-reported-length` is mixed.** SnowCare reaches every requirement within 24 h but one fewer before its deadline. At 21 km no plan opens the Budnamal obstetric case in time.
- **`kupwara-mapped`** shows the largest difference: the road-class order spends 24 of its 25 jobs on district roads and reconnects no village, because the routes also need unclassified village roads, which it ranks last. The difference comes from the assumed blockage pattern, not from verified winter conditions.
- **`control-aligned`** shows that when medical routes follow the highway, all three produce the same plan.

The scenarios were written to illustrate the trade-off. They are not evidence of real-world performance.

</details>

## Scope and current limitations

SnowCare is a working, tested prototype running on AWS. It has not been adopted by any agency, and does not replace JKSDMA or district control rooms. It does not triage patients, dispatch ambulances, track people or control machines.

| | |
|---|---|
| **Implemented and verified by tests** | Planner, clearance model, human-approval loop and audit, field reporting with offline sync, field links, optional Cognito roles, English/Hindi interface, low-bandwidth behaviour, AWS integrations against moto, a SAM template that passes `cfn-lint`. |
| **Demonstration inputs** | All medical requirements, snow depths, machines and closures are synthetic. Four scenarios use schematic road lines; `kupwara-mapped` uses third-party mapped lines, not a road-authority dataset. |
| **Not yet integrated** | No live weather, road-sensor or vehicle-telematics feed. Cognito sign-in has not been run against a real user pool. The live site is served by AWS Amplify Hosting while CloudFront is pending account verification; the API, Lambda, DynamoDB, Step Functions and S3 run as designed. |
| **Needs operational validation** | Clearance times are not calibrated against field data. The Hindi text has not been reviewed by a native-speaker domain expert. Offline use has not been tried on low-end phones or local networks. The axe-core scan covers some accessibility rules, not all. |

<details>
<summary><b>Each limitation and what was done about it</b></summary>

| Limitation | What was done | What remains |
|---|---|---|
| Road geometry | `kupwara-mapped`: 256 links (237 km) from Overture Maps on AWS Open Data, one connected component, duplicates dropped, anchors refused beyond 500 m ([`docs/DATA.md`](docs/DATA.md)). | Third-party mapping, not a road-authority dataset (PMGSY GeoSadak was unreachable). Budnamal scenarios stay schematic. |
| Clearance durations | Mass-limited, density-aware throughput with a range; per-road snow type; actual durations recorded on completion; ±25 % sensitivity check. | Not validated against field data. |
| Myopic greedy planner | Shift lookahead by default; optimality gap measured exactly for one machine ([`docs/OPTIMALITY.md`](docs/OPTIMALITY.md)). | Heuristic; no optimum known for several machines or large networks. |
| Partially passable roads | *Restricted* status at a configurable share of normal speed. | One speed factor per operation. |
| Authentication | Optional Cognito mode with roles and verified-claims audit ([`docs/AUTH.md`](docs/AUTH.md)). | Public demo mode has no sign-in; no MFA or SSO; the audit store is not tamper-evident. |
| Multiple machines | Lookahead replays all machines jointly; operators get version conflicts, not silent overwrites. | Machines are assigned one at a time; no crew or fuel logistics. |
| Confidence labels | Rule-based labels; sensitivity also tests unknown roads being passable. | Not calibrated probabilities. |
| Terrain | Grade from Copernicus DEM shown per road and flagged at 10 % or more. | Deliberately not in the time model: a 30 m surface model measures the hillside, not the road bed. |

</details>

## Run it locally

No AWS account is needed. Requires Python 3.11+ and Node 20+.

```bash
make setup     # Python venv + npm install
make api       # terminal 1: API on http://localhost:8000 (in-memory store)
make web       # terminal 2: app on http://localhost:5173
```

Then open <http://localhost:5173>. The console is at `#/console`, the phone screen at `#/field`.

<details>
<summary><b>Windows without <code>make</code></b></summary>

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r backend/requirements-dev.txt
cd frontend; npm ci; cd ..

# terminal 1
cd backend; $env:PYTHONPATH="src"; ..\.venv\Scripts\python -m uvicorn snowcare.api.app:app --port 8000

# terminal 2
cd frontend; npm run dev
```

</details>

<details>
<summary><b>Tests</b></summary>

```bash
make test      # 321 backend tests, scenario freshness check, typecheck, 108 frontend unit tests
```

Browser suites against the real API, also run in CI:

```bash
make api                                                           # terminal 1
(cd frontend && npx vite build && npx vite preview --port 4173)    # terminal 2
node frontend/e2e/operator-flow.cjs        # 43 checks: approve, override, reject, what-if, breakdown, report
node frontend/e2e/offline-flow.cjs         # 36 checks: offline reload, queue, idempotent retry, review
node frontend/e2e/field-link.cjs           # 39 checks: QR link, road-only view, withdraw, refusal in Hindi
node frontend/e2e/low-bandwidth.cjs        # 20 checks: download budget, map unavailable, slow/silent server
node frontend/e2e/language-mobile-a11y.cjs # 26 checks: Hindi journey, 390/320 px layout, axe-core scan
node frontend/e2e/signin-ui.cjs            # 13 checks: optional sign-in screens
```

</details>

<details>
<summary><b>Deploy to AWS</b></summary>

Needs AWS CLI v2 with credentials, Python 3.11+ and Node 20+. No Docker or SAM CLI.

```bash
scripts/deploy.sh                                   # stack "snowcare" in ap-south-1
python3 scripts/smoke.py https://<cloudfront-domain>
scripts/destroy.sh                                  # remove everything
```

Permissions, cost notes and troubleshooting: [`docs/DEPLOY.md`](docs/DEPLOY.md).

</details>

<details>
<summary><b>Repository layout</b></summary>

```
backend/src/snowcare/domain/   road graph, clearance model, planner, simulation, approval session, observations
backend/src/snowcare/api/      FastAPI app: structured errors, optimistic concurrency, optional auth
backend/src/snowcare/store/    in-memory and DynamoDB session stores
backend/src/snowcare/aws/      Lambda entry points (API, Step Functions tasks)
backend/src/snowcare/data/     bundled scenarios (generated by scripts/build_scenarios.py)
frontend/src/                  React app: console, field mode, report; English and Hindi messages
frontend/e2e/                  Playwright browser suites
infra/template.yaml            AWS SAM template
scripts/                       build, deploy, smoke test, scenario generator, road and terrain ingest
docs/                          architecture, data, auth, deploy, demo script, write-up
```

</details>

## Project resources

| | |
|---|---|
| Live deployment | <https://main.d24xogrppk4lkf.amplifyapp.com/> (console at `#/console`, phone screen at `#/field`) |
| Demo video | To be published on YouTube |
| Submission write-up | [`docs/SUBMISSION.md`](docs/SUBMISSION.md) |
| Architecture and design decisions | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Security, sign-in and field links | [`docs/AUTH.md`](docs/AUTH.md) |
| Data provenance | [`docs/DATA.md`](docs/DATA.md) |
| Optimality gap | [`docs/OPTIMALITY.md`](docs/OPTIMALITY.md) |
| Stress scenarios | [`docs/STRESS.md`](docs/STRESS.md) |
| Deploy guide | [`docs/DEPLOY.md`](docs/DEPLOY.md) |
| Hindi glossary | [`docs/HINDI_GLOSSARY.md`](docs/HINDI_GLOSSARY.md) |

---

Built for **WeMakeDevs × AWS Winter Hacks 2026**. Developed with **Claude Code** (Anthropic) as an AI coding assistant from the owner's written specification; the running product uses no AI model. MIT licence ([`LICENSE`](LICENSE)). Third-party libraries and data are credited in [`CREDITS.md`](CREDITS.md). Basemap tiles © OpenStreetMap contributors (ODbL).
