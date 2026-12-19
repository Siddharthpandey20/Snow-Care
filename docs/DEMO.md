# Demo video script (≤ 3:00)

Record at 1440×900 or larger, with the deployed CloudFront URL. Rehearse once: total spoken text is about 380 words.

| Time | Screen | Say (approximately) |
|---|---|---|
| 0:00–0:20 | Title card, then the dashboard | "In January 2022, villagers in Kupwara carried a pregnant woman on a cot to reach hospital because snow had closed the road for days. Snow-clearing machines are scarce. Which road should they clear next? SnowCare helps a district control room answer that, with a human approving every step." |
| 0:20–0:45 | Point at the situation strip and the map legend | "Red dashed roads are blocked. Red dots are villages with someone who needs to reach a specific facility by a clinician-set deadline. Urgency and facility are entered by an authorised operator; SnowCare never infers them. Everything here is simulated, and the road geometry is schematic, as labelled." |
| 0:45–1:15 | Recommendation card: times, medical impact, Why | "The first recommendation is the main valley road, section one. The machine has to drive there over passable roads; it can't teleport. It shows travel, setup and clearing time from a transparent volume-over-capacity model. On its own, this clearance restores nobody, so SnowCare says honestly that it's step one of the cheapest route for four patients." |
| 1:15–1:45 | Click **Approve** → **Mark complete** → new recommendation | "I approve, and when the crew reports the road open, I mark it complete. SnowCare moves the machine, recomputes reachability and medical access, and re-ranks. Now the Budnamal village road comes first: it's on the only route that gets the critical obstetric case to the district hospital before her deadline." |
| 1:45–2:05 | Open **Override…**, show the reason field. Optionally open the history tab. | "Operators stay in charge. I can reject with a reason or override to a different road. Every decision is versioned and written to an audit trail, so a double-click can't approve twice." |
| 2:05–2:35 | Baseline comparison tab → **Run** | "Now compare with a conventional road-class priority under identical machines, shifts and assumptions. This runs on AWS Step Functions: both strategies run in parallel on the same input. With one machine the result is mixed: SnowCare reaches more time-critical patients on time, but the baseline reopens more roads overall. A control scenario shows identical results, so the comparison isn't rigged." |
| 2:35–2:55 | AWS console: Step Functions execution graph, then DynamoDB items | "It's all serverless: CloudFront and S3 for the app, API Gateway and Lambda for the API, Step Functions for the comparison, and DynamoDB for session state and the audit trail, all in one SAM template." |
| 2:55–3:00 | Back to the app | "SnowCare: clear the road that restores critical medical access first." |

Before you record:
- [ ] The article facts were verified on 2026-12-20 (see `docs/DATA.md`). Say "inspired by" rather than "replaying"; the geometry is schematic.
- [ ] Use the `kupwara-1m` scenario and press **Reset** first.
- [ ] Run the comparison once beforehand so the Step Functions execution exists to show.
- [ ] Say "simulated" at least once on screen. The amber badge stays visible throughout.
