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

| Create or withdraw a field link (`POST …/field-links`, `…/field-links/<id>/revoke`) | — | ✓ |

Field staff with an account open an operation from its console link (`#/field?session=…`), because creating an
operation is an operator action. Crews without an account use a **field link** (below).

## Field links (share with a field crew)

An operator chooses **Share with field crew** in the console. SnowCare creates a link and a QR code for the
operation that is open, labelled with a crew code and valid for 4 to 72 hours. A crew member scans the code with
a phone camera; no account is needed. Implementation: `backend/src/snowcare/domain/sharing.py`.

The operator can also attach up to 20 roads for the crew to check. The console suggests the recommended road, its
alternatives and roads whose condition is in doubt. The phone lists them first under *Your roads*. This is guidance,
not a restriction: the crew can report any road of the operation, and unknown road IDs are refused when the link is
created. The audit entry for the link records the roads.

| Property | How |
|---|---|
| **One operation only** | The key is checked against the links stored inside the operation named in the request. A key for one operation never opens another (`test_field_links.py`). |
| **Two things only** | `GET /api/field/<operation>` (the road picture) and `POST /api/field/<operation>/observations`. Every other route still needs sign-in in `AuthMode=cognito`; a field key is not accepted as a bearer token. |
| **No medical information** | The field view leaves out medical requirements, patient access, decisions, the audit history, other links, the reasons operators gave when setting a road's condition, and the free-text notes of field reports (a note is whatever someone typed; the form asks for no names, but cannot enforce it). The crew still sees each road's reported condition, depth and hazards. Village and facility names, which are on public maps, are kept. |
| **Key secrecy** | 32 random bytes (`secrets.token_urlsafe`). Only a SHA-256 hash is stored, so a copy of the table does not yield a working link, and the console cannot show a link again: a lost link is replaced, not recovered. The key travels in the URL fragment, which browsers never send to a server, and then in the `x-snowcare-field-key` header, never in a query string, so it does not appear in CloudFront or API Gateway access logs. The phone removes it from the address bar on arrival. The QR code is drawn in the browser (`qrcode-generator`, MIT); the link is never sent to a QR service. |
| **Expiry and withdrawal** | Every link expires. An operator can withdraw a link at any time; neither can be undone. Creating or withdrawing a link is an audited event that changes the operation version, so two concurrent changes cannot silently overwrite each other (a withdrawal can never be lost to a simultaneous create). At most 20 active links per operation. |
| **Refusals** | Missing, malformed, wrong, expired and withdrawn keys, and unknown operations, all answer HTTP 401 with the same shape, so the routes cannot be used to discover operations. The phone shows why (expired, withdrawn, not valid) in English or Hindi. |
| **Offline** | The key is kept on the phone (localStorage) so the page reopens and reports sync after a reload with no signal. Reports filed after a refusal stay on the phone, pending; they are never sent another way. They go out once a new link for the same operation is opened. Each stored report records the link it arrived through, and the console shows how many reports each link has delivered. |

With `AuthMode=cognito`, API Gateway sends `/api/field/{proxy+}` to the Lambda without the JWT authorizer
(the key is the credential there); `/api/{proxy+}` keeps it.

**Limits.** With `AuthMode=none` (the public demo) the whole API is open to anyone, so a field link there is the
restricted view and the convenience of a QR code, not a security boundary: it becomes one with
`AuthMode=cognito`. A link is a bearer credential: anyone holding it can file reports until it expires or is
withdrawn, which is why it expires, why it is labelled per crew and why reports are evidence for an operator to
review rather than commands. There is no per-link rate limit beyond API Gateway's stage throttling.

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
