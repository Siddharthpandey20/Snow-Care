/**
 * Regenerates the README screenshots in docs/images (not part of CI).
 *
 * Prerequisites: the API on :8000 and `npx vite preview --port 4173`, as for the other browser tests. The map
 * basemap needs access to tile.openstreetmap.org; without it the maps are drawn on a blank background.
 *
 *   node e2e/screenshots.cjs [http://localhost:4173]
 */
const path = require("path");
const { chromium } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4173";
const OUT = path.resolve(__dirname, "..", "..", "docs", "images");
const DESK = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

async function console_(browser, scenario, { lang = "en", height = 900 } = {}) {
  const ctx = await browser.newContext({ ...DESK, viewport: { width: 1440, height } });
  await ctx.addInitScript((l) => localStorage.setItem("snowcare.lang", l), lang);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/#/console?scenario=${scenario}`);
  await page.getByRole("button", { name: lang === "en" ? /^Approve / : /स्वीकृत/ }).first().waitFor({ timeout: 30000 });
  await settle(page);
  return page;
}

/** Waits for map tiles and label placement to finish. */
async function settle(page) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(1500);
}

(async () => {
  const browser = await chromium.launch();
  const shots = [];
  const shot = async (target, name) => {
    await target.screenshot({ path: path.join(OUT, name) });
    shots.push(name);
  };
  try {
    // Fresh one-machine operation, then the state after the first clearance completes.
    let page = await console_(browser, "kupwara-1m");
    await shot(page, "dashboard-initial.png");
    const seg = (await page.getByRole("button", { name: /^Approve KUP-/ }).innerText()).replace("Approve ", "").trim();
    await page.getByRole("button", { name: /^Approve KUP-/ }).click();
    await page.getByRole("button", { name: "Confirm approval" }).click();
    await page.getByText(`Approved ${seg}`).waitFor();
    await page.getByRole("button", { name: "Mark complete" }).first().click();
    await page.getByRole("button", { name: /^Confirm: crew reports KUP-/ }).first().click();
    await page.getByText(/^Road cleared\./).waitFor();
    await page.getByRole("button", { name: /^Approve KUP-/ }).waitFor();
    await page.waitForTimeout(6500); // let the "Road cleared" toast go
    await settle(page);
    await shot(page, "dashboard-reranked.png");

    // Shift report for this operation: one approved and completed job.
    const sid = await page.evaluate(() => JSON.parse(localStorage.getItem("snowcare.session")).id);
    const rp = await page.context().newPage();
    await rp.goto(`${BASE}/#/report?session=${encodeURIComponent(sid)}`);
    await rp.getByRole("heading", { name: "Approved clearance jobs" }).waitFor({ timeout: 20000 });
    await rp.waitForTimeout(800);
    await shot(rp, "report.png");
    await page.context().close();

    // Strategy comparison on the two-machine scenario.
    const cmp = await browser.newContext({ ...DESK, viewport: { width: 1000, height: 1600 } });
    page = await cmp.newPage();
    await page.goto(`${BASE}/#/console?scenario=kupwara-2m`);
    await page.getByRole("tab", { name: "Strategy comparison" }).click();
    await page.getByRole("button", { name: /^Run|^Re-run/ }).first().click();
    await page.getByText(/simulated scenario|same medical-access outcome/).first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(1200);
    await shot(page.locator("#panel-compare, [role=tabpanel]").first(), "comparison.png");
    await cmp.close();

    // Mapped network; Hindi console.
    page = await console_(browser, "kupwara-mapped");
    await shot(page, "console-mapped.png");
    const jpg = await page.screenshot({ path: path.join(__dirname, "..", "public", "images", "console.jpg"), type: "jpeg", quality: 82, scale: "css" });
    shots.push("public/images/console.jpg");
    // WebP copies for the landing page (full width and a 720 px one for phones), encoded by the browser itself so
    // regenerating them needs no image library.
    {
      const enc = await browser.newPage();
      const out = await enc.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const at = (w) => {
          const c = document.createElement("canvas");
          c.width = w; c.height = Math.round(img.height * w / img.width);
          const g = c.getContext("2d");
          g.imageSmoothingQuality = "high";
          g.drawImage(img, 0, 0, c.width, c.height);
          return c.toDataURL("image/webp", 0.78).split(",")[1];
        };
        return { full: at(img.width), small: at(720) };
      }, jpg.toString("base64"));
      await enc.close();
      for (const [name, data] of [["console.webp", out.full], ["console-720.webp", out.small]]) {
        require("fs").writeFileSync(path.join(__dirname, "..", "public", "images", name), Buffer.from(data, "base64"));
        shots.push(`public/images/${name}`);
      }
    }

    // Why each patient is cut off: the summary and the first rows of the patient table.
    await page.getByTestId("cutoff-summary").scrollIntoViewIfNeeded();
    const accessPanel = page.getByTestId("cutoff-summary").locator("xpath=..");
    const box = await accessPanel.boundingBox();
    await page.screenshot({ path: path.join(OUT, "patient-access.png"), clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 470) } });
    shots.push("patient-access.png");

    // Terrain on a mapped road, with the share dialog opened from the same console.
    await page.getByRole("button", { name: /segment KM-\d+/ }).first().click({ force: true });
    await page.getByTestId("terrain").waitFor();
    await shot(page.getByRole("dialog").first(), "terrain.png");
    await page.keyboard.press("Escape");
    await page.getByTestId("terrain").waitFor({ state: "detached" });
    await page.getByTestId("share-open").click();
    await page.getByTestId("share-label").fill("CREW-1");
    await page.getByTestId("share-hours").selectOption("12");
    for (const id of ["KM-017", "KM-029"]) await page.getByTestId("share-road-add").selectOption(id).catch(() => undefined);
    await page.getByTestId("share-create").click();
    await page.getByTestId("share-qr").waitFor();
    const url = await page.getByTestId("share-url").inputValue();
    await page.getByRole("status").filter({ hasText: "CREW-1" }).waitFor({ state: "detached", timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(400);
    await shot(page, "share-dialog.png");
    await page.context().close();

    // The crew's phone: road-only view opened from the link.
    const ph = await browser.newContext(PHONE);
    page = await ph.newPage();
    await page.goto(url);
    await page.getByTestId("link-banner").waitFor({ timeout: 30000 });
    await page.locator('[data-testid="offline-ready"][data-state="ready"]').waitFor({ timeout: 30000 });
    await settle(page);
    await shot(page, "field-link-phone.png");
    await ph.close();

    page = await console_(browser, "kupwara-1m", { lang: "hi", height: 1000 });
    await shot(page, "console-hindi.png");
    await page.context().close();

    const hi = await browser.newContext(PHONE);
    await hi.addInitScript(() => localStorage.setItem("snowcare.lang", "hi"));
    page = await hi.newPage();
    await page.goto(`${BASE}/#/field?scenario=kupwara-1m`);
    await page.getByRole("combobox").first().waitFor();
    await settle(page);
    await shot(page, "mobile.png");
    await hi.close();

    console.log(`SCREENSHOTS: ${shots.join(", ")}`);
  } catch (e) {
    console.error(String(e));
    console.log(`SCREENSHOTS: FAIL after ${shots.join(", ") || "none"}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
