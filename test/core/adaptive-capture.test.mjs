import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runTiledCapture } from "../../extension/core/capture.js";
import { stitch } from "../../extension/core/stitch.js";

// Keep changes to the page distinct from the dimensions passed into the tiler.
function page(overrides = {}) {
  const dim = {
    scrollWidth: 400, scrollHeight: 900, viewportWidth: 400, viewportHeight: 300,
    scrollX: 0, scrollY: 42, ...overrides,
  };
  const now = { ...dim };
  const scrolls = [];
  const resets = [];
  let bars = {};
  const actions = {
    mode: "full", dim, delay: async () => {},
    scroll: async (x, y) => {
      scrolls.push([x, y]);
      now.scrollX = x;
      now.scrollY = y;
      return { x, y };
    },
    measure: async () => ({ ...now }),
    reset: async (orig) => { resets.push(orig); },
    hideChrome: async (hidden) => {
      bars = hidden;
      return hidden.bottom ? {} : { bottomRects: [{ x: 0, y: 270, w: 400, h: 30 }] };
    },
    captureTile: async () => bars.bottom ? "body" : "footer",
  };
  return { ...actions, now, scrolls, resets };
}

describe("adaptive capture", () => {
  it("moves pane joins inward only when measured coverage permits it, without extra tiles", async () => {
    for (const kind of ["overlap", "exact", "snapped"]) {
      const p = page({ crop: { x: 20, y: 50, w: 400, h: 300 }, scrollHeight: kind === "exact" ? 900 : 865 });
      const result = await runTiledCapture({
        ...p,
        scroll: (x, y) => p.scroll(x, kind === "snapped" && y === 296 ? 300 : y),
      });
      assert.equal(result.complete, true);
      assert.equal(result.tiles, 3);
      assert.equal(result.attempts, 3);
      assert.deepEqual(result.shots.map((s) => s.clip?.height ?? s.height),
        kind === "overlap" ? [298, 298, 300] : [300, 300, 300], kind);
    }
  });

  it("continues to a new bottom after scrolling loads more rows", async () => {
    const p = page({ scrollHeight: 500 });
    const result = await runTiledCapture({
      ...p,
      scroll: async (x, y) => {
        const pos = await p.scroll(x, y);
        if (y > 0) p.now.scrollHeight = 1150;
        return pos;
      },
    });
    assert.equal(result.fullH, 1150);
    assert.equal(result.dim.scrollHeight, 1150);
    assert.equal(p.dim.scrollHeight, 500);
    assert.deepEqual(result.shots.filter((s) => s.dataUrl === "footer").map((s) => s.y), [850]);
    assert.equal(result.complete, true);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(p.resets, [{ x: 0, y: 42 }]);
  });

  it("replaces the entire old footer row when growth happens while taking its second tile", async () => {
    const p = page({ scrollWidth: 800, scrollHeight: 600 });
    const result = await runTiledCapture({
      ...p,
      captureTile: async () => {
        if (p.now.scrollX === 400 && p.now.scrollY === 300) p.now.scrollHeight = 900;
        return p.captureTile();
      },
    });
    assert.equal(result.complete, true);
    assert.equal(result.fullH, 900);
    assert.deepEqual(result.shots.filter((s) => s.dataUrl === "footer").map((s) => [s.x, s.y]), [[0, 600], [400, 600]]);
    assert.equal(result.shots.filter((s) => s.bottomRects).length, 2);
    assert.equal(result.shots.filter((s) => s.y === 300 && s.dataUrl === "body").length, 2);
  });

  it("checks even a first, apparently single-viewport capture for newly loaded content", async () => {
    const p = page({ scrollHeight: 300 });
    const result = await runTiledCapture({
      ...p,
      captureTile: async () => {
        p.now.scrollHeight = 600;
        return p.captureTile();
      },
    });
    assert.deepEqual(result.shots.map((s) => [s.y, s.dataUrl]), [[0, "body"], [300, "footer"]]);
  });

  it("gives a deferred append at the end time to settle and captures the new footer", async () => {
    const p = page();
    let scheduled = false;
    const result = await runTiledCapture({
      ...p,
      captureTile: async () => {
        if (p.now.scrollY === 600) scheduled = true;
        return p.captureTile();
      },
      delay: async (ms) => {
        if (scheduled && ms > 0) p.now.scrollHeight = 1200;
      },
    });
    assert.equal(result.fullH, 1200);
    assert.deepEqual(result.shots.filter((s) => s.dataUrl === "footer").map((s) => s.y), [900]);
  });

  it("uses the visible crop instead of the layout height for both stepping and coverage", async () => {
    const p = page({ viewportHeight: 760, scrollHeight: 1800 });
    p.now.viewportHeight = 600;
    const result = await runTiledCapture(p);
    assert.equal(result.complete, true);
    assert.deepEqual(result.shots.map((s) => [s.y, s.height]), [[0, 600], [600, 600], [1200, 600]]);
  });

  it("trims an unreachable tail and reports the actual number of pixels still hidden", async () => {
    const p = page({ viewportHeight: 760, scrollHeight: 1800 });
    p.now.viewportHeight = 600;
    const result = await runTiledCapture({
      ...p,
      scroll: async (x, y) => p.scroll(x, Math.min(y, 1040)),
    });
    assert.equal(result.fullH, 1640);
    assert.equal(result.complete, false);
    assert.match(result.warnings.join(" "), /160px/);
  });

  it("recovers a jump after the adapter scrolls, using the settled position", async () => {
    const p = page();
    let jumped = false;
    const result = await runTiledCapture({
      ...p,
      scroll: async (x, y) => {
        const pos = await p.scroll(x, y);
        if (!jumped && y === 300) {
          jumped = true;
          p.now.scrollY = 600;
        }
        return pos;
      },
    });
    assert.ok(p.scrolls.filter(([, y]) => y === 300).length >= 2);
    assert.equal(result.complete, true);
    assert.deepEqual(result.shots.map((s) => s.y).sort((a, b) => a - b), [0, 300, 600]);
    assert.equal(result.shots.filter((s) => s.dataUrl === "footer").length, 1);
  });

  it("discards a tile if the scroller moves while waiting for the screenshot", async () => {
    const p = page();
    let jumped = false;
    const result = await runTiledCapture({
      ...p,
      captureTile: async () => {
        if (!jumped && p.now.scrollY === 300) {
          jumped = true;
          p.now.scrollY = 600;
        }
        return "row-" + p.now.scrollY;
      },
    });
    assert.equal(result.complete, true);
    assert.deepEqual(result.shots.map((s) => s.y).sort((a, b) => a - b), [0, 300, 600]);
    for (const shot of result.shots) assert.equal(shot.dataUrl, "row-" + shot.y);
  });

  it("excludes unreachable bands from the captured height even with a visible footer", async () => {
    const p = page();
    const result = await runTiledCapture({
      ...p,
      scroll: async (x, y) => p.scroll(x, y > 0 && y < 600 ? 600 : y),
    });
    assert.equal(result.fullH, 900);
    assert.equal(result.capturedHeight, 600);
    assert.equal(result.capturedWidth, 400);
    assert.deepEqual(result.gap, { x: 0, y: 300 });
    assert.equal(result.complete, false);
  });

  it("reports an interior hole even if every x and y position was reached on some other tile", async () => {
    const p = page({ scrollWidth: 800 });
    const result = await runTiledCapture({
      ...p,
      scroll: async (x, y) => p.scroll(x, x > 0 && y > 0 && y < 600 ? 600 : y),
    });
    assert.equal(result.fullH, 900);
    assert.equal(result.fullW, 800);
    assert.equal(result.capturedHeight, 900);
    assert.deepEqual(result.gap, { x: 400, y: 300 });
    assert.equal(result.complete, false);
    assert.match(result.warnings.join(" "), /400.*300/);
    assert.ok(p.scrolls.length < 20);
  });

  it("a panel refresh cannot spend its remaining attempts twice on repairs or late arrivals", async () => {
    for (const jump of [false, true]) {
      const p = page();
      const result = await runTiledCapture({
        ...p,
        maxAttempts: 3,
        scroll: async (x, y) => {
          if (jump) return p.scroll(x, y ? 600 : 0);
          if (y >= 300) p.now.scrollHeight = 1500;
          return p.scroll(x, y);
        },
      });
      assert.equal(result.complete, false);
      assert.equal(result.attempts, 3);
      assert.equal(p.scrolls.length, 3);
      assert.deepEqual(p.resets, [{ x: 0, y: 42 }]);
    }
  });

  it("stops an unbounded feed and restores the original scroll", async () => {
    const p = page();
    const result = await runTiledCapture({
      ...p,
      scroll: async (x, y) => {
        assert.ok(p.scrolls.length < 100, "failed to bound repeated growth");
        if (y + p.now.viewportHeight >= p.now.scrollHeight) p.now.scrollHeight += 300;
        return p.scroll(x, y);
      },
    });
    assert.equal(result.complete, false);
    assert.ok(result.warnings.length);
    assert.ok(result.fullH > p.dim.scrollHeight);
    assert.ok(result.fullH < p.now.scrollHeight);
    assert.deepEqual(p.resets, [{ x: 0, y: 42 }]);
  });

  it("bounds a single oversized lazy append as well as repeated increments", async () => {
    const p = page();
    const result = await runTiledCapture({
      ...p,
      scroll: async (x, y) => {
        assert.ok(p.scrolls.length < 100);
        if (y > 0) p.now.scrollHeight = 1_000_000;
        return p.scroll(x, y);
      },
    });
    assert.equal(result.complete, false);
    assert.ok(result.fullH < p.now.scrollHeight);
    assert.match(result.warnings.join(" "), /limit/);
  });

  it("rejects detached scroller measurements and still restores the page", async () => {
    const p = page();
    await assert.rejects(runTiledCapture({ ...p, measure: async () => null }), /visible|measure|scroller/);
    assert.deepEqual(p.resets, [{ x: 0, y: 42 }]);
  });

  it("restores once when measuring the scroller fails", async () => {
    const p = page();
    await assert.rejects(runTiledCapture({ ...p, measure: async () => { throw new Error("tab gone"); } }), /tab gone/);
    assert.deepEqual(p.resets, [{ x: 0, y: 42 }]);
  });
});

describe("measured tile stitching", () => {
  it("aligns adjacent edges at fractional device scale even when the crop rounded down", async () => {
    const draws = [];
    await stitch([0, 101, 202].map((y) => ({ x: 0, y, width: 100, height: 101, dataUrl: "image" })),
      { fullW: 100, fullH: 303, dpr: 1.25 }, {
        decode: async () => ({ width: 125, height: 126 }),
        createCanvas: () => ({ getContext: () => ({ drawImage: (...args) => draws.push(args.slice(1)) }) }),
      });
    // drawImage without a target size paints the decoded 126px directly.
    assert.deepEqual(draws.reverse().map(([, y, , h = 126]) => [y, h]), [[0, 126], [126, 127], [253, 126]]);
  });
});
