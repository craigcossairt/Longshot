import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { capture } from "../../cli/playwright-adapter.mjs";
import { currentCapture, launchExtension, openPopup, requestCapture, samplePixels, serveFixtures } from "./harness.mjs";

const RED = [200, 40, 40, 255], BLUE = [40, 40, 200, 255], GREEN = [20, 140, 60, 255], PURPLE = [120, 20, 140, 255], WHITE = [255, 255, 255, 255];
// Each 750px pinned stage closes to the 450px its picture fills.
const HEIGHT = 450 + 900 + 450 + 600;
const EXPECTED = [
  [10, RED], [220, BLUE], [440, RED], // first stage, once
  [455, GREEN], [545, GREEN], [555, WHITE], [740, WHITE], // settled in place
  [755, PURPLE], [845, PURPLE],
  [1055, GREEN], [1145, GREEN], [1155, WHITE],
  [1355, RED], [1570, BLUE], [1795, RED], // second stage, no longer missing
  [1805, GREEN], [1895, GREEN], [1905, WHITE], [HEIGHT - 1, WHITE],
];

const tmp = mkdtempSync(join(tmpdir(), "longshot-effects-"));
let server;
before(async () => { server = await serveFixtures(); });
after(() => {
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("scroll-linked pages", { timeout: 120000 }, () => {
  it("captures pinned and scroll-linked content once, settled, and restores the page", async () => {
    const ext = await launchExtension();
    try {
      const page = await ext.context.newPage();
      await page.goto(server.url("scroll-effects.html"));
      const html = () => page.evaluate(() => [document.querySelector("#hero").outerHTML, document.adoptedStyleSheets.length,
        document.querySelectorAll("[data-longshot-settled]").length, document.documentElement.scrollHeight, scrollY]);
      await page.evaluate(() => scrollTo(0, 500));
      const original = await html();
      const popup = await openPopup(ext);
      assert.deepEqual(await requestCapture(popup), { ok: true });
      const record = await currentCapture(ext.worker);
      assert.equal(record.height, HEIGHT);
      const pixels = await samplePixels(page, record.dataUrl, EXPECTED.map(([y]) => y));
      assert.deepEqual(pixels.map((p, i) => [EXPECTED[i][0], p]), EXPECTED);
      assert.deepEqual(await html(), original);
    } finally {
      await ext.context.close();
    }
  });

  it("does not hold a one-time reveal in its hidden look", async () => {
    const ext = await launchExtension();
    try {
      const page = await ext.context.newPage();
      // Taller than the screen, and revealed part-way through the first look ahead
      // or between two tiles, so its hidden look is the first one recorded.
      for (const at of [100, 700]) {
        const url = server.url(`late-reveal.html?at=${at}`);
        const out = join(tmp, `reveal-${at}.png`);
        const shot = await capture({ out, url, fullPage: true, viewport: { width: 800, height: 600 }, channel: "chromium" });
        assert.equal(shot.height, 2600);
        const pixels = await samplePixels(page, `data:image/png;base64,${readFileSync(out).toString("base64")}`, [700, 1300, 1900, 2500]);
        assert.deepEqual(pixels, Array(4).fill(GREEN), `revealed at ${at}`);
      }
    } finally {
      await ext.context.close();
    }
  });

  for (const fast of [false, true]) {
    it(`gives the command line the same picture${fast ? " with --fast" : ""}`, async () => {
      const out = join(tmp, `${fast}.png`);
      const shot = await capture({ out, url: server.url("scroll-effects.html"), fullPage: true, fast,
        viewport: { width: 800, height: 600 }, channel: "chromium" });
      const ext = await launchExtension();
      try {
        const page = await ext.context.newPage();
        assert.equal(shot.height, HEIGHT);
        const pixels = await samplePixels(page, `data:image/png;base64,${readFileSync(out).toString("base64")}`, EXPECTED.map(([y]) => y));
        assert.deepEqual(pixels.map((p, i) => [EXPECTED[i][0], p]), EXPECTED);
      } finally {
        await ext.context.close();
      }
    });
  }
});
