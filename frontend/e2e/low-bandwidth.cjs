/* End-to-end test of the field page on a poor connection (Playwright, real browser, real API).
 *
 * Prerequisites as for the other flows: the API on :8000 and `npx vite preview --port 4173`. Then:
 *
 *   node e2e/low-bandwidth.cjs [http://localhost:4173]
 *
 * The service worker is blocked here so every request is visible to the test and can be delayed or failed.
 * (offline-flow.cjs and field-link.cjs cover the service worker itself.)
 *
 * Path: a phone opens a field link -> what it downloads stays within a budget and excludes the map and chart
 * libraries -> the map cannot be downloaded: the page explains it, the road list still works, and the map
 * loads on retry -> the operation is reopened on a slow connection: this phone's saved copy is shown within
 * seconds, labelled as such, and replaced when the live copy arrives -> the server never answers: after the
 * time limit the page says so (not "offline"), keeps the saved copy, and recovers on retry -> a report saved
 * while the server does not answer is kept and sent once -> the console without its map still shows the
 * recommendation. Exits non-zero on the first failed check.
 */
const { chromium, devices } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4173";
let step = 0;
function check(cond, msg) {
  step += 1;
  if (!cond) throw new Error(`check ${step} failed: ${msg}`);
  console.log(`  ok ${step} - ${msg}`);
}

// The field page's own code (entry, React, the operations page, the queue), uncompressed. Today about
// 480 KB; the map library alone is 800 KB. A budget, not a target: raise it only for a reason.
const FIELD_JS_BUDGET = 560 * 1024;

async function post(path, body) {
  const r = await fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

(async () => {
  const sid = (await post("/api/scenarios/kupwara-mapped/sessions", {})).id;
  const made = await post(`/api/sessions/${sid}/field-links`, { label: "Crew 3", hours: 8, segments: ["KM-017"] });
  const url = `${BASE}/#/field?op=${sid}&k=${made.token}`;

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block" });
  const phone = await ctx.newPage();
  const errors = [];
  phone.on("pageerror", (e) => errors.push(e.message));
  const scripts = [];
  phone.on("response", async (r) => {
    if (r.request().resourceType() !== "script") return;
    const body = await r.body().catch(() => Buffer.alloc(0));
    scripts.push({ name: new URL(r.url()).pathname, bytes: body.length });
  });
  try {
    // 1. What the field page downloads.
    let blockMap = true;
    await phone.route(/\/assets\/(MapView|maplibre)-/, (route) => (blockMap ? route.abort("internetdisconnected") : route.continue()));
    await phone.goto(url);
    await phone.getByTestId("link-banner").waitFor();
    await phone.waitForLoadState("networkidle");
    const js = scripts.reduce((a, s) => a + s.bytes, 0);
    check(!scripts.some((s) => /maplibre|MapView|charts|ComparisonView|Report-/.test(s.name)),
      `field page loads no map, chart, comparison or report code (${scripts.map((s) => s.name.replace("/assets/", "")).join(", ")})`);
    check(js > 0 && js <= FIELD_JS_BUDGET, `field page JavaScript within budget: ${Math.round(js / 1024)} KB of ${FIELD_JS_BUDGET / 1024} KB`);

    // 2. The map cannot be downloaded: explained, the road list still works, the map loads on retry.
    await phone.getByRole("button", { name: "Pick road on map" }).click();
    await phone.getByTestId("map-unavailable").waitFor();
    check(/Choose the road from the list below/.test(await phone.getByTestId("map-unavailable").innerText()),
      "a map that cannot load says why and what to do instead");
    await phone.getByLabel("Road segment").selectOption("KM-017");
    check(await phone.getByLabel("Road segment").inputValue() === "KM-017", "the road list works without the map");
    blockMap = false;
    await phone.getByTestId("map-unavailable").getByRole("button", { name: "Retry" }).click();
    await phone.getByRole("region", { name: "Operational road map" }).waitFor({ timeout: 20000 });
    check(true, "the map loads on retry once it can be downloaded");
    await phone.getByRole("button", { name: "Hide map" }).click();

    // 3. Reopened on a slow connection: the saved copy first, then the live one.
    let release;
    const released = new Promise((r) => (release = r));
    await phone.route(`**/api/field/${sid}`, async (route) => { await released; await route.continue(); });
    const t0 = Date.now();
    await phone.reload();
    await phone.getByTestId("offline-banner").waitFor({ timeout: 6000 });
    const shownAfter = Date.now() - t0;
    const slow = await phone.getByTestId("offline-banner").innerText();
    check(/^Slow connection\./.test(slow) && /saved on this device/.test(slow) && /You can still report/.test(slow),
      `slow connection: this phone's saved copy shown after ${shownAfter} ms, labelled, reporting possible`);
    check(await phone.getByTestId("assigned-roads").count() === 1, "the saved copy includes the assigned roads");
    check(await phone.getByTestId("offline-retry").count() === 0, "no retry button while the live copy is still on its way");
    release();
    await phone.getByTestId("offline-banner").waitFor({ state: "detached", timeout: 10000 });
    check(true, "the live copy replaces the saved one when it arrives");
    await phone.unroute(`**/api/field/${sid}`);

    // 4. The server never answers: after the time limit the page says so and recovers on retry.
    await phone.route(`**/api/field/${sid}**`, () => { /* never answered */ });
    await phone.reload();
    await phone.getByTestId("offline-banner").waitFor({ timeout: 6000 });
    await phone.getByText("No answer from the server.").waitFor({ timeout: 30000 });
    const noAnswer = await phone.getByTestId("offline-banner").innerText();
    check(!/^Offline/.test(noAnswer) && await phone.getByTestId("net-status").innerText().then((s) => s.trim() === "Online"),
      "a server that does not answer is not reported as the phone being offline");
    // A report saved now stays on the phone and is sent once, when the server answers again.
    await phone.getByLabel("Road segment").selectOption("KM-017");
    await phone.getByLabel("Passable", { exact: true }).check();
    await phone.getByRole("button", { name: "Save report" }).click();
    await phone.getByTestId("pending-count").getByText("1 pending").waitFor({ timeout: 40000 });
    check(true, "a report saved while the server does not answer is kept on the phone");
    await phone.unroute(`**/api/field/${sid}**`);
    await phone.getByTestId("offline-retry").click();
    await phone.getByTestId("offline-banner").waitFor({ state: "detached", timeout: 15000 });
    await phone.getByTestId("pending-count").getByText("0 pending").waitFor({ timeout: 40000 });
    const obs = (await (await fetch(`${BASE}/api/sessions/${sid}/observations`)).json()).observations;
    check(obs.length === 1, `the kept report reached the server exactly once (${obs.length})`);

    // 5. The console without its map still shows the recommendation.
    const opCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
    const op = await opCtx.newPage();
    op.on("pageerror", (e) => errors.push(`console: ${e.message}`));
    await op.route(/\/assets\/(MapView|maplibre)-/, (route) => route.abort("internetdisconnected"));
    await op.goto(`${BASE}/?scenario=kupwara-1m#/console`);
    await op.getByText("Next recommended clearance").waitFor();
    await op.getByTestId("map-unavailable").waitFor();
    check(/do not need the map/.test(await op.getByTestId("map-unavailable").innerText()), "console explains a missing map; the recommendation is still shown");

    check(errors.length === 0, `no page errors (${errors.join("; ") || "none"})`);
    console.log("LOW BANDWIDTH: PASS");
  } catch (e) {
    console.error(e.message);
    console.error("LOW BANDWIDTH: FAIL");
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
