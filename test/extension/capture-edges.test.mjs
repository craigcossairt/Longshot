import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bindOverflowCapture, OVERFLOW_POLICY } from "../../extension/core/overflow.js";
import { installHideSession, HIDE_POLICY } from "../../extension/core/suppress.js";
import { clickAction, currentCapture, launchExtension, openPopup, requestCapture, samplePixels, serveFixtures, setSettings } from "./harness.mjs";

let server;
before(async () => { server = await serveFixtures(); });
after(() => server?.close());

async function withPage(fixture, fn) {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(server.url(fixture));
    await fn(ext, page);
  } finally { await ext.context.close(); }
}

describe("capture boundary and modal classification", { timeout: 180000 }, () => {
  for (const axis of ["x", "y"]) {
    it(`includes a fifteen-pixel modal overflow on the ${axis} axis`, async () => {
      await withPage(`modal-small-overflow.html?axis=${axis}`, async (ext, page) => {
        const popup = await openPopup(ext);
        assert.deepEqual(await requestCapture(popup), {ok:true});
        const record = await currentCapture(ext.worker);
        assert.deepEqual([record.width,record.height], axis === "x" ? [815,600] : [800,615]);
        const end = await page.evaluate(async ({dataUrl, axis}) => {
          const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
          const ctx = new OffscreenCanvas(bmp.width,bmp.height).getContext("2d");
          ctx.drawImage(bmp,0,0);
          return [...ctx.getImageData(axis === "x" ? 514 : 499, axis === "x" ? 379 : 394,1,1).data];
        }, {dataUrl:record.dataUrl,axis});
        assert.deepEqual(end,[47,111,79,255]);
      });
    });
  }

  it("retains the complete header and footer across modal tile columns", async () => {
    await withPage("modal-grid-bars.html", async (ext,page) => {
      const popup = await openPopup(ext);
      assert.deepEqual(await requestCapture(popup), {ok:true});
      const record = await currentCapture(ext.worker);
      assert.deepEqual([record.width,record.height],[1200,1000]);
      const bars = await page.evaluate(async (dataUrl) => {
        const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
        const ctx = new OffscreenCanvas(bmp.width,bmp.height).getContext("2d");
        ctx.drawImage(bmp,0,0);
        return [110,490,510,890].flatMap((x) => [90,770].map((y) => [...ctx.getImageData(x,y,1,1).data]));
      },record.dataUrl);
      assert.deepEqual(bars,Array.from({length:4},() => [[210,75,64,255],[52,86,171,255]]).flat());
    });
  });

  it("retains every pixel of absolute page content spanning a tile boundary", async () => {
    await withPage("capture-absolute-boundary.html", async (ext, page) => {
      const popup = await openPopup(ext);
      assert.deepEqual(await requestCapture(popup), { ok: true });
      const record = await currentCapture(ext.worker);
      assert.equal(record.height, 1800);
      const pixels = await samplePixels(page, record.dataUrl, [549, 550, 599, 600, 649, 650, 1799]);
      assert.deepEqual(pixels, [
        [255,255,255,255], [220,170,30,255], [220,170,30,255], [220,170,30,255],
        [220,170,30,255], [255,255,255,255], [47,111,79,255],
      ]);
    });
  });

  for (const fallback of [false, true]) {
    it(`distinguishes a pinned absolute dialog footer from scrolling content (${fallback ? "content fallback" : "shared installer"})`, async () => {
      await withPage("capture-absolute-boundary.html", async (ext, page) => {
        await page.evaluate(() => {
          const shell = document.createElement("div");
          shell.style.cssText = "position:fixed;left:80px;top:50px;width:600px;height:500px;background:white;";
          shell.innerHTML = '<div style="position:relative;overflow:auto;width:600px;height:500px"><div style="height:1000px"></div><div id="scrolled" style="position:absolute;top:450px;width:600px;height:100px;background:green"></div></div><div id="footer" style="position:absolute;bottom:0;width:600px;height:64px;background:blue"></div>';
          document.body.append(shell);
        });
        const opts = { top: false, bottom: true, barsOnly: true, anchor: { x: 80, y: 50, w: 600, h: 500 } };
        if (fallback) {
          await clickAction(ext);
          await ext.worker.evaluate(async ({ url, opts }) => {
            const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
            await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
            await chrome.tabs.sendMessage(tab.id, { type: "LONGSHOT_HIDE_CHROME", ...opts });
          }, { url: page.url(), opts });
        } else {
          await page.evaluate(installHideSession, HIDE_POLICY);
          await page.evaluate((opts) => globalThis.__longshotHide.hide(opts), opts);
        }
        const visibility = await page.evaluate(() => ["content", "scrolled", "footer"].map((id) => getComputedStyle(document.getElementById(id)).visibility));
        assert.deepEqual(visibility, ["visible", "visible", "hidden"]);
      });
    });
  }

  it("captures the long page behind a non-modal cookie dialog", async () => {
    await withPage("capture-cookie-dialog.html", async (ext, page) => {
      const popup = await openPopup(ext);
      assert.deepEqual(await requestCapture(popup), { ok: true });
      const record = await currentCapture(ext.worker);
      assert.equal(record.height, 1800);
      assert.deepEqual(await samplePixels(page, record.dataUrl, [1799]), [[47,111,79,255]]);
    });
  });

  it("distinguishes a modeless native dialog from showModal and explicit aria-modal", async () => {
    await withPage("capture-cookie-dialog.html", async (ext, page) => {
      await page.evaluate(() => {
        document.querySelector("#cookie").remove();
        const dialog = document.createElement("dialog");
        dialog.id = "native";
        dialog.textContent = "Dialog";
        document.body.append(dialog);
        dialog.show();
      });
      await page.evaluate(bindOverflowCapture, OVERFLOW_POLICY);
      assert.equal(await page.evaluate(() => globalThis.__longshotOverflow.find()), null);
      await page.evaluate(() => { const d = document.querySelector("#native"); d.close(); d.showModal(); });
      assert.deepEqual(await page.evaluate(() => globalThis.__longshotOverflow.find()), { kind: "modal", fits: true });
      await page.evaluate(() => { const d = document.querySelector("#native"); d.close(); d.show(); d.setAttribute("aria-modal", "true"); });
      assert.deepEqual(await page.evaluate(() => globalThis.__longshotOverflow.find()), { kind: "modal", fits: true });
    });
  });
});

