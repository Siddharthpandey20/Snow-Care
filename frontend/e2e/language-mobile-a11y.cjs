/* Landing page, Hindi journey, phone layout and an automated accessibility scan
 * (Playwright, real browser, real API).
 *
 * Prerequisites as for offline-flow.cjs: the API on :8000 and `npx vite preview --port 4173`.
 *
 *   node e2e/language-mobile-a11y.cjs [http://localhost:4173]
 *
 * Covers: the landing page and its navigation into the console; switching to Hindi (the page
 * language, the navigation, the recommendation and its explanation are in Hindi, and the choice
 * survives a reload); approving a recommendation in Hindi and checking the API recorded it; filing
 * a field report on a 390 px phone in Hindi and checking the server stored it; no horizontal page
 * overflow at 390 px in either language; and axe-core (WCAG 2 A/AA rules) on every screen in both
 * languages. An automated scan finds a subset of accessibility problems: passing it does not prove
 * that the interface is accessible.
 */
const { chromium } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4173";
const API = process.env.API_BASE || BASE;
const AXE = require.resolve("axe-core/axe.min.js");
let step = 0;
function check(cond, msg) {
  step += 1;
  if (!cond) throw new Error(`check ${step} failed: ${msg}`);
  console.log(`  ok ${step} - ${msg}`);
}
const get = async (path) => (await fetch(`${API}${path}`)).json();
const devanagari = /[\u0900-\u097F]/;

async function noOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

