# Demo video script (≤ 3:00)

Record at 1440×900 or larger, using the deployed CloudFront URL. Use the `kupwara-1m` scenario and press **Reset** first. About 420 spoken words; rehearse once.

| Time | Screen | Say (approximately) |
|---|---|---|
| 0:00–0:15 | Landing page, then **Open the operations console** | "In January 2022, with the Chowkibal–Budnamal road in Kupwara shut by snow, villagers carried a woman in labour on a cot to reach hospital. Machines are scarce. Which road should be cleared next? SnowCare helps a control room decide, and a human approves every step." |
| 0:15–0:35 | Overview strip, map legend, map footer | "Red dashed roads are blocked. Red dots are villages where someone has to reach a clinician-assigned facility by a deadline, entered by an operator. The scenario is simulated and the road lines are reconstructed or synthetic, as labelled. Field reports are kept separate from the simulation." |
| 0:35–1:05 | Recommendation card: reason chips, top 3, **Show route** | "The top recommendation is KUP-004. The reason codes say why, and the comparison shows why the next two lost. It's step one of the cheapest route for several patients. Show route highlights a patient's path and its bottleneck. Input confidence says these are mostly scenario assumptions, not observations." |
| 1:05–1:20 | **Test assumptions**, then **Compare choices** | "Is that robust? Under 11 fixed changes to snow depth, capacity, speed and setup time, KUP-004 ranks first in 8 of 11; snow depth matters most. And because the planner is greedy, Compare choices replays the whole shift for each alternative: here none does better, and if one did, it would say so." |
| 1:20–1:55 | Phone: **Field mode**, airplane mode on, report KUP-013 → *passable*, then reconnect | "Field staff often have no signal. The app is installable and works offline. I report KUP-013 passable. It's queued on the phone, with no photo, GPS or account needed. Back online, it syncs once; a retry can't duplicate it." |
| 1:55–2:15 | Desktop: KUP-013 flagged **Needs review**; approve blocked; **Set condition (operator)…** with a reason | "The scenario said KUP-013 was blocked; the field says passable. SnowCare doesn't silently pick one. Any plan that depends on it is blocked until I set the condition, with a reason that cites the report. Now approval works." |
| 2:15–2:30 | **Approve** → **Confirm approval** → **Mark complete** → **Confirm** → re-rank | "I approve, confirm, and when the crew reports the road open I mark it complete. SnowCare moves the machine, recomputes access and re-ranks. Every decision is versioned and audited." |
| 2:30–2:45 | Strategy comparison tab → **Run**; switch language to हिन्दी for two seconds | "Against a road-class order under identical machines and assumptions, run in parallel on Step Functions, the result here is mixed: more time-critical patients on time, fewer restored in total. With two machines, SnowCare restores 6 against 3. And the whole console works in Hindi." |
| 2:45–3:00 | AWS console: Step Functions graph, DynamoDB items including an `OBS#` report | "CloudFront and S3, API Gateway and Lambda, Step Functions, and DynamoDB for state, field reports and the audit trail, in one SAM template. SnowCare: clear the road that restores critical medical access first." |

Before you record:
- [ ] Say "inspired by", not "replaying"; the geometry is not surveyed.
- [ ] Open the app once online on the phone (so the service worker installs) before turning on airplane mode. The offline path is covered by `frontend/e2e/offline-flow.cjs`; rerun it if anything changed.
- [ ] Run the comparison once beforehand so a Step Functions execution exists to show.
- [ ] If time is short, cut the sensitivity and what-if segment (1:05–1:20) first.
- [ ] `node frontend/e2e/operator-flow.cjs` against the deployed URL (`API_BASE` unset) exercises every button used above.
