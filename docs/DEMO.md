# Demo video script (≤ 3:00)

Record at 1440×900 or larger, using the deployed CloudFront URL. Use the `kupwara-1m` scenario and press **Reset** first. About 420 spoken words; rehearse once.

| Time | Screen | Say (approximately) |
|---|---|---|
| 0:00–0:15 | Title card, then the dashboard | "In January 2022, with the Chowkibal–Budnamal road in Kupwara shut by snow, villagers carried a woman in labour on a cot to reach hospital. Machines are scarce. Which road should be cleared next? SnowCare helps a control room decide, and a human approves every step." |
| 0:15–0:35 | Overview strip, map legend, map footer | "Red dashed roads are blocked. Red dots are villages where someone has to reach a clinician-assigned facility by a deadline, entered by an operator. The scenario is simulated and the road lines are reconstructed or synthetic, as labelled. Field reports are kept separate from the simulation." |
| 0:35–1:05 | Recommendation card: reason chips, top 3, **Show route** | "The top recommendation is KUP-004. The reason codes say why, and the comparison shows why the next two lost. It's step one of the cheapest route for several patients. Show route highlights a patient's path and its bottleneck. Input confidence says these are mostly scenario assumptions, not observations." |
| 1:05–1:20 | **Test assumptions** | "Is that robust? SnowCare re-ranks under 11 fixed changes to snow depth, machine capacity, speed and setup time. KUP-004 ranks first in 8 of 11; snow depth matters most. So the choice is sensitive, and it says so." |
| 1:20–1:55 | Phone (or narrow window): airplane mode on, **Field report** on KUP-013 → *passable*, then reconnect | "Field staff often have no signal. The app is installable and works offline. I report KUP-013 passable. It's queued on the phone, with no photo, GPS or account needed. Back online, it syncs once; a retry can't duplicate it." |
| 1:55–2:15 | Desktop: KUP-013 flagged **Needs review**; approve blocked; **Set condition (operator)…** with a reason | "The scenario said KUP-013 was blocked; the field says passable. SnowCare doesn't silently pick one. Any plan that depends on it is blocked until I set the condition, with a reason that cites the report. Now approval works." |
| 2:15–2:30 | **Approve** → **Mark complete** → re-rank | "I approve and mark it complete. SnowCare moves the machine, recomputes access and re-ranks. Every decision is versioned and audited." |
| 2:30–2:45 | Baseline comparison tab → **Run** | "Against a road-class order under identical machines and assumptions, run in parallel on Step Functions, the result is mixed: more time-critical patients on time, fewer roads overall. A control scenario comes out identical." |
| 2:45–3:00 | AWS console: Step Functions graph, DynamoDB items including an `OBS#` report | "CloudFront and S3, API Gateway and Lambda, Step Functions, and DynamoDB for state, field reports and the audit trail, in one SAM template. SnowCare: clear the road that restores critical medical access first." |

Before you record:
- [ ] Say "inspired by", not "replaying"; the geometry is not surveyed.
- [ ] Open the app once online on the phone (so the service worker installs) before turning on airplane mode. The offline path is covered by `frontend/e2e/offline-flow.cjs`; rerun it if anything changed.
- [ ] Run the comparison once beforehand so a Step Functions execution exists to show.
- [ ] If time is short, cut the sensitivity segment (1:05–1:20) first.
