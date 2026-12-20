# Architecture and design decisions

## Layers

```
frontend (React/TS)  ──HTTP──▶  api (FastAPI)  ──▶  domain (pure Python, NetworkX, Pydantic)
                                    │                    ▲
                                    ├─▶ store (memory | DynamoDB)
                                    └─▶ workflow (in-process | Step Functions ─▶ Lambda tasks ─┘)
```

The **domain** package has no AWS or HTTP imports. The same functions run in unit tests, in the local API, in the API Lambda and in the Step Functions task Lambda.

| Module | Responsibility |
|---|---|
| `domain/models.py` | Validated models with units in field names. Medical records cannot carry personal fields (`extra="forbid"`, `synthetic: Literal[True]`). |
| `domain/network.py` | `MultiGraph` keyed by segment ID. Routing takes a passable set and never mutates the graph. Geometry validation and network quality report. |
| `domain/clearance.py` | V = L×W×D, density-adjusted capacity C×ρ_ref/ρ, T = V/C_eff, travel, setup, and a range over the scenario's density band. Rejects missing, negative, non-finite and zero-capacity inputs. |
| `domain/planner.py` | Candidate feasibility, per-patient benefit, restoration plans, both ranking policies, explanations. |
| `domain/engine.py` | State transitions shared by the simulation and the session: start and complete. |
| `domain/simulate.py` | Event-driven replay, metrics, comparison and verdict. |
| `domain/session.py` | Human-approval state machine: approve, override, reject and complete, with a version check and audit events. Also operator condition resolution and machine breakdown/return. |
| `domain/observations.py` | Field observations: validation, freshness, per-segment confidence, conflict and contradiction detection. Pure functions; evidence never changes the plan by itself. |
| `domain/sensitivity.py` | Deterministic sensitivity analysis over 11 fixed input configurations. |
| `domain/whatif.py` | Shift what-if: forces one first clearance, replays the rest of the shift with the SnowCare policy, and diffs every requirement's outcome against the recommended choice. |
| `domain/sharing.py` | Field links: operation-scoped, expiring, revocable keys for crews without accounts. Only a SHA-256 hash of each key is stored, inside the operation. |
| `api/auth.py` | Optional sign-in: reads the caller and their `operator`/`field` role from claims API Gateway has verified, and decides which requests each role may make. Enforced only with `AUTH_MODE=cognito`. |
| `domain/exact.py` | Exhaustive branch-and-bound over one machine's clearance orders under the planner's model and objective; measures the heuristics' optimality gap (`scripts/optimality_gap.py` → `docs/OPTIMALITY.md`). Never used for live recommendations. |
| `stress.py` | Stress scenarios D–H, run through the real API (`docs/STRESS.md` is generated from it). |

## Key decisions

**One greedy algorithm, written out explicitly.** OR-Tools was considered and not used. The brief asks for a transparent next-best-action planner, and an explicit greedy loop keeps every recommendation explainable from computed values. The planner never claims optimality.

