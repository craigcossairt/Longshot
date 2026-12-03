import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OVERFLOW_POLICY,
  overflowScore,
  pageScrollScore,
  pickOverflowScroller,
} from "../../extension/core/overflow.js";

const viewport = { width: 1280, height: 800 };

describe("pickOverflowScroller", () => {
  it("keeps a tall document when that is the main scroller", () => {
    const page = { scrollWidth: 1280, scrollHeight: 5000 };
    const sidebar = {
      scrollWidth: 240,
      scrollHeight: 2000,
      clientWidth: 240,
      clientHeight: 800,
    };
    const picked = pickOverflowScroller({ page, candidates: [sidebar], viewport });
    assert.equal(picked, null);
    assert.ok(pageScrollScore(page, viewport) > overflowScore(sidebar, viewport));
  });

  it("picks a large overflow pane when the page itself does not scroll", () => {
    const page = { scrollWidth: 1280, scrollHeight: 800 };
    const feed = {
      scrollWidth: 960,
      scrollHeight: 4200,
      clientWidth: 960,
      clientHeight: 760,
    };
    const picked = pickOverflowScroller({ page, candidates: [feed], viewport });
    assert.equal(picked, feed);
  });

  it("ignores a tiny overflow widget", () => {
    const page = { scrollWidth: 1280, scrollHeight: 800 };
    const widget = {
      scrollWidth: 80,
      scrollHeight: 400,
      clientWidth: 80,
      clientHeight: 80,
    };
    assert.equal(overflowScore(widget, viewport), 0);
    const picked = pickOverflowScroller({ page, candidates: [widget], viewport });
    assert.equal(picked, null);
  });

  it("uses OVERFLOW_POLICY thresholds", () => {
    const almost = {
      scrollWidth: 1280,
      scrollHeight: 800 + OVERFLOW_POLICY.minExtra - 1,
      clientWidth: 1280,
      clientHeight: 800,
    };
    assert.equal(overflowScore(almost, viewport), 0);
  });
});

describe("minimum pane width", () => {
  const page = { scrollWidth: 1280, scrollHeight: 800 };
  // One column of three: tall enough to count, but not the page's main content.
  const column = { scrollWidth: 470, scrollHeight: 3000, clientWidth: 470, clientHeight: 730 };

  it("takes a pane only when it is at least half the window wide", () => {
    assert.equal(OVERFLOW_POLICY.minWidthRatio, 0.5);
    assert.equal(overflowScore(column, viewport), 0);
    assert.equal(pickOverflowScroller({ page, candidates: [column], viewport }), null);
  });

  it("takes a pane of any width when the policy allows it", () => {
    assert.equal(pickOverflowScroller({ page, candidates: [column], viewport }, { ...OVERFLOW_POLICY, minWidthRatio: 0 }), column);
  });
});

describe("vertical overflow policy (engine grow)", () => {
  const page = { scrollWidth: 1280, scrollHeight: 800 };
  // A full-height pane hiding 1000px, and a wide table's scroller inside it.
  const pane = { scrollWidth: 1265, scrollHeight: 1800, clientWidth: 1265, clientHeight: 800 };
  const table = { scrollWidth: 5265, scrollHeight: 485, clientWidth: 1265, clientHeight: 485 };

  it("is off by default, so sideways overflow still counts", () => {
    assert.equal(OVERFLOW_POLICY.vertical, false);
    assert.equal(pickOverflowScroller({ page, candidates: [pane, table], viewport }), table);
  });

  it("scores hidden height only when set", () => {
    const policy = { ...OVERFLOW_POLICY, vertical: true };
    assert.equal(overflowScore(table, viewport, policy), 0);
    assert.equal(pageScrollScore({ scrollWidth: 5000, scrollHeight: 800 }, viewport, policy), 0);
    assert.equal(pickOverflowScroller({ page, candidates: [pane, table], viewport }, policy), pane);
  });
});
