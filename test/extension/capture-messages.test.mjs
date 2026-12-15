import assert from "node:assert/strict";
import { it } from "node:test";
import { launchExtension } from "./harness.mjs";
import { captureMessages } from "../../extension/capture-messages.js";

it("keeps distinct problems readable without printing selectors, coordinates or internal limits", () => {
  const warnings = [
    "section#panel — Tiled capture left 1px hidden below.",
    "section.other — Tiled capture left 400px hidden below.",
    "div#messages (overlapping) left 200px vertically and 0px horizontally uncaptured.",
    "section:nth-of-type(2) (nested) left 100px vertically and 0px horizontally uncaptured.",
    "div#notes started scrolling during capture. Try again once the page settles.",
    "div#feed — Tiled capture stopped because the page kept changing or exceeded the additional tile limit.",
    "article#log — Tiled capture could not reach content at x=5, y=20.",
  ];
  const messages = captureMessages({ warnings });
  assert.equal(messages.length, 5);
  assert.match(messages.join(" "), /Expand selected pane/);
  assert.match(messages.join(" "), /bottom edge/);
  assert.doesNotMatch(messages.join(" "), /thin|px|section[.:]|#|nth-of-type|Tiled|tile limit|x=|y=| — /);
  assert.deepEqual(captureMessages({ complete: true }), []);
  assert.equal(captureMessages({ complete: false }).length, 1);
});

it("shows one plain warning for repeated selector diagnostics in previously saved captures", async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(ext.extUrl("files.html"));
    const diagnostic = "Tiled capture left 1px hidden to the right.";
    const warnings = [
      diagnostic,
      "div.min-h-dvh > main.mx-auto > section:nth-of-type(1) > div.flex.gap-2\\.5 — " + diagnostic,
      "div#feed > section:nth-of-type(2) — " + diagnostic,
    ];
    const id = await page.evaluate(async (warnings) => {
      const canvas = document.createElement("canvas");
      const record = await (await import("./history.js")).longshotPushHistory({
        title: "A page with multiple columns", dataUrl: canvas.toDataURL(),
        width: canvas.width, height: canvas.height, createdAt: Date.now(), format: "png", complete: false, warnings,
      });
      return record.id;
    }, warnings);
    await page.goto(ext.extUrl("editor.html?id=" + id));
    const banner = page.getByRole("status", { name: "Capture warnings" });
    await banner.waitFor();
    assert.equal(await banner.locator("strong").textContent(), "Partial capture");
    assert.deepEqual(await banner.locator("li").allTextContents(), ["A thin strip is missing along the right edge."]);
    await page.locator('a[href="files.html"]').click();
    const partial = page.getByText("Partial capture", { exact: true });
    assert.equal(await partial.getAttribute("title"), "A thin strip is missing along the right edge.");
    const record = await page.evaluate(async (id) => (await import("./history.js")).longshotHistoryGet(id), id);
    assert.deepEqual(record.warnings, warnings, "displaying old diagnostics must not rewrite the saved capture");
  } finally {
    await ext.context.close();
  }
});
