import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildVerdict, compareToBaseline, compareVerdict, parseBaseline } from "../../cli/verdict.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
// A verdict written by Longshot 1.5.0 (before finalUrl and scroller existed).
const OLD = readFileSync(join(root, "test/fixtures/verdict-1.5.0.json"), "utf8");
const old = JSON.parse(OLD);

const pane = { kind: "pane", element: "div#pane", scrollHeight: 2100, clientHeight: 552 };

function current(overrides = {}) {
  return buildVerdict({
    path: "capture.png",
    width: old.width,
    height: old.height,
    format: old.format,
    bytes: 1,
    engine: old.engine,
    tiles: old.tiles,
    url: old.url,
    finalUrl: old.url,
    scroller: pane,
    sha256: "0",
    regions: old.regions,
    ...overrides,
  });
}

describe("verdict finalUrl and scroller", () => {
  it("records finalUrl and scroller", () => {
    const verdict = current();
    assert.equal(verdict.finalUrl, old.url);
    assert.deepEqual(verdict.scroller, pane);
  });

  it("records a null scroller for non-scrolling captures", () => {
    assert.equal(current({ scroller: null }).scroller, null);
  });

  it("still compares a 1.5.0 baseline, and says what it could not check", () => {
    const cmp = compareToBaseline(current(), OLD);
    assert.equal(cmp.divergesFromBaseline, false, cmp.reasons.join("; "));
    assert.ok(cmp.notes.some((note) => /scroller/.test(note) && /not compared/.test(note)), cmp.notes.join("; "));
    assert.ok(cmp.notes.some((note) => /finalUrl/.test(note)), cmp.notes.join("; "));
  });

  it("still detects real changes against a 1.5.0 baseline", () => {
    const cmp = compareToBaseline(current({ height: old.height + 10 }), OLD);
    assert.equal(cmp.divergesFromBaseline, true);
  });

  it("has no notes when both verdicts carry the new fields", () => {
    const cmp = compareVerdict(current(), current());
    assert.equal(cmp.divergesFromBaseline, false);
    assert.deepEqual(cmp.notes, []);
  });

  it("diverges when the capture followed a different scroller", () => {
    const docScroller = { kind: "document", element: "html", scrollHeight: 2100, clientHeight: 600 };
    const cmp = compareVerdict(current({ scroller: docScroller }), current());
    assert.equal(cmp.divergesFromBaseline, true);
    assert.ok(cmp.reasons.some((r) => /scroller changed/.test(r) && /document/.test(r)), cmp.reasons.join("; "));
    const moved = compareVerdict(current({ scroller: { ...pane, element: "main#other" } }), current());
    assert.equal(moved.divergesFromBaseline, true);
    const gone = compareVerdict(current({ scroller: null }), current());
    assert.equal(gone.divergesFromBaseline, true);
  });

  it("diverges when the final URL changed", () => {
    const cmp = compareVerdict(current({ finalUrl: "https://app.test/login" }), current());
    assert.equal(cmp.divergesFromBaseline, true);
    assert.ok(cmp.reasons.some((r) => /finalUrl changed/.test(r)));
  });

  it("rejects a baseline whose new fields are malformed", () => {
    for (const patch of [{ scroller: "document" }, { scroller: { kind: "pane" } }, { scroller: { ...pane, kind: "?" } }, { finalUrl: 3 }]) {
      const parsed = parseBaseline(JSON.stringify({ ...old, ...patch }));
      assert.match(parsed.error || "", /baseline unreadable/, JSON.stringify(patch));
    }
  });
});
