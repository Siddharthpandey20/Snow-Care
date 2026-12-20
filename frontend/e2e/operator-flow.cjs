/* End-to-end operator workflows (Playwright, real browser, real API).
 *
 * Prerequisites as for offline-flow.cjs: the API on :8000 and `npx vite preview --port 4173`.
 *
 *   node e2e/operator-flow.cjs [http://localhost:4173]
 *
 * Covers, on the two-machine scenario: override with a reason, reject with a reason, the
 * shift what-if, machine breakdown aborting live work and return to service, confirmed
 * completion, the map inspector, scenario edits starting a new operation, the baseline
 * comparison, the network checks and the audit history. Every state change is checked
 * against the API, not only the screen.
 */
const { chromium } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4173";
const API = process.env.API_BASE || BASE;
let step = 0;
function check(cond, msg) {
  step += 1;
  if (!cond) throw new Error(`check ${step} failed: ${msg}`);
  console.log(`  ok ${step} - ${msg}`);
}
const get = async (path) => (await fetch(`${API}${path}`)).json();

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(`${BASE}/?scenario=kupwara-2m`);
    await page.getByText("Next recommended clearance").waitFor();
    const sid = await page.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
    check(/^Field reports\s*0$/.test((await page.getByTestId("ops-received").innerText()).trim()),
      "with no field reports, the board shows no report age (the operation's own last change is not a report)");

    // 0. Each cut-off patient says why, and what would reconnect them, in plain words.
    const start = await get(`/api/sessions/${sid}`);
    const cutIds = start.access.filter((a) => !a.accessible).map((a) => a.requirement_id);
    check(/patients have no passable road/.test(await page.getByTestId("cutoff-summary").innerText()), "patient table opens with a plain-language summary of who is cut off");
    check(await page.getByTestId("cutoff").count() === cutIds.length, `every cut-off patient has a reason (${cutIds.length})`);
    const p01 = start.cutoff["P-01"];
    const p01Row = page.locator("tr").filter({ has: page.getByRole("cell", { name: "P-01", exact: true }) });
    check(new RegExp(`Cut off by ${p01.blocked.length} blocked roads`).test(await p01Row.innerText()), "the reason counts the blocked roads on the least-work route");
    await p01Row.getByRole("button", { name: "Show roads to clear" }).click();
    const reconnect = page.getByRole("dialog").filter({ hasText: "What would reconnect P-01" });
    await reconnect.waitFor();
    check((await reconnect.innerText()).includes(`Blocked roads to clear: ${p01.blocked.join(", ")}`), "roads to clear named in order from the village");
    await page.keyboard.press("Escape");

    // The recommendation opens with what it achieves, in plain words, matching the planner's own figures.
    const r0 = (await get(`/api/sessions/${sid}/recommendations`)).recommendation;
    const ach = await page.getByTestId("achieves").innerText();
    const b0 = r0.beneficiaries.find((b) => ach.includes(`(${b.requirement_id},`));
    check(b0 && ach.includes(start.scenario.facilities.find((f) => f.id === b0.facility_id).name)
      && /(before|after) the T\+\d+h \d\dm deadline/.test(ach), `recommendation says whom it reconnects and when (${ach.slice(0, 80)}…)`);
    const lateOthers = r0.beneficiaries.filter((b) => !b.meets_deadline).length - (b0 && !b0.meets_deadline ? 1 : 0);
    check(lateOthers === 0 ? !/only after their deadline/.test(ach) : ach.includes(`Of these, ${lateOthers} only after their deadline`),
      `the sentence leads with a patient reached in time when there is one, and still counts the late ones (${lateOthers})`);
    {
      const routeBtns = page.getByRole("button", { name: /^Show route for P-/ });
      const n = r0.beneficiaries.length;
      const urgentIds = r0.beneficiaries.filter((b) => b.urgency === "critical").map((b) => b.requirement_id);
      const shownFirst = (await routeBtns.evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")))).join(" ");
      let ok = (await routeBtns.count()) === Math.min(3, n) && urgentIds.slice(0, 3).every((id) => shownFirst.includes(id));
      if (n > 3) {
        await page.getByTestId("impact-more").click();
        ok = ok && (await routeBtns.count()) === n;
        await page.getByTestId("impact-more").click();
      }
      check(ok, `the impact list shows the ${Math.min(3, n)} most urgent of ${n} patients first, the rest one tap away`);
    }

    // The text summary for SMS: cut-off count and each cut-off patient from the API, the next decision, simulated label.
    await page.getByTestId("summary-open").click();
    const smsText = await page.getByTestId("summary-text").inputValue();
    const urgentCut = start.access.filter((a) => !a.accessible && a.urgency !== "moderate").map((a) => a.requirement_id);
    check(urgentCut.every((id) => smsText.includes(`- ${id} `)) && /PLANNING SCENARIO/.test(smsText.split("\n")[0]),
      `short SMS summary lists the ${urgentCut.length} urgent cut-off patients (${smsText.length} characters)`);
    const size = await page.getByTestId("summary-size").innerText();
    check(new RegExp(`${smsText.length} characters · about ${Math.ceil(smsText.length / 153)} SMS`).test(size) && !/[^\x0a\x20-\x7e]/.test(smsText),
      `the short summary is plain GSM text and says how many SMS it takes (${size})`);
    await page.getByText("Full, for a messaging group").click();
    const sumText = await page.getByTestId("summary-text").inputValue();
    check(sumText.includes(`CUT OFF FROM CARE: ${cutIds.length} (`) && cutIds.every((id) => sumText.includes(`- ${id} `))
      && sumText.includes(`Next: approve ${r0.segment_id}`) && /PLANNING SCENARIO/.test(sumText.split("\n")[0]),
      `text summary lists the ${cutIds.length} cut-off patients and the next decision, labelled as a planning scenario`);
    for (let i = 0; i < 8; i += 1) await page.keyboard.press("Tab");
    const inDialog = await page.evaluate(() => !!document.activeElement?.closest('[aria-modal="true"]'));
    await page.keyboard.press("Escape");
    await page.getByTestId("summary-text").waitFor({ state: "detached" });
    check(inDialog && await page.evaluate(() => document.activeElement?.getAttribute("data-testid")) === "summary-open",
      "keyboard focus stays in the summary dialog and returns to its link when it closes");

    // A field report of avalanche risk on the recommended road shows on the recommendation before approval.
    {
      const now = new Date().toISOString();
      const res = await fetch(`${API}/api/sessions/${sid}/observations`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ observations: [{ id: crypto.randomUUID(), segment_id: r0.segment_id, condition: "blocked", snow_depth_range: "30-60",
          machine_passable: "no", note: null, hazards: ["avalanche_risk"], reporter_id: "FW-E2E1", observed_at: now, created_at: now, source_type: "field_device" }] }),
      });
      check(res.ok && (await res.json()).results[0].status === "created", "a hazard report on the recommended road is accepted");
      await page.reload();
      const hz = page.getByTestId("rec-hazards");
      await hz.waitFor();
      const text = await hz.innerText();
      check(text.includes(`${r0.segment_id}: Avalanche risk`) && /check with the crew before approving/.test(text) && await page.getByTestId("review-required").count() === 0,
        "the recommendation shows the reported hazard and asks to check with the crew (a report agreeing with the plan needs no review)");
    }

    // 1. Override the recommendation with a reason.
    let recs = await get(`/api/sessions/${sid}/recommendations`);
    const top = recs.recommendation.segment_id;
    await page.getByRole("button", { name: "Override…" }).click();
    const alt = await page.locator("select").filter({ has: page.locator("option") }).last().inputValue();
    await page.getByPlaceholder(/District engineer/).fill("District engineer requests the eastern road first");
    await page.getByRole("button", { name: "Confirm override" }).click();
    await page.getByText(/^Override recorded/).waitFor();
    let s = await get(`/api/sessions/${sid}`);
    const ov = s.actions.find((a) => a.override_reason);
    check(ov && ov.segment_id === alt && ov.recommended_candidate_id.endsWith(top), `override assigns ${alt} and records that ${top} was recommended`);

    // 2. Reject the next recommendation (other machine) with a reason; it leaves the top spot.
    recs = await get(`/api/sessions/${sid}/recommendations`);
    const rejected = recs.recommendation.segment_id;
    await page.getByRole("button", { name: "Reject…" }).click();
    await page.getByPlaceholder(/Avalanche risk/).fill("Avalanche risk, awaiting survey");
    await page.getByRole("button", { name: "Confirm rejection" }).click();
    await page.getByText(/^Rejected /).waitFor();
    recs = await get(`/api/sessions/${sid}/recommendations`);
    check(recs.recommendation === null || recs.recommendation.segment_id !== rejected, `rejected ${rejected} is no longer recommended`);
    check(recs.infeasible.some((i) => i.segment_id === rejected && i.code === "REJECTED"), "rejection is shown as the reason it is excluded");

    // 3. What-if over the shift for the current decision.
    if (recs.recommendation) {
      await page.getByRole("button", { name: "Compare choices" }).click();
      await page.getByTestId("whatif").waitFor();
      check(await page.getByTestId("whatif").getByText("recommended").count() >= 1, "what-if lists the recommendation alongside alternatives");
    }

    // 4. Breakdown of the machine doing the override aborts its work; return to service.
    s = await get(`/api/sessions/${sid}`);
    const busyMachine = s.actions.find((a) => a.status === "in_progress").machine_id;
    const card = page.locator("li").filter({ hasText: busyMachine }).filter({ has: page.getByRole("button", { name: "Report breakdown…" }) }).first();
    await card.getByRole("button", { name: "Report breakdown…" }).click();
    const form = page.locator("form").filter({ has: page.getByPlaceholder(/hydraulic failure/) });
    check(/will be aborted/.test(await form.innerText()), "breakdown form warns that the running job will be aborted");
    await form.getByPlaceholder(/hydraulic failure/).fill("Hydraulic failure");
    await form.getByRole("button", { name: "Confirm" }).click();
    await page.getByText(new RegExp(`^${busyMachine} marked unavailable`)).waitFor();
    s = await get(`/api/sessions/${sid}`);
    check(s.segment_status[alt] === "blocked", `${alt} returns to blocked when ${busyMachine} breaks down (no partial credit)`);
    check(s.machines.find((m) => m.machine_id === busyMachine).available === false, `${busyMachine} is unavailable`);
    const back = page.locator("li").filter({ hasText: busyMachine }).filter({ has: page.getByRole("button", { name: "Return to service…" }) }).first();
    await back.getByRole("button", { name: "Return to service…" }).click();
    const form2 = page.locator("form").filter({ has: page.getByPlaceholder(/repaired/) });
    await form2.getByPlaceholder(/repaired/).fill("Repaired, crew back");
    await form2.getByRole("button", { name: "Confirm" }).click();
    await page.getByText(new RegExp(`^${busyMachine} is back in service`)).waitFor();
    s = await get(`/api/sessions/${sid}`);
    check(s.machines.find((m) => m.machine_id === busyMachine).available === true, `${busyMachine} is back in service`);

    // 5. Approve (with confirmation) and complete (with confirmation).
    const approveBtn = page.getByRole("button", { name: /^Approve KUP-/ });
    await approveBtn.waitFor();
    const seg = (await approveBtn.innerText()).replace("Approve ", "");
    await approveBtn.click();
    await page.getByRole("button", { name: "Cancel" }).first().click();
    s = await get(`/api/sessions/${sid}`);
    check(!s.actions.some((a) => a.segment_id === seg && a.status === "in_progress"), "cancelling the confirmation records nothing");
    await approveBtn.click();
    await page.getByRole("button", { name: "Confirm approval" }).click();
    await page.getByText(`Approved ${seg}`).waitFor();
    await page.getByRole("button", { name: "Mark complete" }).first().click();
    await page.getByRole("button", { name: /^Confirm: crew reports KUP-/ }).first().click();
    await page.getByText(/^Road cleared\./).waitFor();
    s = await get(`/api/sessions/${sid}`);
    check(s.actions.filter((a) => a.status === "completed").length === 1, "one clearance completed after confirmation");

    // 6. Map inspector shows provenance for a road and the needs of a village.
    await page.getByRole("button", { name: /segment KUP-011/ }).first().click();
    const insp = page.getByRole("dialog", { name: /KUP-011/ });
    await insp.waitFor();
    check(/reconstructed/i.test(await insp.innerText()), "KUP-011 inspector shows its reconstructed provenance");
    // The card answers "can the next machine take this road?" with the planner's own answer.
    {
      const r = await get(`/api/sessions/${sid}/recommendations`);
      const alt = r.alternatives.findIndex((a) => a.segment_id === "KUP-011");
      const why = r.infeasible.find((i) => i.segment_id === "KUP-011");
      const expected = r.recommendation?.segment_id === "KUP-011" ? "recommended" : alt >= 0 ? "option" : why ? "not_feasible" : "lower";
      const reach = insp.getByTestId("segment-reach");
      await reach.waitFor();
      const text = await reach.innerText();
      check(await reach.getAttribute("data-kind") === expected && text.includes(`Can ${r.machine_id} take this road next?`)
        && (expected !== "not_feasible" || why.prerequisites.every((id) => text.includes(id))),
        `inspector says whether ${r.machine_id} can take KUP-011 next, as the planner decided (${expected}: ${text.split("\n").pop()})`);
    }
    await page.getByRole("button", { name: /Budnamal/ }).first().click();
    check(/P-01/.test(await page.getByRole("dialog").first().innerText()), "village inspector lists its medical requirement");

    // 7. History shows the reasons.
    await page.getByRole("tab", { name: /Audit history/ }).click();
    const hist = await page.locator("main").innerText();
    check(hist.includes("District engineer requests the eastern road first") && hist.includes("Avalanche risk, awaiting survey") && hist.includes("Hydraulic failure"),
      "audit history shows override, rejection and breakdown reasons");

    // 8. Strategy comparison and network checks.
    await page.getByRole("tab", { name: "Strategy comparison" }).click();
    await page.getByRole("button", { name: /^Run|^Re-run/ }).first().click();
    await page.getByText(/simulated scenario|same medical-access outcome/).first().waitFor({ timeout: 20000 });
    check(true, "baseline comparison runs and reports a verdict");
    await page.getByRole("tab", { name: "Assumptions & data" }).click();
    check(/No structural problems found/.test(await page.getByTestId("network-checks").innerText()), "network checks pass for the bundled network");

    // 8b. Shift report and exports, built from the same operation.
    const rp = await browser.newPage({ viewport: { width: 1000, height: 1200 }, acceptDownloads: true });
    rp.on("pageerror", (e) => errors.push(e.message));
    await rp.goto(`${BASE}/#/report?session=${encodeURIComponent(sid)}`);
    await rp.getByRole("heading", { name: "Approved clearance jobs" }).waitFor();
    const rtext = await rp.locator("main").innerText();
    const live = await get(`/api/sessions/${sid}`);
    check(rtext.includes("Hydraulic failure") && rtext.includes(`v${live.version}`) && rtext.includes("Planning scenario."),
      "shift report shows the audit reasons, the operation version and the demo-scenario notice");
    const [dl] = await Promise.all([rp.waitForEvent("download"), rp.getByRole("button", { name: "Road state (GeoJSON)" }).click()]);
    const geo = JSON.parse(require("fs").readFileSync(await dl.path(), "utf8"));
    check(geo.features.length === live.scenario.segments.length && geo.features.every((f) => f.properties.status === live.segment_status[f.id])
      && geo.metadata.state_version === live.version, "GeoJSON export matches the server's segment statuses and version");
    const [dl2] = await Promise.all([rp.waitForEvent("download"), rp.getByRole("button", { name: "Audit history (CSV)" }).click()]);
    const csv = require("fs").readFileSync(await dl2.path(), "utf8").trim().split("\r\n");
    check(csv.length === live.history.length + 1 && csv.some((l) => l.includes("Hydraulic failure")), "audit CSV has one row per history event");
    const pdf = await rp.pdf({ format: "A4" });
    check(pdf.length > 20000, `shift report prints to PDF (${Math.round(pdf.length / 1024)} KB)`);
    await rp.close();

    // 9. Scenario edit starts a new operation with the change applied.
    await page.getByRole("button", { name: "Edit scenario…" }).click();
    await page.getByRole("dialog", { name: "Scenario setup" }).waitFor();
    await page.getByLabel("KUP-004 blocked").uncheck();
    await page.getByLabel("Snow type on KUP-005").selectOption({ label: "Wind-packed (~375 kg/m³)" });
    await page.getByRole("button", { name: "Start session" }).click();
    await page.getByText("Next recommended clearance").waitFor();
    await page.waitForFunction((old) => JSON.parse(localStorage.getItem("snowcare.session")).id !== old, sid);
    const sid2 = await page.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
    const s2 = await get(`/api/sessions/${sid2}`);
    check(s2.segment_status["KUP-004"] === "open" && s2.scenario.segments.find((x) => x.id === "KUP-004").attribute_sources.status === "operator",
      "edited operation opens KUP-004 and marks the change as operator-set");
    const k5 = s2.scenario.segments.find((x) => x.id === "KUP-005");
    check(k5.snow_density_kg_m3 === 375 && k5.attribute_sources.snow_density_kg_m3 === "operator", "operator-set snow type is stored with its source");

    // Mapped network: the inspect card shows terrain from the elevation model, labelled as context only.
    await page.goto(`${BASE}/#/console?scenario=kupwara-mapped`);
    const tagBtn = page.getByRole("button", { name: /segment KM-\d+/ }).first();
    await tagBtn.waitFor({ timeout: 20000 });
    await tagBtn.click({ force: true });
    const terrain = page.getByTestId("terrain");
    await terrain.waitFor({ timeout: 5000 });
    const ttext = await terrain.innerText();
    check(/\d+→\d+ m/.test(ttext) && /not in the clearance-time estimate/.test(ttext) && /Copernicus DEM/.test(ttext),
      "mapped road shows its elevation profile, source and that grade is not used in the estimate");
    check(/Length[\s\S]{0,40}Mapped/.test(await page.locator("table").filter({ hasText: "Clearance width" }).first().innerText()),
      "mapped road length is labelled as mapped, not synthetic");
    await page.keyboard.press("Escape");
    await terrain.waitFor({ state: "detached", timeout: 3000 }).catch(() => undefined);
    check(await page.getByTestId("terrain").count() === 0, "Escape closes the inspect card");

    // Another operator changes the operation: the console notices by polling only the version (a few bytes, not
    // the ~0.5 MB operation) and says so without applying anything.
    {
      const msid = await page.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
      const polled = [];
      page.on("request", (r) => { if (r.url().includes(`/api/sessions/${msid}`)) polled.push(new URL(r.url()).pathname); });
      const mrec = await get(`/api/sessions/${msid}/recommendations`);
      const res = await fetch(`${API}/api/sessions/${msid}/reject`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: mrec.recommendation.machine_id, segment_id: mrec.recommendation.segment_id,
          reason: "e2e: another operator rejects", state_version: mrec.state_version }),
      });
      check(res.ok, "another operator's decision is accepted by the server");
      await page.getByText(/This operation changed on the server \(version \d+ → \d+\)/).waitFor({ timeout: 30000 });
      const what = await page.getByTestId("stale-changes").innerText();
      check(what.includes(`Rejected ${mrec.recommendation.segment_id} (${mrec.recommendation.machine_id})`),
        `the notice says what changed: "${what}"`);
      check(polled.length > 0 && polled.every((p) => p.endsWith("/version")),
        `the console notices another operator's change by polling only the version (${[...new Set(polled)].join(", ")})`);
    }

    check(errors.length === 0, `no page errors (${errors.join("; ") || "none"})`);
    console.log("OPERATOR FLOW: PASS");
  } catch (e) {
    console.error(String(e));
    await page.screenshot({ path: "e2e-failure.png" }).catch(() => undefined);
    console.log("OPERATOR FLOW: FAIL");
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
