# SnowCare: clear the road that restores critical medical access first

In January 2022, with the Chowkibal–Budnamal road in Kupwara snowbound for five days, villagers carried a woman in labour on a cot through three feet of snow to reach hospital. District control rooms have few snow-clearance machines and long road-priority lists. A low-class village road can still be a patient's only route to care, and that route may need several blocked segments cleared in order.

SnowCare is decision support for the control-room operator. It shows patients cut off from their clinician-assigned facility and recommends the next road segment to clear. The recommendation counts only roads a machine can actually reach, and only patients whose full route to the facility it opens. Each one explains the machine, the travel and clearing time with a range, the patients helped and their deadlines, and why the alternatives lost. A person approves, rejects or overrides it, with a reason. Field crews report road conditions and hazards from a phone with no signal: reports queue offline and sync exactly once, and a report that contradicts the plan blocks approval until an operator decides. Available in English and Hindi.

AWS: the web app runs on AWS Amplify Hosting, and API Gateway invokes a Lambda function running the FastAPI planner. DynamoDB stores operations, field reports and the audit trail in version-checked transactions. Step Functions runs the strategy comparison as three parallel Lambda tasks on identical input. S3 holds the scenarios, and road geometry comes from Overture Maps on AWS Open Data. Everything is defined in one SAM template.

Evidence: 256 mapped road links (237 km) around Kupwara. With the same two machines, the road-class order reconnects 0 of 11 patients and SnowCare reconnects 6. Patients, snow and machines are scenario inputs. 321 backend tests, 108 frontend tests and 177 browser checks run in CI.

Built with Claude Code (Anthropic). Data: © OpenStreetMap contributors (ODbL), Overture Maps, Copernicus DEM.
