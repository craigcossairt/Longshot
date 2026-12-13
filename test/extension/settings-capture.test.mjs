import assert from "node:assert/strict";
import { it } from "node:test";
import { currentCapture, launchExtension, openPopup, requestCapture, setSettings } from "./harness.mjs";
import { decodePng, pixel } from "../helpers/png.mjs";

it("captures Settings from top to bottom, with another extension tab open, and restores the original scroll", { timeout: 120000 }, async () => {
  const ext = await launchExtension();
  try {
    await setSettings(ext.worker, { paneInPlace: true });
    const other = await ext.context.newPage();
    await other.goto(ext.extUrl("editor.html"));
    const page = await ext.context.newPage();
    await page.goto(ext.extUrl("options.html"));
    await page.waitForFunction(() => document.querySelector("#paneInPlace").checked);
    const target = await page.evaluate(() => {
      const button = document.getElementById("reset");
      button.style.background = "#66cc88";
      const rect = button.getBoundingClientRect();
      scrollTo(0, 412);
      return { x: Math.round(rect.x + 10), y: Math.round(rect.y + 10), height: document.documentElement.scrollHeight };
    });
    const popup = await openPopup(ext);
    assert.deepEqual(await requestCapture(popup, "full"), { ok: true });
    const record = await currentCapture(ext.worker);
    assert.equal(record.height, target.height);
    const result = decodePng(Buffer.from(record.dataUrl.split(",")[1], "base64"));
    assert.deepEqual(pixel(result, target.x, target.y), [102, 204, 136, 255]);
    assert.equal(await page.evaluate(() => scrollY), 412);
  } finally { await ext.context.close(); }
});
