import assert from "node:assert/strict";
import { it } from "node:test";
import { fitLayout, layoutAtScale } from "../../extension/core/layout.js";
import { captureLayout } from "../../extension/core/panes.js";

const page = { fullW: 800, fullH: 600 };
const column = { fullW: 300, fullH: 1000, crop: { x: 20, y: 90, w: 300, h: 480 } };
const upper = { fullW: 400, fullH: 600, crop: { x: 340, y: 90, w: 400, h: 225 } };
const lower = { fullW: 400, fullH: 650, crop: { x: 340, y: 345, w: 400, h: 225 } };

it("replaces the growing panel once and reports any further arrival without chasing the feed", async () => {
  const panes = [0, 1].map((index) => {
    const frame = { x: index * 100, y: 0, w: 100, h: 50 };
    return { ...frame, frame, index, element: "#list-" + index, connected: true,
      scrollWidth: 100, scrollHeight: 100, clientWidth: 100, clientHeight: 50 };
  });
  const dim = { viewportWidth: 200, viewportHeight: 50, scrollWidth: 200, scrollHeight: 50, scrollX: 0, scrollY: 0 };
  let current = dim;
  let growth = 0;
  const visited = [];
  const result = await captureLayout({
    dim, plan: { panes, primary: 0 }, mode: "all", keepFrame: true,
    activate: (index) => {
      visited.push(index);
      return current = { ...dim, crop: panes[index].frame, viewportWidth: 100,
        scrollWidth: 100, scrollHeight: 100 + (index ? 0 : growth) };
    },
    inventory: () => {
      growth += 50;
      return [{ ...panes[0], scrollHeight: 100 + growth }, panes[1]];
    },
    delay() {}, restore() {}, hideChrome() {},
    scroll: (x, y) => { current = { ...current, scrollX: x, scrollY: y }; },
    measure: () => current,
    captureTile: () => "pass-" + visited.length,
  });
  assert.deepEqual(visited, [0, 1, 0]);
  assert.deepEqual(result.layers.map((layer) => layer.fullH), [50, 150, 100]);
  assert.deepEqual(result.layers[1].shots.map((s) => s.dataUrl), ["pass-3", "pass-3", "pass-3"]);
  assert.equal(result.complete, false);
  assert.deepEqual(result.panes.map((p) => p.hiddenY), [50, 0]);
  assert.match(result.warnings.join(" "), /list-0.*50px/);
});

it("shares space between columns, adds stacked panels and keeps the gap between them", () => {
  for (const panels of [[column, upper, lower], [lower, column, upper], [upper, lower, column]]) {
    const { width, height, boxes } = layoutAtScale([page, ...panels], 1);
    assert.deepEqual([width, height], [800, 1400]);
    const [left, top, bottom] = [column, upper, lower].map((layer) => boxes[panels.indexOf(layer)]);
    assert.equal(left.x, 20);
    assert.equal(top.y, left.y);
    assert.equal(top.x, bottom.x);
    assert.equal(top.y + upper.fullH + 30, bottom.y);
    assert.equal(bottom.y + lower.fullH, height - 30);
  }
});

it("allows a wide table to push an adjacent column right without pushing a stacked table twice", () => {
  const layers = [page, { ...column, fullW: 500 }, { ...upper, fullW: 600 }, { ...lower, fullW: 640 }];
  const { width, boxes } = layoutAtScale(layers, 1);
  assert.equal(width, 1240);
  assert.deepEqual(boxes.map((b) => b.x), [20, 540, 540]);
  assert.equal(boxes[2].x + 640, width - 60);
});

it("limits the entire dashboard including optional browser decoration before allocating", () => {
  const layers = [page, column, upper, lower];
  for (const dpr of [1, 1.25, 1.5, 2]) {
    for (const maxHeight of [32768, 1353, 720, 517]) {
      const { scale, layout } = fitLayout({ layers }, dpr, { maxHeight, maxWidth: 927 }, 86);
      assert.ok(layout.height + Math.round(86 * scale) <= maxHeight);
      assert.ok(layout.width <= 927);
      for (const [i, box] of layout.boxes.entries()) {
        assert.ok(box.width >= Math.round(layers[i + 1].fullW * dpr * scale));
        assert.ok(box.height >= Math.round(layers[i + 1].fullH * dpr * scale));
        assert.ok(box.y + box.height <= layout.height);
      }
    }
  }
});
