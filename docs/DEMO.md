# Demo video script (≤ 3:00)

Record at 1440×900 or larger on the deployed CloudFront URL. Open the console on `kupwara-1m` and press **Reset**
first. The script is about 410 spoken words; rehearse it once. Every number below was checked against the current
planner on 2026-12-20.

| Time | Screen | Say (approximately) |
|---|---|---|
| 0:00–0:15 | Landing page (hero, then section 01 "Why fixed priorities fail"), then **Open the operations console** | "In January 2022, with the Chowkibal–Budnamal road in Kupwara shut by snow, villagers carried a woman in labour on a cot to reach hospital. Machines are scarce. Which road should be cleared next? SnowCare helps a control room decide, and a person approves every step." |
| 0:15–0:30 | Scenario menu → **Kupwara mapped road network**; let the map settle | "These are real mapped roads around Chowkibal, Kralpora and Kupwara: 256 links from OpenStreetMap and TomTom via Overture Maps, on AWS Open Data. They're labelled *mapped*, not verified. Snow, machines and patients are simulated, and the screen says so." |
| 0:30–0:40 | Scenario menu → **Kupwara winter access – one machine** | "For the workflow I'll use the scenario built around the Budnamal story." |
| 0:40–1:05 | Top band: **Cut off from care** and **Needs you**; recommendation rail: orange header and the Machine / Time / Helps rows; open **How the time was estimated** and **Why this road**; then **Route** in Medical-access impact | "Seven patients are cut off; one critical patient cannot be reached in time with one machine, and the next decision is KUP-004. It takes about 2.9 hours: travel, setup and clearing. Depending on how dense the snow is, from settled to wind-packed, that runs from 2 to 3.7 hours. It's the first step of the cheapest route to several patients, and Route highlights a patient's path and its bottleneck." |
| 1:05–1:20 | **Test assumptions**, then **Compare choices** | "Is that robust? Under 11 fixed changes to snow depth, capacity, speed and setup, KUP-004 ranks first in 8; snow depth matters most. Compare choices replays the rest of the shift for each alternative. None does better here, and if one did, SnowCare would say so." |
| 1:20–1:50 | Desktop: **Share with field crew** → crew `CREW-1`, 12 h → QR code. Phone: scan it, airplane mode on, report KUP-013 → *passable*, then reconnect; desktop link list shows 1 report | "Field crews often have no signal and no account. I share this operation as a QR code. The phone sees roads only, no patient data, and the link expires or can be withdrawn. Offline, I report KUP-013 passable. It's queued on the phone; back online, it syncs once, attributed to this crew." |
| 1:50–2:10 | Desktop: KUP-013 flagged **Needs review**; approval blocked; **Set condition (operator)…** with a reason | "The scenario said KUP-013 was blocked; the field says passable. SnowCare doesn't silently pick one. Any plan that depends on it waits until I set the condition, with a reason citing the report." |
| 2:10–2:25 | **Approve** → **Confirm approval** → **Mark complete** → **Confirm**; open the **Machine timeline** tab | "I approve and confirm. When the crew reports the road open, I mark it complete. SnowCare moves the machine, recomputes access and re-ranks. Every decision is versioned and audited." |
| 2:25–2:45 | **Strategy comparison** → **Run**; scroll to the schedule chart | "Against a road-class order with identical machines, run in parallel on Step Functions: here the result is mixed. More time-critical patients are on time, but fewer are restored in total, and we show that. With two machines SnowCare restores 6 against 3. On the mapped network, the road-class order restores none in a whole shift." |
| 2:45–3:00 | **Shift report & exports** (new tab), then the AWS console: Step Functions graph, DynamoDB items including an `OBS#` report | "The shift report prints, and exports GeoJSON and CSV. It runs on CloudFront and S3, API Gateway and Lambda, Step Functions, and DynamoDB, all in one SAM template, with optional Cognito sign-in for operator and field roles. SnowCare: clear the road that restores critical medical access first." |

Before you record:
- [ ] Say "inspired by", not "replaying". The Budnamal scenarios are schematic, and the mapped scenario is third-party mapping, not verified roads.
- [ ] Do not say SnowCare is optimal, deployed by any department, or better than real dispatch.
- [ ] Scan the QR code and wait until the phone shows "Ready to work without signal" before turning on airplane mode. The QR code encodes the URL the console is open on, so create it from the deployed CloudFront URL, not localhost. Without sign-in, mention only that the link limits what the phone shows; it is not presented as access control (`docs/AUTH.md`). The offline path is covered by `frontend/e2e/offline-flow.cjs`; rerun it if anything changed.
- [ ] Optional, if time allows in 0:15–0:30: click a mapped road to show its terrain profile from the Copernicus DEM ("terrain context, not used in the time estimate").
- [ ] Run the comparison once beforehand so a Step Functions execution exists to show.
- [ ] If time is short, cut the sensitivity and what-if segment (1:05–1:20) first, then the mapped-network segment.
- [ ] `node frontend/e2e/operator-flow.cjs` against the deployed URL (`API_BASE` unset) exercises every button used above.
- [ ] The public demo runs without sign-in. Mention Cognito only as an optional deployment mode; it has not been run against a real user pool.
