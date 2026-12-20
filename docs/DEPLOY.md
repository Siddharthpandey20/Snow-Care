# Deploying SnowCare to AWS

Expected time: about 10 minutes, plus about 5 minutes for CloudFront to propagate on the first deploy.

## 1. Prerequisites

- AWS CLI v2, configured: `aws configure` or `aws sso login`. Check with `aws sts get-caller-identity`.
- Python 3.11+ with `pip`, and Node.js 20+ with `npm`.
- Bash. On Windows, use WSL or Git Bash.

The deploying identity needs to create CloudFormation stacks with IAM roles, Lambda, API Gateway, Step Functions, DynamoDB, S3, CloudFront and CloudWatch Logs. For a personal hackathon account, an administrator profile is simplest. The **runtime** roles the stack creates are least-privilege:

| Role | Permissions |
|---|---|
| API function | CRUD on the session table, read on the assets bucket, `states:StartSyncExecution` on the comparison state machine |
| Workflow function | Logs and X-Ray only |
| State machine | Invoke the workflow function, plus log delivery |

## 2. Deploy

```bash
git clone <this repo> && cd SNOWCARE
scripts/deploy.sh
```

Optional settings:

```bash
STACK_NAME=snowcare-demo AWS_REGION=us-east-1 scripts/deploy.sh
CORS_ORIGINS=https://example.com scripts/deploy.sh   # restrict direct API calls (web app is same-origin)
```

The script:
1. Builds the Lambda package with Linux wheels.
2. Creates a private artifact bucket.
3. Runs `cloudformation package/deploy` on `infra/template.yaml`.
4. Uploads the scenarios to the assets bucket.
5. Builds the web app and syncs it to S3.
6. Invalidates CloudFront.

It prints the `WebsiteUrl`.

## 3. Smoke test

```bash
python3 scripts/smoke.py https://dxxxxxxxx.cloudfront.net
```

Every line should read `PASS`, and the comparison line should read `runner=step-functions`. That proves the Step Functions path is live. The smoke test also checks that field reports are stored once in DynamoDB (a retry returns `duplicate`) and that API errors come back as JSON through CloudFront. The gzip line says either `gzip` or `not compressed on this path`. Either way the line passes and the app works; the second only means CloudFront did not pass `Accept-Encoding` to the API, so operation reads are larger on slow links. Worth noting, not worth blocking a submission.

## 4. Show AWS in the demo

| Where | What to show |
|---|---|
| Step Functions console → state machine `ComparisonStateMachine…` → Executions → open the latest one | Parallel `RoadClassBaseline ‖ SnowCarePlanner ‖ GreedyReference` → `Compare`. Express executions appear under *Logs*, because logging is enabled. |
| DynamoDB console → table → Explore items | `SESSION#…` items: `STATE`, one `EVENT#…` per decision, and one `OBS#…` per field report |
| CloudFront | The distribution serving both the site and `/api` |
| Lambda | The two functions. Use *Monitor* for invocations. |

## 5. Cost

Everything is serverless and pay-per-use. A hackathon demo should cost a few cents to a few dollars, mostly CloudFront and requests. DynamoDB items expire after 7 days (TTL); point-in-time recovery is on (billed by table size, negligible here). Lambda and Step Functions log groups keep 14 days. API Gateway throttles at 20 requests/s (burst 50). The API function has 1769 MB, which is one full vCPU. The on-demand sensitivity check is CPU-bound (about 7.5 s on one local core for the mapped network), and at the 1024 MB default (about 0.6 vCPU) it would approach the 30 s API limit. Lambda bills memory × time, so a CPU-bound request costs about the same either way. Lower `MemorySize` in `infra/template.yaml` if you prefer.

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| `aws: command not found` | Install AWS CLI v2. |
| `pip ... --platform` fails | Upgrade pip: `python3 -m pip install -U pip`. |
| Stack fails on `WebDistribution` | Retry. CloudFront occasionally throttles new distributions on new accounts. Check that the account can create CloudFront distributions. |
| `ROLLBACK_COMPLETE` (first deploy failed) | `deploy.sh` stops and prints the delete command. Read the failure reason in the CloudFormation console *Events* tab, delete the stack, fix, re-run. |
| Web app shows an API error right after the first deploy | Wait a few minutes for CloudFront, then hard refresh. |
| `/health` works but `simulate` returns `workflow_failed` | Open the Step Functions execution logs. The Lambda error is in the failed task's output. |
| You need to change scenarios without redeploying | Upload JSON to `s3://<AssetsBucketName>/scenarios/`. Invalid files are logged and skipped, and the bundled scenarios keep working. New Lambda containers pick up the change. |

## 7. Clean up

```bash
scripts/destroy.sh
aws s3 rb s3://snowcare-artifacts-<account>-<region> --force   # optional: artifact bucket
```
