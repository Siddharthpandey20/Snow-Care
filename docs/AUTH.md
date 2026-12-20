# Sign-in and roles (optional)

The public demo runs **without sign-in** (`AuthMode=none`, the default). Anyone with the link can use it, and every
decision in the audit history is recorded as *unauthenticated* (`actor_verified: false`). SnowCare does not pretend
otherwise.

For a deployment where decisions must be attributed to real accounts, the stack can be deployed with
`AuthMode=cognito`:

```bash
AUTH_MODE=cognito scripts/deploy.sh
```

## What `AuthMode=cognito` creates

| Piece | What it does |
|---|---|
| Cognito user pool | Accounts are created by an administrator only (no self sign-up). Usernames only, with no email or phone collected. Password policy: at least 12 characters with upper- and lower-case letters and a number. Account recovery is by an administrator only. |
| Groups `operator`, `field` | The roles. A user outside both groups can sign in but the API refuses all their requests. |
| Public app client | No client secret, because a browser cannot keep one. Flows: `USER_PASSWORD_AUTH` and refresh. Access tokens last 60 minutes and refresh tokens 12 hours. Token revocation is on, and user-existence errors are suppressed. |
| API Gateway JWT authorizer | Sits on `/api/*`. It checks the token's signature, issuer, expiry and client **before** the Lambda runs. `/health` stays public because it carries the sign-in settings the browser needs, none of which are secret. |
| Role enforcement in the API | Reads the claims API Gateway verified (`requestContext.authorizer.jwt.claims`) and applies the table below. Request headers are never used for identity. As defence in depth, the API also refuses ID tokens and tokens from another client or pool. |

With `AuthMode=none` none of this exists. The template's default stack is unchanged: an offline SAM translation of
both modes was compared resource by resource.

### Roles

| Request | `field` | `operator` |
|---|---|---|
| Read scenarios, the operation, recommendations, history, comparison, sensitivity, what-if | ✓ | ✓ |
| Submit road observations (`POST …/observations`) | ✓ | ✓ |
| Start an operation; approve, override, reject or complete an action; resolve a road's condition; machine availability; run a comparison | — | ✓ |

A field user opens the operation from the link an operator shares (`#/field?session=…`), because creating an
operation is an operator action.

## Creating accounts

```bash
POOL=$(aws cloudformation describe-stacks --stack-name snowcare --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" --output text)
aws cognito-idp admin-create-user --user-pool-id "$POOL" --username op-1 \
  --temporary-password 'Choose-a-temporary-1' --message-action SUPPRESS
aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username op-1 --group-name operator
# field staff: --group-name field
```

Give the temporary password to the person through a separate channel. They set their own password at first sign-in.
Use non-personal usernames such as `op-1` or `crew-7`: SnowCare stores the username in the audit history.

### Smoke test with sign-in on

```bash
CLIENT=$(aws cloudformation describe-stacks --stack-name snowcare --query "Stacks[0].Outputs[?OutputKey=='UserPoolClientId'].OutputValue" --output text)
aws cognito-idp admin-set-user-password --user-pool-id "$POOL" --username smoke-op --password 'A-long-test-password-1' --permanent
export SNOWCARE_TOKEN=$(aws cognito-idp initiate-auth --client-id "$CLIENT" --auth-flow USER_PASSWORD_AUTH \
  --auth-parameters USERNAME=smoke-op,PASSWORD='A-long-test-password-1' --query AuthenticationResult.AccessToken --output text)
python3 scripts/smoke.py https://<distribution>.cloudfront.net
```

Without `SNOWCARE_TOKEN`, the smoke test only checks that unauthenticated API calls are refused (HTTP 401).

## What has been verified, and what has not

| Claim | Evidence |
|---|---|
| The API applies the role table and records the verified username | `backend/tests/test_auth.py`: 13 tests. Synthetic claims are placed exactly where the Lambda adapter puts verified claims. They cover a missing identity, spoofed headers, the wrong client, pool or token type, field vs operator, no group, attribution in the audit history and CORS preflight. |
| The browser's sign-in, first-sign-in password change, token refresh, bearer header and sign-out | `frontend/src/lib/auth.test.ts` (6 tests) and `frontend/e2e/signin-ui.cjs` (13 checks, real browser and real API, Cognito answered by the test, axe-core in English and Hindi, 390 px phone). |
| The template is valid and the default stack is unchanged | `cfn-lint`, plus an offline translation with the AWS SAM translator for both modes. |
| **Not verified:** a real Cognito user pool, the real JWT authorizer, and CloudFront forwarding the `Authorization` header to the API | These need a deployment, which was not done in development. AWS documents that the `AllViewerExceptHostHeader` origin request policy, which this stack uses with caching disabled on `/api/*`, forwards `Authorization`. The first deployment with `AuthMode=cognito` must confirm it with the smoke test above. |

## Limits of this design

- **Password flow.** `USER_PASSWORD_AUTH` sends the password to Cognito over TLS. SRP, which never sends it, needs a client
  library. The hosted login page needs a callback URL, which this stack only learns after CloudFront is created.
  Either is a reasonable next step.
- **No MFA.** It can be enabled on the user pool, but the sign-in screen does not yet handle the extra step. It
  shows "a step this app does not support" rather than failing silently.
- **Tokens on the device.** Tokens are kept in `sessionStorage`, so closing the tab signs the user out. A field device
  that queued reports offline must sign in again before they sync; the queued reports are kept.
- **Audit integrity.** Signing in makes the *actor* verifiable. The audit history is still an application record
  in DynamoDB: it is not tamper-evident, and anyone with write access to the table could alter it.
- **Not production-grade security.** No penetration test, threat model review or operational procedures (account
  lifecycle, incident response) exist. This is a working role model for a pilot, not a certification.