/** Runs axe-core with the WCAG 2 A/AA rule sets and returns serious or critical violations. */
async function axe(page) {
  await page.addScriptTag({ path: AXE });
  const result = await page.evaluate(async () =>
    // eslint-disable-next-line no-undef
    axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }));
  const bad = result.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  for (const v of bad) {
    console.log(`     ${v.impact}: ${v.id} - ${v.help}`);
    for (const n of v.nodes.slice(0, 3)) console.log(`       ${n.target.join(" ")}`);
  }
  return { bad, total: result.violations.length };
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page) => page.on("pageerror", (e) => errors.push(e.message));
  try {
    // 1. Landing page and navigation into the console (English is the default).
    const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let page = await desk.newPage();
    watch(page);
    await page.goto(`${BASE}/`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    check(await page.evaluate(() => document.documentElement.lang) === "en", "English is the default language");
    check(await page.getByText("are reconstructions, not replays").isVisible(), "landing separates the documented case from the reconstructed scenario");
    check(await page.getByText(/not deployed by, or affiliated with, any government department/).isVisible(), "landing states it is not a government deployment");
    let r = await axe(page);
    check(r.bad.length === 0, `axe: no serious/critical WCAG A/AA violations on the landing page (${r.total} minor)`);
    await page.getByRole("link", { name: "Open the operations console" }).first().click();
    await page.getByText("Next recommended clearance").waitFor();
    check(page.url().endsWith("#/console"), "landing call to action opens the console");
    {
      // On a 1440x900 laptop the map gets the space (the patient table is one scroll or tab away) and Approve is in view.
      await page.getByRole("button", { name: /^Approve/ }).waitFor();
      const map = await page.locator(".maplibregl-canvas").first().boundingBox();
      const ap = await page.getByRole("button", { name: /^Approve/ }).boundingBox();
      check(map && map.height >= 340 && ap && ap.y + ap.height <= 900, `laptop console: map ${map ? Math.round(map.height) : "?"} px tall, Approve in view`);
    }
    r = await axe(page);
    check(r.bad.length === 0, `axe: no serious/critical violations in the English console (${r.total} minor)`);
    await page.getByRole("tab", { name: "Machine timeline" }).click();
    await page.getByRole("img", { name: /Machine timeline/ }).waitFor();
    r = await axe(page);
    check(r.bad.length === 0, `axe: no serious/critical violations on the machine timeline (${r.total} minor)`);
    await page.getByRole("tab", { name: /Patient access/ }).click();

    // 2. Switch to Hindi: page language, navigation and the recommendation change; the choice persists.
    await page.getByLabel("Language").selectOption("hi");
    await page.getByText("अगली अनुशंसित सफ़ाई").waitFor();
    check(await page.evaluate(() => document.documentElement.lang) === "hi", "html lang switches to hi");
    check(await page.getByRole("link", { name: "संचालन कंसोल" }).isVisible(), "navigation is in Hindi");
    await page.reload();
    await page.getByText("अगली अनुशंसित सफ़ाई").waitFor();
    check(await page.evaluate(() => localStorage.getItem("snowcare.lang")) === "hi", "language choice survives a reload");
    const panel = page.getByRole("complementary").or(page.locator("aside")).first();
    // The heading renders before the recommendation arrives; read the panel once its body is there.
    await panel.getByTestId("achieves").waitFor();
    await panel.getByText(/स्कोर/).first().waitFor();
    const explanation = await panel.innerText();
    check(devanagari.test(explanation) && /स्कोर/.test(explanation), "recommendation and its explanation are in Hindi");
    r = await axe(page);
    check(r.bad.length === 0, `axe: no serious/critical violations in the Hindi console (${r.total} minor)`);

    // 3. Approve in Hindi; the API records the action.
    const sid = await page.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
    const before = (await get(`/api/sessions/${sid}`)).actions.length;
    await page.getByRole("button", { name: /स्वीकृत करें$/ }).click();
    await page.getByRole("button", { name: "स्वीकृति की पुष्टि करें" }).click();
    let after = [];
    for (let i = 0; i < 40 && after.length <= before; i++) {
      await page.waitForTimeout(250);
      after = (await get(`/api/sessions/${sid}`)).actions;
    }
    check(after.length === before + 1 && after[after.length - 1].status === "in_progress", "approval in Hindi is recorded by the API");
    await page.getByRole("tab", { name: /ऑडिट इतिहास/ }).click();
    check(devanagari.test(await page.getByRole("tabpanel").innerText()), "audit history renders in Hindi");
    await desk.close();

    // 4. Phone, Hindi: field mode report reaches the server; no horizontal overflow anywhere.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await phone.addInitScript(() => { if (!localStorage.getItem("snowcare.lang")) localStorage.setItem("snowcare.lang", "hi"); });
    page = await phone.newPage();
    watch(page);
    await page.goto(`${BASE}/`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    check(await noOverflow(page), "Hindi landing page fits a 390 px screen");
    await page.goto(`${BASE}/#/field`);
    await page.getByText("फ़ील्ड सड़क रिपोर्ट").waitFor();
    check(await noOverflow(page), "Hindi field mode fits a 390 px screen");
    r = await axe(page);
    check(r.bad.length === 0, `axe: no serious/critical violations in Hindi field mode (${r.total} minor)`);
    const fsid = await page.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
    const obsBefore = (await get(`/api/sessions/${fsid}/observations`)).observations.length;
    await page.getByLabel("सड़क खंड").selectOption("KUP-016");
    await page.getByLabel("चलने योग्य", { exact: true }).check();
    await page.getByRole("group", { name: "क्या अभी मशीन निकल सकती है?" }).getByText("नहीं", { exact: true }).click();
    await page.getByRole("button", { name: "रिपोर्ट सहेजें" }).click();
    let stored = [];
    for (let i = 0; i < 20 && stored.length <= obsBefore; i++) {
      await page.waitForTimeout(250);
      stored = (await get(`/api/sessions/${fsid}/observations`)).observations;
    }
    const last = stored[stored.length - 1];
    check(stored.length === obsBefore + 1 && last.segment_id === "KUP-016" && last.condition === "passable" && last.machine_passable === "no", "field report filed in Hindi on a phone is stored by the server");
    await page.getByTestId("receipt-title").getByText(/मिल गई/).waitFor();
    check(await noOverflow(page) && /दूसरी सड़क की रिपोर्ट करें/.test(await page.getByTestId("receipt").innerText()),
      "the report status after saving is in Hindi, fits the phone, and offers the next road");
    {
      const rr = await axe(page);
      check(rr.bad.length === 0, `axe: no serious/critical violations on the Hindi report status (${rr.total} minor)`);
    }
    await page.goto(`${BASE}/#/console`);
    await page.getByText("अगली अनुशंसित सफ़ाई").waitFor();
    check(await noOverflow(page), "Hindi console fits a 390 px screen");
    await page.getByLabel("भाषा").selectOption("en");
    await page.getByText("Next recommended clearance").waitFor();
    check(await noOverflow(page), "English console fits a 390 px screen");
    await page.goto(`${BASE}/#/field`);
    await page.getByText("Field road report").waitFor();
    r = await axe(page);
    check(r.bad.length === 0, `axe: no serious/critical violations in English field mode (${r.total} minor)`);
    await phone.close();

    // The smallest phones still in use (320 px wide): no page in either language scrolls sideways.
    // Each route in a fresh page with the language set before load: no reload racing the app's own navigation.
    const fits = [];
    for (const lang of ["hi", "en"]) {
      const small = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
      await small.addInitScript((l) => localStorage.setItem("snowcare.lang", l), lang);
      for (const [route, text] of [["/", lang === "hi" ? "संचालन कंसोल" : "Operations console"],
        ["/#/field", lang === "hi" ? "फ़ील्ड सड़क रिपोर्ट" : "Field road report"],
        ["/#/console", lang === "hi" ? "अगली अनुशंसित सफ़ाई" : "Next recommended clearance"]]) {
        const sp = await small.newPage();
        sp.on("pageerror", (e) => errors.push(e.message));
        await sp.goto(`${BASE}${route}`);
        await sp.getByText(text).first().waitFor();
        if (!(await noOverflow(sp))) fits.push(`${lang} ${route}`);
        await sp.close();
      }
      await small.close();
    }
    check(fits.length === 0, `landing, field mode and console fit a 320 px screen in Hindi and English (${fits.join(", ") || "all fit"})`);

    check(errors.length === 0, `no page errors (${errors.join("; ") || "none"})`);
    console.log("LANGUAGE/MOBILE/A11Y FLOW: PASS");
  } catch (e) {
    console.error(e.message);
    console.log("LANGUAGE/MOBILE/A11Y FLOW: FAIL");
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
