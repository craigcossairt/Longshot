import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { currentCapture, launchExtension, openPopup, requestCapture, serveFixtures, setSettings } from "./harness.mjs";
import { checkAccents, checkDashboard, scrollPositions } from "../helpers/dashboard.mjs";
import { decodePng, pixel } from "../helpers/png.mjs";

let server;
before(async () => { server = await serveFixtures(); });
after(() => server?.close());

async function withPage(query, run) {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(server.url("dashboard.html" + query));
    await setSettings(ext.worker, { captureOverflow: true, paneInPlace: true });
    await run(page, ext, await openPopup(ext));
  } finally { await ext.context.close(); }
}
const png = (record) => Buffer.from(record.dataUrl.split(",")[1], "base64");

// Each case launches a fresh browser. A slow launch must not use up the time for later cases.
const perCapture = { timeout: 120000 };
describe("independent dashboard scrolling panels", () => {
  for (const variant of ["", "?filtered", "?wide", "?arrivals", "?late"]) {
    it(`expands panes in place with the saved setting ${variant}`, perCapture, async () => {
      await withPage(variant, async (page, ext, popup) => {
        const before = await scrollPositions(page);
        assert.deepEqual(await requestCapture(popup), { ok: true });
        const record = await currentCapture(ext.worker);
        assert.deepEqual(record.warnings, []);
        assert.equal(record.complete, true);
        assert.equal(record.panes.length, variant === "?filtered" ? 2 : 4);
        assert.ok(record.panes.every((pane) => pane.complete));
        checkDashboard(png(record), { filtered: variant === "?filtered", wide: variant === "?wide",
          arrivals: variant === "?arrivals", late: variant === "?late" });
        assert.deepEqual(await scrollPositions(page), before);
        assert.equal(await page.locator("#longshot-capture-style").count(), 0);
      });
    });
  }

  it("keeps decorative accents narrow beside a scrolling grid", perCapture, async () => {
    await withPage("?accents", async (_page, ext, popup) => {
      assert.deepEqual(await requestCapture(popup), { ok: true });
      checkAccents(png(await currentCapture(ext.worker)));
    });
  });

  it("keeps fixed panels and their last rows in one scaled frame", perCapture, async () => {
    await withPage("?fixed", async (page, ext, popup) => {
      await setSettings(ext.worker, { scalePercent: 50 });
      assert.deepEqual(await requestCapture(popup), { ok: true });
      const record = await currentCapture(ext.worker);
      assert.equal(record.complete, true);
      checkDashboard(png(record), { scale: 0.5 });
      assert.deepEqual(await scrollPositions(page), [13, 26, 39, 52]);
    });
  });

  it("marks an incomplete capture in Files and on the toolbar even with the editor skipped", perCapture, async () => {
    await withPage("", async (_page, ext, popup) => {
      await setSettings(ext.worker, { skipEditor: true, skipEditorAction: "copy" });
      const result = await requestCapture(popup, "auto");
      assert.ok(result.ok);
      const record = await currentCapture(ext.worker);
      assert.equal(record.complete, false);
      assert.match(record.warnings[0], /Expand all panes/);
      const badge = await ext.worker.evaluate(() => chrome.action.getBadgeText({}));
      assert.equal(badge, "!");
      const files = await ext.context.newPage();
      await files.goto(ext.extUrl("files.html"));
      const partial = files.getByText("Partial capture", { exact: true });
      await partial.waitFor();
      assert.match(await partial.getAttribute("title"), /Expand all panes/);
    });
  });

  it("lets Escape cancel a selection and Enter expand just the highlighted list", perCapture, async () => {
    await withPage("", async (page, ext, popup) => {
      const picker = page.locator("#longshot-pane-picker");
      const cancelled = requestCapture(popup, "pick");
      await picker.waitFor();
      await page.keyboard.press("Escape");
      assert.match((await cancelled).error, /cancelled/i);
      assert.equal(await currentCapture(ext.worker), null);
      assert.equal(await picker.count(), 0);
      const picking = requestCapture(popup, "pick");
      await picker.waitFor();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      assert.deepEqual(await picking, { ok: true });
      const record = await currentCapture(ext.worker);
      assert.deepEqual([record.width, record.height, record.complete], [800, 1110, true]);
      assert.deepEqual(record.panes.map((p) => p.complete), [false, true, false, false]);
      const img = decodePng(png(record));
      assert.deepEqual(pixel(img, 420, 1070), [9, 202, 120, 255]);
      assert.deepEqual(pixel(img, 140, 75), [50, 59, 84, 255]);
      assert.equal(await picker.count(), 0);
      assert.deepEqual(await scrollPositions(page), [13, 26, 39, 52]);
    });
  });

  it("lets the popup close before the user clicks a panel on the page", perCapture, async () => {
    await withPage("", async (page, ext, popup) => {
      const before = await scrollPositions(page);
      await popup.locator("#paneMode").selectOption("pick");
      const closed = popup.waitForEvent("close");
      await popup.locator("#full").click();
      await closed;
      await page.locator("#longshot-pane-picker").waitFor();
      const editor = ext.context.waitForEvent("page", (p) => p.url().includes("editor.html"));
      await page.mouse.click(430, 280);
      await editor;
      const record = await currentCapture(ext.worker);
      assert.deepEqual(record.panes.map((pane) => pane.complete), [false, true, false, false]);
      assert.deepEqual(pixel(decodePng(png(record)), 420, 1070), [9, 202, 120, 255]);
      assert.deepEqual(await scrollPositions(page), before);
    });
  });

  it("restores an active scrolling panel after a tab switch and saves no image", perCapture, async () => {
    await withPage("", async (page, ext, popup) => {
      const other = await ext.context.newPage();
      await page.bringToFront();
      const pending = requestCapture(popup);
      await Promise.race([
        page.waitForFunction(() => document.querySelector("#matches section").scrollTop > 40),
        pending.then((response) => assert.fail("Capture finished before the switch: " + JSON.stringify(response))),
      ]);
      await other.bringToFront();
      const response = await pending;
      assert.equal(response.ok, false);
      assert.equal(await currentCapture(ext.worker), null);
      assert.deepEqual(await scrollPositions(page), [13, 26, 39, 52]);
      assert.equal(await page.locator("#longshot-capture-style").count(), 0);
    });
  });
});
