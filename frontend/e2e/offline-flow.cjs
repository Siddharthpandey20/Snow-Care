/* End-to-end offline-to-online test (Playwright, real browser, real API).
 *
 * Prerequisites: the API on :8000 (uvicorn) and the production build served by
 * `npx vite preview --port 4173` (which proxies /api to :8000). Then:
 *
 *   node e2e/offline-flow.cjs [http://localhost:4173]
 *
 * Path: load scenario -> service worker caches the app -> disconnect -> reload
 * offline -> submit a road report -> reload offline (report survives) -> reconnect
 * -> automatic sync -> forced retry creates no duplicate -> operator resolves the
 * report -> recommendations recalculate -> approve -> complete -> verify the
 * restored route on the map -> a report for a vanished operation is kept and only
 * re-sent when asked. Exits non-zero on the first failed check.
 */
const { chromium } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4173";
const API = process.env.API_BASE || BASE; // same origin through the preview proxy
let step = 0;
function check(cond, msg) {
  step += 1;
  if (!cond) throw new Error(`check ${step} failed: ${msg}`);
  console.log(`  ok ${step} - ${msg}`);
}

async function serverObservations(sid) {
  const r = await fetch(`${API}/api/sessions/${sid}/observations`);
  return (await r.json()).observations;
}

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    // 1. Load online; let the service worker install and take control.
    await page.goto(`${BASE}/?scenario=kupwara-1m`);
    await page.getByText("Next recommended clearance").waitFor();
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    // The worker caches the core first and the map library afterwards; wait until it reports both stored.
    const stored = await page.evaluate(() => new Promise((resolve) => {
      const sw = navigator.serviceWorker;
      const done = setTimeout(() => resolve(null), 20000);
      sw.addEventListener("message", (e) => { if (e.data?.type === "snowcare-offline" && e.data.core && e.data.rest) { clearTimeout(done); resolve(e.data); } });
      const ask = () => (sw.controller ? sw.controller.postMessage("snowcare-offline?") : setTimeout(ask, 200));
      ask();
      setInterval(ask, 1000);
    }));
    check(stored !== null, "service worker reports the core and the map library stored for offline use");
    await page.reload();
    await page.getByText("Next recommended clearance").waitFor();
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
    check(controlled, "service worker controls the page after the first visit");
    const sid = await page.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
    check(/^[0-9a-f]{16}$/.test(sid), `operation ${sid} remembered on this device`);
    const startCount = (await serverObservations(sid)).length;

    // 2. Lose connectivity and reload: the shell comes from the cache, the last state from IndexedDB.
    await context.setOffline(true);
    await page.reload();
    await page.getByTestId("offline-banner").waitFor();
    check((await page.getByTestId("net-status").innerText()).trim() === "Offline", "offline indicator shown");
    // The map library is loaded on demand (from the worker's cache here), so it can arrive just after the page.
    const offlineMap = await page.getByRole("region", { name: "Operational road map" }).waitFor({ timeout: 15000 }).then(() => true, () => false);
    check(offlineMap && await page.getByTestId("map-unavailable").count() === 0, "map renders offline from the saved copy");
    check(await page.getByRole("button", { name: /^Approve/ }).count() === 0, "approval is not offered offline");

    // 3. Submit a field report offline.
    await page.getByRole("button", { name: /^Field report/ }).click();
    await page.getByLabel("Road segment").selectOption("KUP-013");
    await page.getByLabel("Passable", { exact: true }).check();
    await page.getByRole("group", { name: "Can a machine pass now?" }).getByText("Yes", { exact: true }).click();
    await page.getByLabel(/^Note/).fill("track cleared by villagers");
    // Hazards are one tap each, no typing.
    await page.getByTestId("hazards").getByRole("button", { name: "Ice" }).click();
    await page.getByTestId("hazards").getByRole("button", { name: "Snow drift" }).click();
    check(await page.getByTestId("hazards").getByRole("button", { name: /Ice/ }).getAttribute("aria-pressed") === "true", "a hazard is marked with one tap");
    await page.getByRole("button", { name: "Save report" }).click();
    await page.getByTestId("report-summary").getByText(/saved on this phone\. It will be sent automatically when there is signal/).waitFor();
    check(await page.getByTestId("report-state").first().getAttribute("data-state") === "on_phone", "the report itself says it is saved on this phone");
    check((await page.getByTestId("pending-count").innerText()) === "1 pending", "report saved locally as pending");

    // 3b. A report saved on the wrong road by mistake can be deleted before it is ever sent.
    await page.getByLabel("Road segment").selectOption("KUP-014");
    await page.getByLabel("Blocked", { exact: true }).check();
    // A double tap (gloves, a slow phone) files one report, not two.
    await page.getByRole("button", { name: "Save report" }).dblclick();
    await page.getByTestId("pending-count").getByText("2 pending").waitFor();
    await page.waitForTimeout(800);
    check((await page.getByTestId("pending-count").innerText()) === "2 pending", "a double tap on Save files the report once");
    const wrongRow = page.getByTestId("local-report").filter({ hasText: "KUP-014" });
    await wrongRow.getByTestId("discard").click();
    check(await wrongRow.getByTestId("discard-confirm").getByText(/control room will never see it/).isVisible(), "deleting an unsent report asks first and says what it means");
    await wrongRow.getByRole("button", { name: "Yes, delete" }).click();
    await page.getByTestId("discarded").getByText("Report deleted. It had not been sent.").waitFor();
    check((await page.getByTestId("pending-count").innerText()) === "1 pending" && await page.getByTestId("local-report").filter({ hasText: "KUP-014" }).count() === 0,
      "the mistaken report is gone; the other one is still waiting");

    // 4. Reload while still offline: the queued report survives.
    await page.reload();
    await page.getByTestId("offline-banner").waitFor();
    await page.getByRole("button", { name: /Field report \(1 pending\)/ }).waitFor();
    check(true, "pending report survives an offline reload");
    check((await serverObservations(sid)).length === startCount, "nothing reached the server while offline");

    // 5. Reconnect: the queue syncs automatically and the live operation reloads.
    await context.setOffline(false);
    await page.getByRole("button", { name: /^Field report$/ }).waitFor({ timeout: 20000 });
    await page.getByTestId("offline-banner").waitFor({ state: "detached", timeout: 20000 });
    const afterSync = await serverObservations(sid);
    check(afterSync.length === startCount + 1, "exactly one observation stored after sync");
    const obsId = afterSync[0].id;
    check(afterSync[0].segment_id === "KUP-013" && afterSync[0].condition === "passable", "stored observation matches the report");
    check(JSON.stringify(afterSync[0].hazards) === '["drift","ice"]', "hazards stored with the report");

    // 6. Force a retry of the already-synced record: idempotent, no duplicate.
    const retry = await page.evaluate(async (id) => {
      const db = await new Promise((res, rej) => { const o = indexedDB.open("snowcare"); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
      const rec = await new Promise((res) => { const g = db.transaction("observations").objectStore("observations").get(id); g.onsuccess = () => res(g.result); });
      const payload = { ...rec };
      for (const k of ["session_id", "sync_state", "attempts", "last_error", "synced_at"]) delete payload[k];
      const r = await fetch(`/api/sessions/${rec.session_id}/observations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ observations: [payload, payload] }) });
      return (await r.json()).results.map((x) => x.status);
    }, obsId);
    check(retry.join(",") === "duplicate,duplicate", "re-sending the same record is reported as duplicate");
    check((await serverObservations(sid)).length === startCount + 1, "still exactly one observation after retries");

    // 7. The report contradicts the plan: flagged for review on the map.
    const flag = page.getByRole("button", { name: "013 ! segment KUP-013, field reports need review" });
    await flag.waitFor();
    check(true, "map flags KUP-013 for operator review");
    await flag.click();
    await page.getByTestId("segment-condition").getByText("Needs review").waitFor();
    check(true, "inspector shows the condition needs review");
    const tags = await page.getByTestId("hazard-tags").innerText();
    check(/Snow drift/.test(tags) && /Ice/.test(tags) && /track cleared by villagers/.test(await page.getByTestId("segment-condition").innerText()),
      "operator sees the crew's hazards and note on the road");
    check(await page.getByTestId("road-details").evaluate((d) => !d.open)
      && await page.getByRole("button", { name: "Set condition (operator)…" }).evaluate((b) =>
        !!(b.compareDocumentPosition(document.querySelector("[data-testid=road-details]")) & Node.DOCUMENT_POSITION_FOLLOWING)),
      "with reports to decide, the road panel leads with them and the decision; road attributes are folded away below");
    {
      const card = await page.getByRole("dialog", { name: /KUP-013/ }).boundingBox();
      const acts = await page.getByTestId("road-actions").boundingBox();
      check(card && acts && acts.y >= card.y - 1 && acts.y + acts.height <= card.y + card.height + 1,
        "the road panel's actions are in view without scrolling the panel");
    }

    // 8. Operator resolves the condition; recommendations recalculate.
    await page.getByRole("button", { name: "Set condition (operator)…" }).click();
    await page.getByLabel("Reason (audit trail)").fill("Field report confirmed by panchayat radio");
    await page.getByRole("button", { name: "Confirm condition" }).click();
    await page.getByText("KUP-013 set to open. Recommendations recalculated.").waitFor();
    check(true, "operator decision recorded and plan recalculated");
    const statusAfter = await (await fetch(`${API}/api/sessions/${sid}`)).json();
    check(statusAfter.segment_status["KUP-013"] === "open", "KUP-013 is open in the plan");
    check(statusAfter.resolutions["KUP-013"].observation_ids.includes(obsId), "resolution cites the synced observation");

    // 9. Approve and complete until the Budnamal route opens.
    const restored = new Set();
    for (let i = 0; i < 4 && !(restored.has("P-01") && restored.has("P-04")); i++) {
      const approveBtn = page.getByRole("button", { name: /^Approve KUP-/ });
      await approveBtn.waitFor();
      const seg = (await approveBtn.innerText()).replace("Approve ", "");
      await approveBtn.click();
      if (i === 0) check(await page.getByRole("alertdialog").isVisible(), "approval asks for confirmation before it is recorded");
      await page.getByRole("button", { name: "Confirm approval" }).click();
      await page.getByText(`Approved ${seg}`).waitFor();
      await page.getByRole("button", { name: "Mark complete" }).click();
      await page.getByRole("button", { name: `Confirm: crew reports ${seg} open` }).click();
      await page.getByText(/^Road cleared\./).waitFor();
      const s = await (await fetch(`${API}/api/sessions/${sid}`)).json();
      for (const a of s.access) if (a.accessible && !a.initially_accessible) restored.add(a.requirement_id);
      console.log(`     cleared ${seg}; restored so far: ${[...restored].join(", ") || "none"}`);
    }
    check(restored.has("P-01") && restored.has("P-04"), "Budnamal (P-01) and upper hamlet (P-04) regain facility access");

    // 10. The restored route is shown on the map and runs over the field-confirmed track.
    const s = await (await fetch(`${API}/api/sessions/${sid}`)).json();
    const p04 = s.access.find((a) => a.requirement_id === "P-04");
    check(p04.route_segment_ids.includes("KUP-013"), "P-04's route uses the field-confirmed KUP-013");
    await page.getByRole("tab", { name: /Patient access/ }).click();
    await page.getByRole("row", { name: /P-04/ }).getByRole("button", { name: "Show route" }).click();
    await page.getByRole("dialog", { name: "Route for P-04" }).waitFor();
    const routeText = await page.getByRole("dialog", { name: "Route for P-04" }).innerText();
    check(p04.route_segment_ids.every((id) => routeText.includes(id)), "route panel lists every segment of the computed route");

    // 11. Recovery: a report filed for an operation that no longer exists is refused, kept, and only
    //     re-sent to the current operation when someone explicitly asks.
    const orphanId = require("crypto").randomUUID();
    const nowIso = new Date().toISOString();
    await page.evaluate(async ({ id, at }) => {
      const db = await new Promise((res, rej) => { const o = indexedDB.open("snowcare", 1); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
      await new Promise((res, rej) => {
        const tx = db.transaction("observations", "readwrite");
        tx.objectStore("observations").put({
          id, segment_id: "KUP-017", condition: "blocked", snow_depth_range: "30-60", machine_passable: "no", note: null,
          reporter_id: "FW-E2E1", observed_at: at, created_at: at, source_type: "field_device",
          session_id: "0000000000000000", sync_state: "pending", attempts: 0, last_error: null, synced_at: null,
        });
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
    }, { id: orphanId, at: nowIso });
    const before = (await serverObservations(sid)).length;
    await page.reload();
    await page.getByText("Next recommended clearance").waitFor();
    await page.getByRole("button", { name: /^Field report/ }).click();
    await page.getByRole("button", { name: "Send to current operation" }).waitFor({ timeout: 15000 });
    check(await page.locator(`[data-testid=local-report][data-sync=failed]`).count() >= 1, "report for a vanished operation is refused and kept on the device");
    check((await serverObservations(sid)).length === before, "nothing is moved to the current operation without being asked");
    await page.getByRole("button", { name: "Send to current operation" }).click();
    await page.getByRole("button", { name: "Send to current operation" }).waitFor({ state: "detached", timeout: 15000 });
    let after = await serverObservations(sid);
    for (let i = 0; i < 40 && after.length === before; i++) {
      await page.waitForTimeout(250); // the record is re-queued first, then sent
      after = await serverObservations(sid);
    }
    check(after.length === before + 1 && after.some((o) => o.id === orphanId), "explicit re-send stores it once in the current operation");

    // 12. A report saved while an upload is still running is sent right after it, not left waiting.
    await page.route("**/observations", async (r) => { await new Promise((x) => setTimeout(x, 2500)); await r.continue(); });
    const pendingNow = async () => (await page.getByTestId("pending-count").innerText()).trim();
    await page.getByLabel("Road segment").selectOption("KUP-016");
    await page.getByLabel("Blocked", { exact: true }).check();
    await page.getByRole("button", { name: "Save report" }).click();
    await page.waitForTimeout(500); // the first upload is now in flight
    await page.getByLabel("Road segment").selectOption("KUP-018");
    await page.getByLabel("Blocked", { exact: true }).check();
    await page.getByRole("button", { name: "Save report" }).click();
    for (let i = 0; i < 60 && (await pendingNow()) !== "0 pending"; i++) await page.waitForTimeout(250);
    check((await pendingNow()) === "0 pending", "a report saved during an upload is sent as soon as that upload ends");
    await page.unroute("**/observations");

    check(errors.length === 0, `no page errors (${errors.join("; ") || "none"})`);
    console.log("OFFLINE FLOW: PASS");
  } catch (e) {
    console.error(String(e));
    await page.screenshot({ path: "e2e-failure.png" }).catch(() => undefined);
    console.log("OFFLINE FLOW: FAIL");
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