// columns.html at 800x600: a 48px top bar over three columns (240 / 320 / 240).
// Only the middle box scrolls; it hides 1000px and ends in a green band. The
// left column ends in a light green footer block; the right column is blue.
describe("a scrolling box that is one column of the page", { timeout: 180000 }, () => {
  const TOP = [40, 44, 52, 255];
  const LEFT = [210, 75, 64, 255];
  const FOOT = [120, 200, 140, 255];
  const ROWS = [250, 220, 120, 255];
  const END = [47, 111, 79, 255];
  const RIGHT = [52, 86, 171, 255];
  const at = (page, dataUrl, points) => page.evaluate(async ({ dataUrl, points }) => {
    const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
    ctx.drawImage(bmp, 0, 0);
    return points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
  }, { dataUrl, points });

  it("captures the page as shown, not the box alone", async () => {
    await withPage("columns.html", async (ext, page) => {
      const popup = await openPopup(ext);
      assert.deepEqual(await requestCapture(popup), { ok: true });
      const record = await currentCapture(ext.worker);
      assert.deepEqual([record.width, record.height], [800, 600]);
      assert.deepEqual(await at(page, record.dataUrl, [[400, 20], [120, 300], [120, 590], [380, 300], [700, 300]]),
        [TOP, LEFT, FOOT, ROWS, RIGHT]);
    });
  });

  it("lengthens the box in place with Lengthen panes in place", async () => {
    await withPage("columns.html", async (ext, page) => {
      await setSettings(ext.worker, { paneInPlace: true });
      const popup = await openPopup(ext);
      assert.deepEqual(await requestCapture(popup), { ok: true });
      const record = await currentCapture(ext.worker);
      assert.deepEqual([record.width, record.height], [800, 1600]);
      // The columns beside the box are lengthened with it; the left footer
      // stays at the bottom, and the box shows its last rows where it sits.
      assert.deepEqual(await at(page, record.dataUrl, [[400, 20], [120, 300], [120, 1200], [120, 1590], [380, 300], [380, 1585], [700, 1000], [700, 1590]]),
        [TOP, LEFT, LEFT, FOOT, ROWS, END, RIGHT, RIGHT]);
      assert.equal(await page.locator("#box").evaluate((el) => el.scrollTop), 0, "the box is put back");
    });
  });
});
