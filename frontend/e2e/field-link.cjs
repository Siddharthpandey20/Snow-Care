/* End-to-end test of sharing an operation with a field crew (Playwright, real browser, real API).
 *
 * Prerequisites as for the other flows: the API on :8000 and `npx vite preview --port 4173`. Then:
 *
 *   node e2e/field-link.cjs [http://localhost:4173]
 *
 * Path: operator creates a link for the open operation -> QR code and link shown once -> a phone (separate
 * browser profile) opens the link -> key removed from the address bar -> road-only view, no medical data, no
 * console navigation -> report filed offline is queued and synced through the link's route when back online ->
 * the operator sees the report counted against the link -> the operator withdraws the link -> the phone is told
 * so on reload, and a report filed afterwards stays pending on the phone (not sent another way) -> a new link for
 * the same operation sends it -> the same flow in Hindi shows the refusal in Hindi. Exits non-zero on failure.
 */
const { chromium, devices } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4173";
const AXE = require.resolve("axe-core/axe.min.js");
const path = require("path");
const KUP1M = require(path.resolve(__dirname, "../../backend/src/snowcare/data/scenarios/kupwara-1m.json"));
const K013 = KUP1M.segments.find((s) => s.id === "KUP-013").geometry;
const ON_K013 = K013[Math.floor(K013.length / 2)]; // [lon, lat] on the Upper hamlet track
let step = 0;
function check(cond, msg) {
  step += 1;
  if (!cond) throw new Error(`check ${step} failed: ${msg}`);
  console.log(`  ok ${step} - ${msg}`);
}

async function serverObservations(sid) {
  const r = await fetch(`${BASE}/api/sessions/${sid}/observations`);
  return (await r.json()).observations;
}

