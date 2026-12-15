import assert from "node:assert/strict";
import { it } from "node:test";
import { clickAction, currentCapture, launchExtension, openPopup, requestCapture, serveFixtures, setSettings } from "./harness.mjs";

it("only sees the page invoked by the user and loses access after leaving that site", { timeout: 60000 }, async () => {
  const server = await serveFixtures();
  const ext = await launchExtension();
  try {
    const other = await ext.context.newPage();
    await other.goto(server.url("sticky.html"));
    const page = await ext.context.newPage();
    await page.goto(server.url("capture-near-footer.html"));
    const visibleUrls = () => ext.worker.evaluate(async () =>
      (await chrome.tabs.query({})).map((tab) => tab.url).filter((url) => url?.startsWith("http")));
    assert.deepEqual(await visibleUrls(), [], "no standing website or tab access");
    const popup = await openPopup(ext);
    assert.deepEqual(await visibleUrls(), [page.url()], "a second tab on the same site is still private");
    assert.deepEqual(await requestCapture(popup, "full"), { ok: true });
    const record = await currentCapture(ext.worker);
    assert.equal(record.url, page.url());
    assert.equal(record.height, 601);
    await page.goto(server.url("sticky.html").replace("127.0.0.1", "localhost"));
    assert.deepEqual(await visibleUrls(), [], "a new site needs a new invocation");
  } finally {
    await ext.context.close();
    server.close();
  }
});

it("captures with a single toolbar click without permanent site access", { timeout: 60000 }, async () => {
  const server = await serveFixtures();
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(server.url("capture-near-footer.html"));
    await setSettings(ext.worker, { oneClickCapture: true });
    for (let i = 0; i < 100 && await ext.worker.evaluate(() => chrome.action.getPopup({})); i++) {
      await page.waitForTimeout(50);
    }
    assert.equal(await ext.worker.evaluate(() => chrome.action.getPopup({})), "");
    const editor = ext.context.waitForEvent("page", (p) => p.url().startsWith(ext.extUrl("editor.html")));
    await clickAction(ext);
    await editor;
    const record = await currentCapture(ext.worker);
    assert.equal(record.url, page.url());
    assert.equal(record.height, 601);
    assert.equal(record.complete, true);
  } finally {
    await ext.context.close();
    server.close();
  }
});
