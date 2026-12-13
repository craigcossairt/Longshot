import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { captureOnPage, EXIT } from "@craigcossairt/longshot";
import { checkAccents, checkDashboard, scrollPositions } from "../helpers/dashboard.mjs";
import { checkScrollResult, checkFrame } from "../helpers/adaptive.mjs";
import { decodePng, pixel } from "../helpers/png.mjs";

let browser;
before(async () => {
  const channel = process.env.LONGSHOT_CHANNEL || "chrome";
  browser = await chromium.launch({ headless: true, ...(channel === "chromium" ? {} : { channel }) });
});
after(() => browser?.close());
for (const [query, height] of [["snap", 1848], ["snap&document", 1848], ["delayed", 1648],
  ["delayed&document", 1648], ["tall", 1848], ["clipped", 2040], ["frame", 600]]) {
  it("checks real scroll positions and late updates on " + query, async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    try {
      await page.goto(new URL("../fixtures/capture-adaptive.html?" + query, import.meta.url).href);
      const state = () => page.evaluate(() => [scrollY, document.querySelector("main")?.scrollTop, document.querySelector(".clipped main")?.clientHeight,
        getComputedStyle(document.documentElement).scrollSnapType, document.querySelector("main")?.style.getPropertyPriority("scroll-snap-type")]);
      const original = await state();
      if (query === "frame") {
        const shot = await captureOnPage(page, { fullPage: false });
        checkFrame(shot.buffer);
      } else {
        const shot = await captureOnPage(page, { panes: "all", requireComplete: true });
        checkScrollResult(shot.buffer, height);
      }
      assert.deepEqual(await state(), original);
    } finally { await page.close(); }
  });
}
async function withDashboard(query, run, dpr = 1) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: dpr });
  try {
    await page.goto(new URL("../fixtures/dashboard.html" + query, import.meta.url).href);
    await run(page);
  } finally { await page.close(); }
}

it("captures all four scrolling lists in their own columns and restores their scroll", async () => {
  await withDashboard("", async (page) => {
    const result = await captureOnPage(page, { panes: "all", requireComplete: true });
    checkDashboard(result.buffer);
    assert.deepEqual(await scrollPositions(page), [13, 26, 39, 52]);
    assert.deepEqual(result.panes.map((p) => p.capturedHeight), [720, 990, 560, 640]);
    assert.equal(new Set(result.panes.map((p) => p.element)).size, 4);
    assert.deepEqual(result.verdict.panes, result.panes);
    assert.ok(result.panes.every((p) => p.complete && !p.hiddenX && !p.hiddenY));
  });
});

it("keeps a fixed central column visible on every tile", async () => {
  await withDashboard("?fixed", async (page) => {
    const result = await captureOnPage(page, { panes: "all", requireComplete: true });
    checkDashboard(result.buffer);
  });
});

it("handles a wide central column at fractional device scale", async () => {
  await withDashboard("?wide", async (page) => {
    const result = await captureOnPage(page, { wholeShell: true });
    checkDashboard(result.buffer, { wide: true, scale: 1.25 });
  }, 1.25);
});

it("recomputes the final layout when the centre list grows by 600px", async () => {
  await withDashboard("?arrivals", async (page) => {
    const result = await captureOnPage(page, { panes: "all", requireComplete: true });
    checkDashboard(result.buffer, { arrivals: true });
    assert.equal(result.panes[1].capturedHeight, 1590);
  });
});

it("revisits Live when it grows while Online is scrolling", async () => {
  await withDashboard("?late", async (page) => {
    const result = await captureOnPage(page, { panes: "all", requireComplete: true });
    assert.equal(result.panes[2].capturedHeight, 740);
    checkDashboard(result.buffer, { late: true });
    assert.deepEqual(await scrollPositions(page), [13, 26, 39, 52]);
  });
});

it("reports a previously short sibling which starts overflowing while another pane is being captured", async () => {
  await withDashboard("?filtered", async (page) => {
    await page.evaluate(() => {
      const matches = document.querySelector("#matches section");
      matches.addEventListener("scroll", () => {
        if (matches.scrollTop > 100) document.querySelector("#online").style.setProperty("--length", "620px");
      });
    });
    await assert.rejects(captureOnPage(page, { panes: "all", requireComplete: true }), (error) => {
      assert.equal(error.code, EXIT.INCOMPLETE);
      const late = error.result.panes.find((p) => p.reason === "appeared");
      assert.match(late.element, /online/);
      assert.ok(late.hiddenY > 0);
      assert.match(error.result.warnings.join(" "), /started scrolling/);
      return true;
    });
  });
});

it("keeps decorative accents narrow beside a scrolling grid", async () => {
  await withDashboard("?accents", async (page) => {
    const result = await captureOnPage(page, { panes: "all", requireComplete: true });
    assert.equal(result.tiles, 7, "one viewport and a 2 by 3 tile grid");
    checkAccents(result.buffer);
  });
});

it("keeps non-scrolling siblings intact after a filter removes two lists", async () => {
  await withDashboard("?filtered", async (page) => {
    const result = await captureOnPage(page, { panes: "all", requireComplete: true });
    checkDashboard(result.buffer, { filtered: true });
    assert.equal(result.panes.length, 2);
  });
});

it("reports incomplete automatic and native shots and honours explicit preserve and select", async () => {
  await withDashboard("", async (page) => {
    for (const engine of ["tiled", "native"]) {
      await assert.rejects(captureOnPage(page, { engine, requireComplete: true }), (error) => {
        assert.equal(error.code, EXIT.INCOMPLETE);
        assert.deepEqual(error.result.panes.map((p) => p.hiddenY), [240, 510, 335, 415]);
        assert.equal(error.result.complete, false);
        assert.equal(error.result.height, 600);
        return true;
      });
    }
    const preserved = await captureOnPage(page, { panes: "preserve", requireComplete: true });
    assert.equal(preserved.height, 600);
    assert.ok(preserved.panes.every((p) => p.reason === "preserved"));
    const single = await captureOnPage(page, { paneSelector: "#matches section", requireComplete: true });
    assert.deepEqual([single.width, single.height], [800, 1110]);
    assert.deepEqual(single.panes.map((p) => p.complete), [false, true, false, false]);
    assert.deepEqual(pixel(decodePng(single.buffer), 420, 1070), [9, 202, 120, 255]);
    for (const [paneSelector, code] of [["#ranks [", EXIT.ARGS], [".missing", EXIT.TARGET], ["section", EXIT.TARGET]]) {
      await assert.rejects(captureOnPage(page, { paneSelector }), { code });
    }
    assert.deepEqual(await scrollPositions(page), [13, 26, 39, 52]);
  });
});

it("grow follows both short stacked panels, including at a height cap", async () => {
  await withDashboard("", async (page) => {
    const capped = await captureOnPage(page, { engine: "grow", panes: "all", growMax: 1110 });
    assert.equal(capped.complete, false);
    assert.deepEqual(capped.panes.map((p) => p.hiddenY), [0, 0, 80, 160]);
    const result = await captureOnPage(page, { engine: "grow", panes: "all", requireComplete: true });
    assert.equal(result.panes.length, 4);
    assert.ok(result.panes.every((p) => p.complete));
    assert.deepEqual(await scrollPositions(page), [13, 26, 39, 52]);
    assert.deepEqual(page.viewportSize(), { width: 800, height: 600 });
  });
});