/** axe-core with the WCAG 2 A/AA rule sets: serious or critical violations only. */
async function axe(page) {
  await page.addScriptTag({ path: AXE });
  const res = await page.evaluate(() =>
    axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }));
  return res.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.length}`);
}

async function createLink(page, label, scan = false, roads = []) {
  await page.getByTestId("share-open").click();
  if (scan) check(/it is not a sign-in[\s\S]*without sign-in/.test(await page.getByTestId("share-boundary").innerText()),
    "share dialog says a link is not a sign-in and that this deployment has none");
  await page.getByTestId("share-label").fill(label);
  await page.getByTestId("share-hours").selectOption("8");
  for (const id of roads) await page.getByTestId("share-road-add").selectOption(id);
  await page.getByTestId("share-create").click();
  await page.getByTestId("share-qr").waitFor();
  const url = await page.getByTestId("share-url").inputValue();
  if (scan) {
    const bad = await axe(page);
    check(bad.length === 0, `axe: share dialog has no serious/critical violations (${bad.join(", ") || "none"})`);
  }
  await page.getByRole("button", { name: "Done" }).click();
  return url;
}

async function fileReport(phone, segment) {
  await phone.getByLabel("Road segment").selectOption(segment);
  await phone.getByLabel("Passable", { exact: true }).check();
  await phone.getByRole("button", { name: "Save report" }).click();
}

(async () => {
  const browser = await chromium.launch();
  const opCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const op = await opCtx.newPage();
  const phoneCtx = await browser.newContext({ ...devices["Pixel 7"], geolocation: { longitude: ON_K013[0], latitude: ON_K013[1] }, permissions: ["geolocation"] });
  const phone = await phoneCtx.newPage();
  const errors = [];
  op.on("pageerror", (e) => errors.push(`operator: ${e.message}`));
  phone.on("pageerror", (e) => errors.push(`phone: ${e.message}`));
  const phoneRequests = [];
  phone.on("request", (r) => { if (r.url().includes("/api/")) phoneRequests.push({ path: new URL(r.url()).pathname + new URL(r.url()).search, headers: r.headers() }); });
  try {
    // 1. Operator opens an operation and creates a link.
    await op.goto(`${BASE}/?scenario=kupwara-1m#/console`);
    await op.getByText("Next recommended clearance").waitFor();
    const sid = await op.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
    const url = await createLink(op, "Crew 7", true, ["KUP-012", "KUP-013"]);
    const u = new URL(url);
    check(u.search === "" && /^#\/field\?op=[0-9a-f]{16}&k=[0-9a-f]{8}\.[A-Za-z0-9_-]{43}$/.test(u.hash), "link carries the operation and key in the fragment only");
    check(u.hash.includes(`op=${sid}`), "link is for the operation open in the console");

    // 2. The phone opens the link.
    await phone.goto(url);
    await phone.getByTestId("link-banner").waitFor();
    check(!phone.url().includes("k="), "key removed from the phone's address bar");
    check((await phone.getByTestId("link-banner").innerText()).includes("Crew 7"), "phone shows which link it was opened from");
    const assigned = await phone.getByTestId("assigned-roads").locator("li .seg").allInnerTexts();
    check(assigned.join(",") === "KUP-012,KUP-013", `phone lists the roads the control room assigned, first (${assigned.join(",")})`);
    check(phoneRequests.every((r) => r.path.startsWith("/api/field/")), `phone used only field-link routes (${[...new Set(phoneRequests.map((r) => r.path))].join(", ")})`);
    check(phoneRequests.every((r) => !r.path.includes("k=") && r.headers["x-snowcare-field-key"]), "key sent in a header, never in a URL");
    const body = await phone.innerText("body");
    check(!/\bP-0\d|Critical|Dialysis|obstetric/i.test(body), "no medical requirements on the phone");
    check((await phone.getByRole("navigation").count()) === 0, "no console navigation in link mode");
    const badPhone = await axe(phone);
    check(badPhone.length === 0, `axe: phone link view has no serious/critical violations (${badPhone.join(", ") || "none"})`);

    // "Roads near me" uses the phone's position (offline-capable) and sends nothing.
    const beforeNear = phoneRequests.length;
    await phone.getByRole("button", { name: "Roads near me" }).click();
    const nearList = phone.getByRole("list", { name: "Roads near me" });
    await nearList.waitFor();
    check(/^KUP-013/.test(await nearList.getByRole("button").first().innerText()), "roads near me lists the road the crew is standing on first");
    await nearList.getByRole("button").first().click();
    check(await phone.getByLabel("Road segment").inputValue() === "KUP-013", "choosing a nearby road fills in the form");
    check(phoneRequests.length === beforeNear, "finding nearby roads makes no network request");

    // 3. The phone says when it is safe to lose signal; then signal goes AND the page is reloaded (a crew
    // reopening the link from the home screen out of coverage). The page, the operation and the assigned
    // roads must still be there, from this phone's own copy, and a report filed then is queued and synced.
    await phone.locator('[data-testid="offline-ready"][data-state="ready"]').waitFor({ timeout: 20000 });
    check(/Ready to work without signal/.test(await phone.getByTestId("offline-ready").innerText()), "phone says it is ready to work without signal");
    check(!(await phone.evaluate(() => performance.getEntriesByType("resource").some((e) => /maplibre/.test(e.name)))),
      "the map library is not downloaded by the field page until the map is asked for");
    await phoneCtx.setOffline(true);
    await phone.reload();
    await phone.getByTestId("offline-banner").waitFor();
    check(/saved on this phone and sent automatically/.test(await phone.getByTestId("offline-banner").innerText()),
      "offline banner on the phone speaks to the crew (no approvals or planning)");
    check((await phone.getByTestId("assigned-roads").locator("li .seg").allInnerTexts()).join(",") === "KUP-012,KUP-013",
      "after an offline reload the operation and the assigned roads are still shown");
    await fileReport(phone, "KUP-013");
    await phone.getByTestId("pending-count").getByText("1 pending").waitFor();
    check((await serverObservations(sid)).length === 0, "nothing reaches the server while offline");
    check(await phone.getByTestId("report-state").first().getAttribute("data-state") === "on_phone"
      && /saved on this phone/i.test(await phone.getByTestId("receipt-title").innerText()),
      "offline report is shown as saved on this phone, to be sent when there is signal");
    check(await phone.getByTestId("receipt").getAttribute("data-state") === "on_phone"
      && /Saved on this phone/.test(await phone.getByTestId("receipt-title").innerText())
      && await phone.getByTestId("receipt-steps").locator("li[data-mark=done]").count() === 1,
      "after saving, the form gives way to one large status: saved on this phone, not yet sent");
    await phoneCtx.setOffline(false);
    let obs = [];
    for (let i = 0; i < 40 && obs.length === 0; i++) { await phone.waitForTimeout(250); obs = await serverObservations(sid); }
    check(obs.length === 1 && obs[0].field_link_id, "report synced once and attributed to the link");
    await phone.getByText("1 sent").waitFor();
    // KUP-013 is blocked in the scenario, so "passable" contradicts the plan: received, and an operator must decide.
    await phone.locator("[data-testid=report-state][data-state=review]").first().waitFor();
    await phone.locator("[data-testid=receipt][data-state=review]").waitFor();
    check(/Received · control room will decide/.test(await phone.getByTestId("receipt-title").innerText())
      && await phone.getByTestId("report-summary").count() === 0,
      "synced report is shown as received, with the control room still to decide (once, not twice)");
    check(await phone.getByTestId("receipt-steps").locator("li[data-mark=done]").count() === 3,
      "the same status follows the report to the control room without the worker doing anything");
    {
      const bad = await axe(phone);
      check(bad.length === 0, `axe: report status on the phone has no serious/critical violations (${bad.join(", ") || "none"})`);
    }
    await phone.getByTestId("report-another").click();
    check(await phone.getByLabel("Road segment").inputValue() === "" && await phone.getByTestId("receipt").count() === 0,
      "'Report another road' brings back an empty form");

    // 4. The operator sees it, then withdraws the link.
    await op.reload();
    await op.getByText("Next recommended clearance").waitFor();
    await op.getByTestId("share-open").click();
    const row = op.getByTestId("share-list").locator("li").first();
    check((await row.innerText()).includes("1 report"), "operator sees the report counted against the link");
    op.once("dialog", (d) => d.accept());
    await row.getByRole("button", { name: /Withdraw/ }).click();
    await row.getByText("Withdrawn").waitFor();
    await op.getByRole("button", { name: "Done" }).click();
    const hist = await (await fetch(`${BASE}/api/sessions/${sid}/history`)).json();
    check(hist.history.map((h) => h.type).join(",").includes("field_link_created,field_link_revoked"), "audit history records creating and withdrawing the link");

    // 5. The phone is told, and a later report stays on the phone.
    await phone.reload();
    await phone.getByTestId("link-refused").waitFor();
    check((await phone.getByTestId("link-refused").innerText()).includes("withdrawn"), "phone says the link was withdrawn");
    check((await phone.getByTestId("offline-banner").count()) === 0, "a refusal is not reported as being offline");
    const before = phoneRequests.length;
    await fileReport(phone, "KUP-012");
    await phone.getByTestId("pending-count").getByText("1 pending").waitFor();
    await phone.waitForTimeout(1000);
    check((await serverObservations(sid)).length === 1, "report after withdrawal is not accepted");
    check(await phone.locator("[data-testid=report-state][data-state=link_refused]").count() === 1
      && await phone.getByTestId("report-summary").getAttribute("data-tone") === "critical"
      && /new link/.test(await phone.getByTestId("report-summary").innerText()),
      "unsent report says the link is not valid and how to recover, not 'offline'");
    check(phoneRequests.slice(before).every((r) => r.path.startsWith("/api/field/")), "the phone did not try another route");

    // 6. A new link for the same operation sends the kept report.
    const url2 = await createLink(op, "Crew 7b");
    await phone.goto(url2);
    await phone.getByTestId("link-banner").waitFor();
    obs = await serverObservations(sid);
    for (let i = 0; i < 40 && obs.length < 2; i++) { await phone.waitForTimeout(250); obs = await serverObservations(sid); }
    check(obs.length === 2, "kept report sent once a valid link is opened");
    const linkIds = new Set(obs.map((o) => o.field_link_id));
    check(linkIds.size === 2, "each report attributed to the link it arrived through");

    // 7. Hindi: the refusal is shown in Hindi.
    await op.getByTestId("share-open").click();
    op.once("dialog", (d) => d.accept());
    await op.getByTestId("share-list").locator("li").first().getByRole("button", { name: /Withdraw/ }).click();
    await op.getByTestId("share-list").locator("li").first().getByText("Withdrawn").waitFor();
    await phone.evaluate(() => localStorage.setItem("snowcare.lang", "hi"));
    await phone.reload();
    await phone.getByTestId("link-refused").waitFor();
    check(/वापस ले लिया/.test(await phone.getByTestId("link-refused").innerText()), "refusal shown in Hindi");
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check(!overflow, "no horizontal overflow on the phone in Hindi");

    check(errors.length === 0, `no page errors (${errors.join("; ") || "none"})`);
    console.log("FIELD LINK FLOW: PASS");
  } catch (e) {
    console.error(String(e));
    await phone.screenshot({ path: "e2e-failure-phone.png" }).catch(() => undefined);
    await op.screenshot({ path: "e2e-failure.png" }).catch(() => undefined);
    console.log("FIELD LINK FLOW: FAIL");
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