**Restoration plans fix greedy myopia without double counting.** When a village needs two clearances in series, a one-step greedy planner gives both zero benefit. Instead, each unserved patient gets a cheapest restoration route (minimising this machine's work time). The first reachable step of that route earns credit, with the time to open the *whole* route as the denominator. Outcome metrics still count a patient only when a full route to the assigned facility exists.

Three further rules came out of counterexample tests (`backend/tests/test_planner_counterexamples.py`):
- *Machine access.* If the machine cannot reach any blocked segment on a patient's route, the plan is prefixed with the cheapest clearances that open the machine's way there. Without this, a road whose only value is letting the machine through scored zero and was never chosen. Infeasible candidates name these prerequisites.
- *Operator rejections hold.* Restoration plans never route through a rejected segment.
- *Peer deference.* A multi-step plan does not claim a patient whom another free machine can restore sooner with a single clearance; otherwise two machines chase the same patient.

**Shift lookahead on top of a transparent score.** The score is one step deep, so `apply_lookahead` (in `domain/simulate.py`) replays the rest of the shift for the top four greedy candidates (all machines, in-progress work carried over) and recommends the best by weighted access, then time-critical on-time access, then restorations. When that reorders the list, the chosen candidate gets the reason code `LOOKAHEAD_BEST` and each higher-scoring alternative gets `LOOKAHEAD_LOWER`, with both shift values in the explanation. A test on bundled and random networks checks that it is never worse than plain greedy on that ordering. It is a heuristic; nothing is claimed optimal.

**The what-if is honest about greediness.** The score alone is one step deep. `GET /api/sessions/{sid}/whatif` replays the rest of the shift for up to four first moves (the recommendation plus the top alternatives) on a copy of the session, carrying over in-progress work. It reports, per requirement, gains and losses of access and changes in lateness. If another first move does better over the shift (weighted access, then time-critical on-time, then restored count), the response says so and the UI shows it. It is a comparison of a few options, not a search for the optimum.

**Performance.** Reachability ("is there any route?") uses union-find over the passable set instead of shortest paths. Route objects from single-source Dijkstra are built lazily on access, and segment effective length is cached on the frozen model. On a 900-node synthetic grid a full shift simulation takes about 2 s and a what-if about 4 s; outputs are unchanged by these optimisations (tested).

**Each machine plans when it becomes free.** The event loop always advances the earliest event. That is either a completion, or a free machine with the smallest clock deciding. Machines waiting for reachable work wake when any completion opens the network. In-progress segments are excluded from other machines' candidates. Benefit evaluation treats them as "being served", so no patient is credited twice.

**Sessions are separate from scenarios.** Scenarios are read-only. Operators create sessions, optionally with edits. Public demo visitors therefore never overwrite each other, and every session is reproducible from scenario + edits + decision log. The API paths deviate from the brief's `/api/scenarios/{id}/approve` style for this reason. `GET /api/scenarios/{id}`, `POST /api/scenarios/{id}/simulate` and `GET /api/scenarios/{id}/comparison` remain for stateless use.

**Optimistic concurrency everywhere.**
- Every decision carries `state_version`. A mismatch returns 409.
- DynamoDB writes the new state and its audit events in one `TransactWriteItems` guarded by `version = :expected`. Two concurrent approvals of the same recommendation therefore cannot both succeed. This is tested with moto.
- `approve` must match the current top recommendation. Anything else must go through `override` with a reason.

**Step Functions is used only for the comparison.** The comparison is a genuine fan-out: three independent replays of identical input (road-class baseline, SnowCare with shift lookahead, plain greedy for reference), then a join. That maps directly to a Parallel state, and the execution graph shows reviewers that every strategy got the same input. The interactive approve → complete → recompute loop takes milliseconds and needs a synchronous answer for the operator. Routing it through Step Functions would add latency and cost without benefit, so it stays in the API Lambda and is persisted transactionally in DynamoDB. The scenario travels through the state machine gzip-compressed and base64-encoded (`scenario_gz`), because the mapped scenario is about 430 KB as plain JSON (road lines plus terrain profiles), over Step Functions' 256 KB payload limit, and 110 KB compressed. The Parallel state's output is the three results alone (`ResultPath: $`), so the scenario and the results are never in one state: for the mapped scenario the largest state is 138 KB (carrying the scenario along would make it 250 KB, 97 % of the limit). Decompression is bounded, so a small "zip bomb" is refused without being inflated. An operation too large to fit even compressed is not sent; it runs with the same domain code in the API function, and so does one whose results exceed the limit (`States.DataLimitExceeded`). The console then says the comparison ran in-process and why. Every other workflow failure is reported as an error (`test_aws.py`).

**Same-origin API through CloudFront.** `/api/*` and `/health` are CloudFront behaviours pointing at the HTTP API, with caching disabled. The SPA therefore needs no build-time API URL and no CORS, and the demo has a single URL. The distribution has no custom error responses: those apply to every behaviour and would turn an API 404 into a 200 HTML page. The app is a single page with query-string state, so it needs no SPA fallback. AWS managed security headers are added to responses.

**Deploys need only the AWS CLI.** `scripts/build_lambda.sh` installs `manylinux2014_x86_64` / CPython 3.12 wheels with `pip --platform`. `aws cloudformation package/deploy` then handles the SAM transform. The owner needs no Docker or SAM CLI, and a deploy from macOS or Windows still produces a Linux-compatible package. The package was verified to import and serve requests under CPython 3.12.

**Field observations are evidence, not commands.** Reports are append-only. The client-generated UUID is the idempotency key; a retry with the same content returns `duplicate`, the same id with different content returns `id_conflict`, and nothing is overwritten (DynamoDB conditional put on `attribute_not_exists(sk)`). Freshness is wall-clock (fresh < 2 h, stale > 6 h, both configurable). When non-stale reports disagree with each other or with the planning state, the segment is flagged for review: approving any plan whose segment or routes touch it returns `409 review_required` until an operator sets the condition with a reason, citing the reports. Stale reports never become current facts. `unknown` passability is never routed over and never treated as open.

**Interface and languages.** Hash routes keep the static hosting simple: `#/` landing page, `#/console` operations console (lazy-loaded), `#/field` phone screen for field crews. Messages live in `frontend/src/i18n/messages/*.ts` as English and Hindi side by side, so a key cannot exist in one language only (the type system and `i18n.test.ts` both check parity, placeholders and plural forms). The API returns structured data (reason codes, numbers, IDs) as well as English text; the browser composes explanations, why-not text, what-if statements and errors in the chosen language from the structured part, and `explain.test.ts` checks that the English composition is identical to the planner's text on 14 recorded states (`scripts/make_ui_fixtures.py`). Free text from people (reasons, notes) and data names are shown as entered.

**Audit and identity.** Every event stores the fields it changed (before and after), the operation version and both clocks. `actor` is filled only from the claims of a JWT that API Gateway has verified; without an authorizer (the demo stack) it is empty and `actor_verified` is false, and the UI says so. Nothing sent by the browser can set it.

**Optional sign-in without changing the demo stack.** SAM cannot make an `HttpApi`'s `Auth` conditional, and the permissions it generates for a function's events do not inherit the API's condition. The template therefore holds two API/function pairs with opposite conditions (`NoAuth`, `UseCognito`), and exactly one exists. With `AuthMode=cognito` the second pair adds a JWT authorizer on `/api/*` (with `/health` public), plus a user pool, a public client and the `operator` and `field` groups. The API then refuses requests without verified claims (401) and requests outside the caller's role (403). Translating both modes offline with the SAM translator showed that the default stack is unchanged, resource by resource. Details and the unverified parts are in [`AUTH.md`](AUTH.md).

**Mapped roads are built offline.** `scripts/fetch_overture.py` reads only the intersecting row groups of Overture's GeoParquet on AWS Open Data into a committed snapshot. `scripts/mapped_network.py` turns it into a planning graph deterministically (largest component, stub pruning, chain merging, anchors refused beyond 500 m). Nothing fetches road data at runtime.

**Shift report and exports run in the browser.** `#/report` renders a printable A4 report of the operation (approved jobs with estimated and recorded durations, machines, patient access, roads needing attention, audit history, provenance). It exports road state as GeoJSON with provenance metadata, and patient access and audit history as CSV. CSV fields are quoted per RFC 4180, and cells starting with `= + - @` are prefixed so spreadsheets do not run them as formulas. The data is the API's session view; no extra endpoint is needed.

**Offline-first field reporting.** A dependency-free service worker (generated at build time with an exact precache list) serves the app shell, the bundled scenario and its GeoJSON. The list is split from the bundle graph: the *core* (entry, operations page, report queue, interface fonts; about 425 KB compressed) is installed first, and the map library, charts, bundled scenario and images follow in the background, so a phone that opens a link on a slow connection can work offline as soon as the core is stored. The page shows "Ready to work without signal" only when the worker reports the core stored. Cache lookups ignore `Vary` (same-origin immutable files; a server that answers `Vary: Origin` would otherwise make every module-script lookup miss and the offline page blank, which `field-link.cjs` now catches). The map library (800 KB) is loaded only when a map is shown; if it cannot be downloaded the page says so and the road list still works. API requests stop after 20 s (reads) or 30 s (writes; API Gateway's own limit) so a weak signal falls back to the saved copy and the report queue retries instead of hanging; on a slow connection the field page shows the phone's saved copy after 1.5 s, labelled, until the live one arrives (`e2e/low-bandwidth.cjs`). Navigation is network-first with a cached fallback; API writes are network-only. Reports are queued in IndexedDB and synced in batches of up to 50 with capped exponential backoff; per-record refusals stay visible as failed, never deleted. The only deletion is the field worker's own, of a report the phone has never tried to send. The last session snapshot is cached so the map and plan stay readable offline (decisions are disabled offline). `frontend/e2e/offline-flow.cjs` tests the whole path offline → reload → online → sync → retry → review → resolve → approve.

**Field links.** "Share with field crew" creates an operation-scoped key and shows it once as a link and a QR code drawn in the browser. The phone reads the key from the URL fragment, removes it from the address bar and keeps it on the device; it then reaches only `/api/field/<operation>`, with the key in a header. A withdrawn or expired key keeps reports pending on the phone instead of sending them another way. Details, threat model and limits: [`AUTH.md`](AUTH.md#field-links-share-with-a-field-crew). `frontend/e2e/field-link.cjs` tests create → scan → offline report → sync → withdraw → refusal → new link → re-send, in English and Hindi.

**Why a patient is cut off, in plain words.** For every patient with no passable route, `domain/cutoff.py` finds the least-work route to the assigned facility (blocked roads costed with the fastest available machine's setup and clearing time, by the planner's own clearance model; unknown roads not used, as in the planner). The console says, per patient, which kind of problem it is (blocked roads with the clearing work; only waiting for roads being cleared, with the expected time; reachable only over unchecked roads, so a field check is needed rather than a clearance; no road at all) and whether the clearing alone exceeds the time left before the deadline for one machine. When an unknown road would avoid clearing, it is named as worth checking first. A summary line above the patient table counts these. It explains the state and does not reorder anything: the recommendation still comes from the planner. The field link view does not include it (`test_cutoff.py`, `test_api.py`, `operator-flow.cjs`).

**Uncertainty is shown, not hidden.** Each candidate lists the confidence of the inputs on its paths by category (observed fresh/aging, stale, unobserved scenario assumption, operator-resolved, conflicting). Sensitivity re-ranks under 11 fixed configurations (each of snow depth, capacity, travel speed and setup time at ±25 %, plus all-pessimistic and all-optimistic) and reports how often the top candidate stays first and which input moves the ranking most. Labels are rule-based (robust / sensitive / insufficient data), not calibrated probabilities.

**No AI in the decision path.** Bedrock or any LLM would add nothing verifiable to a safety-relevant ranking. All explanation text is a template filled from computed numbers.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Status, store type, comparison runner, scenario source, public sign-in settings (`auth`) |
| GET | `/api/me` | The caller as the API sees them: subject, roles, whether verified |
| GET | `/api/scenarios` | Scenario summaries |
| GET | `/api/scenarios/{id}` | Full scenario and network quality report |
| POST | `/api/scenarios/{id}/simulate` | Compare policies on the base scenario |
| GET | `/api/scenarios/{id}/comparison` | Last stored base-scenario comparison |
| POST | `/api/scenarios/{id}/sessions` | Start a session (optional `SessionEdits`) → 201 |
| GET | `/api/sessions/{sid}` | Session snapshot, including the network quality report |
| GET | `/api/sessions/{sid}/recommendations?machine_id=&limit=` | Ranked candidates, infeasible reasons, `state_version` |
| POST | `/api/sessions/{sid}/approve` | `{machine_id, segment_id, state_version}` |
| POST | `/api/sessions/{sid}/override` | Adds `reason` (≥ 5 chars) |
| POST | `/api/sessions/{sid}/reject` | Adds `reason`. Excluded until the next completion. |
| POST | `/api/sessions/{sid}/complete` | `{action_id, state_version, actual_total_min?}` |
| POST | `/api/sessions/{sid}/simulate` | Comparison from the session's starting conditions |
| GET | `/api/sessions/{sid}/comparison` | Stored comparison |
| GET | `/api/sessions/{sid}/history` | Audit events and actions |
| GET | `/api/sessions/{sid}/version?since=` | `{id, version}`, and with `since` the last five decisions after that version: what the console polls every 20 s to notice, and name, another operator's change |
| POST | `/api/sessions/{sid}/field-links` | Operator: create a field link (crew code, 1–72 h); the key is returned once |
| POST | `/api/sessions/{sid}/field-links/{id}/revoke` | Operator: withdraw a field link |
| GET | `/api/field/{sid}` | With `x-snowcare-field-key`: the road-only view (no medical requirements, decisions or history) |
| POST | `/api/field/{sid}/observations` | With `x-snowcare-field-key`: field reports, attributed to the link |
| POST | `/api/sessions/{sid}/observations` | Batch of ≤ 50 field reports; per-record `created` / `duplicate` / `id_conflict` / refusal |
| GET | `/api/sessions/{sid}/observations` | Stored reports |
| POST | `/api/sessions/{sid}/segments/{seg}/resolve` | Operator sets condition (open / blocked / unknown) with reason and cited reports |
| POST | `/api/sessions/{sid}/machines/{mid}/availability` | Breakdown or return to service (aborts in-progress work, no partial credit) |
| GET | `/api/sessions/{sid}/sensitivity?machine_id=&spread=` | Sensitivity report |
| GET | `/api/sessions/{sid}/whatif?machine_id=&segments=` | Shift what-if for up to 4 first moves (default: recommendation + top 3) |

Errors are always `{"error": {"code", "message", "details"}}` with status 404, 409, 422 or 502.

Responses of 1 KB or more are gzip-compressed when the client accepts it. `GET /api/sessions/{sid}` and `GET /api/field/{sid}` carry an `ETag` with `Cache-Control: private, no-cache`. The browser revalidates on each request, and an unchanged operation is answered `304` with no body. The field link is checked first, so a withdrawn link is refused even with a current ETag. Report ages in these views are whole minutes, so a view with field reports stays the same for up to a minute instead of changing every few seconds. On the mapped network the road picture is 504 KB of JSON, 87 KB compressed and 192 bytes when unchanged (`frontend/e2e/low-bandwidth.cjs`).

## DynamoDB layout

| pk | sk | Content |
|---|---|---|
| `SESSION#<id>` | `STATE` | gzip session JSON, `version`, `expires_at` |
| `SESSION#<id>` | `EVENT#000001…` | One immutable item per decision |
| `SESSION#<id>` | `COMPARISON` | gzip comparison |
| `SESSION#<id>` | `OBS#<uuid>` | One field report (append-only, conditional put, payload hash for idempotency) |
| `SCENARIO#<id>` | `COMPARISON` | Base-scenario comparison |

## What I took from previous winners (principles, not code)

- **WristHeat** (Python, CDK, simulator): domain logic separate from handlers, a replayable simulator with its own tests, one-command deploy and smoke scripts.
- **The Vayu Project**: "code decides, AI only words"; the product says when not to trust itself. Here every simulated value is labelled and the comparison reports mixed and equal results.
- **Beacon**: human approval as the gate on any consequential action, with an audit trail.
- **JunkSnap**: CI on every push and a clear PR template.
- **Suraksha**: a clear "who it is for / what it is not" framing.
