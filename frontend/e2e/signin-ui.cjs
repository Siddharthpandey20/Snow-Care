/* Optional sign-in screen (AuthMode=cognito), in a real browser against the real API.
 *
 *   node e2e/signin-ui.cjs [http://localhost:4173]
 *
 * The public demo runs without sign-in, and CI has no Cognito user pool. So this flow makes /health report
 * cognito mode and answers the browser's calls to Cognito with Playwright, while every /api request still goes
 * to the real API (which in its default mode ignores the token). It tests SnowCare's sign-in screens, the
 * first-sign-in password change, the role shown, that API requests carry the bearer token, sign-out and token
 * revocation, plus axe-core and phone layout in both languages. It does NOT test Cognito, the JWT authorizer
 * or role enforcement; backend/tests/test_auth.py covers enforcement with synthetic verified claims.
 */
const { chromium } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4173";
const AXE = require.resolve("axe-core/axe.min.js");
const COGNITO = "https://cognito-idp.ap-south-1.amazonaws.com/";
let step = 0;
function check(cond, msg) {
  step += 1;
  if (!cond) throw new Error(`check ${step} failed: ${msg}`);
  console.log(`  ok ${step} - ${msg}`);
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const ACCESS = `${b64({ alg: "none" })}.${b64({ username: "op-e2e", "cognito:groups": ["operator"], token_use: "access", client_id: "e2e-client" })}.sig`;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "content-type": "application/x-amz-json-1.1" };

async function axe(page) {
  await page.addScriptTag({ path: AXE });
  const r = await page.evaluate(async () =>
    // eslint-disable-next-line no-undef
    axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }));
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  for (const v of bad) console.log(`     ${v.impact}: ${v.id} - ${v.help} ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(", ")}`);
  return bad;
}

async function setup(context, cognitoCalls, apiAuth) {
  await context.route("**/health", (route) =>
    route.fulfill({ json: { status: "ok", auth: { mode: "cognito", region: "ap-south-1", client_id: "e2e-client" } } }));
  await context.route(COGNITO, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 200, headers: CORS });
    const target = req.headers()["x-amz-target"].split(".").pop();
    const body = JSON.parse(req.postData() || "{}");
    cognitoCalls.push({ target, body });
    const reply = (status, json) => route.fulfill({ status, headers: CORS, body: JSON.stringify(json) });
    if (target === "InitiateAuth" && body.AuthParameters.PASSWORD === "Temp-pass-1234")
      return reply(200, { ChallengeName: "NEW_PASSWORD_REQUIRED", Session: "challenge-session" });
    if (target === "InitiateAuth") return reply(400, { __type: "NotAuthorizedException", message: "Incorrect username or password." });
    if (target === "RespondToAuthChallenge")
      return reply(200, { AuthenticationResult: { AccessToken: ACCESS, RefreshToken: "refresh-1", ExpiresIn: 3600, TokenType: "Bearer" } });
    if (target === "RevokeToken") return reply(200, {});
    return reply(400, { __type: "UnsupportedOperation" });
  });
  context.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/")) apiAuth.push(r.headers().authorization || null); });
}

(async () => {
  const browser = await chromium.launch();
  try {
    console.log("Sign-in (English, desktop)");
    const cognitoCalls = [];
    const apiAuth = [];
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await setup(context, cognitoCalls, apiAuth);
    const page = await context.newPage();
    await page.goto(`${BASE}/#/console`);
    await page.getByRole("heading", { name: "Sign in to SnowCare" }).waitFor();
    check(apiAuth.length === 0, "no API request is made before signing in");
    check((await axe(page)).length === 0, "axe: no serious or critical violations on the sign-in screen");

    await page.getByLabel("Username", { exact: true }).fill("op-e2e");
    await page.getByLabel("Password", { exact: true }).fill("wrong-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("alert").filter({ hasText: "Username or password is incorrect." }).waitFor();
    check(cognitoCalls[0].body.AuthFlow === "USER_PASSWORD_AUTH" && cognitoCalls[0].body.ClientId === "e2e-client",
      "a wrong password is refused with a message that does not reveal whether the user exists");

    await page.getByLabel("Password", { exact: true }).fill("Temp-pass-1234");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { name: "Choose a new password" }).waitFor();
    check(true, "an administrator-created account must choose a new password on first sign-in");
    await page.getByLabel("New password", { exact: true }).fill("A-much-longer-password-9");
    await page.getByRole("button", { name: "Save password and sign in" }).click();
    await page.getByTestId("sim-clock").waitFor({ timeout: 20000 });
    const challenge = cognitoCalls.find((c) => c.target === "RespondToAuthChallenge");
    check(challenge && challenge.body.Session === "challenge-session" && challenge.body.ChallengeResponses.USERNAME === "op-e2e",
      "the new password answers Cognito's challenge");
    const badge = await page.getByTestId("account").innerText();
    check(/op-e2e/.test(badge) && /Operator/.test(badge), `the top bar shows the signed-in user and role (${badge.replace(/\s+/g, " ")})`);
    await page.waitForLoadState("networkidle");
    check(apiAuth.length > 0 && apiAuth.every((a) => a === `Bearer ${ACCESS}`), `every API request carried the access token (${apiAuth.length} requests)`);
    const stored = await page.evaluate(() => [sessionStorage.getItem("snowcare.auth") !== null, localStorage.getItem("snowcare.auth")]);
    check(stored[0] && stored[1] === null, "tokens are kept in sessionStorage, not localStorage");

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("heading", { name: "Sign in to SnowCare" }).waitFor();
    check(cognitoCalls.some((c) => c.target === "RevokeToken" && c.body.Token === "refresh-1"), "signing out revokes the refresh token");
    check(await page.evaluate(() => sessionStorage.getItem("snowcare.auth") === null), "signing out removes the tokens from the device");
    await context.close();

    console.log("Sign-in (Hindi, 390 px phone)");
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await setup(phone, [], []);
    const p2 = await phone.newPage();
    await p2.addInitScript(() => localStorage.setItem("snowcare.lang", "hi"));
    await p2.goto(`${BASE}/#/field`);
    await p2.getByRole("heading", { name: "SnowCare में साइन इन करें" }).waitFor();
    check(await p2.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal overflow at 390 px in Hindi");
    check((await axe(p2)).length === 0, "axe: no serious or critical violations on the Hindi sign-in screen");
    await phone.close();

    console.log("Public demo is unchanged");
    const demo = await browser.newContext();
    const p3 = await demo.newPage();
    await p3.goto(`${BASE}/#/console`);
    await p3.getByTestId("sim-clock").waitFor({ timeout: 20000 });
    check(await p3.getByTestId("account").count() === 0, "without sign-in configured the console opens directly and shows no account");
    await demo.close();
    console.log(`PASS (${step} checks)`);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
