import assert from "node:assert/strict";
import { decodePng, pixel } from "./png.mjs";

export function checkDashboard(bytes, { scale = 1, wide = false, filtered = false, arrivals = false, late = false } = {}) {
  const png = decodePng(bytes);
  const at = (x, y) => pixel(png, Math.floor(x * scale), Math.floor(y * scale));
  const shift = late ? 180 : 0;
  const height = arrivals ? 1710 : filtered ? 1110 : 1350 + shift;
  assert.equal(png.width, Math.round(800 * scale));
  // Each stacked pane can round its own edge at fractional DPR.
  assert.ok(Math.abs(png.height - height * scale) <= 0.5, `height ${png.height} differs from ${height * scale}`);
  const [left, mid, right] = wide ? [80, 380, 700] : [140, 420, 680];
  assert.deepEqual(at(250, 40), [38, 47, 73, 255], "page masthead");
  assert.deepEqual(at(left, 85), [50, 59, 84, 255], "leaderboard heading");
  assert.deepEqual(at(left, filtered ? 200 : 800), [239, 65, 54, 255], "last leaderboard entry");
  assert.deepEqual(at(mid, arrivals ? 1670 : 1070), [9, 202, 120, 255], "last match");
  assert.deepEqual(at(right, 640 + shift), [22, 130, 221, 255], "last live game");
  assert.deepEqual(at(right, 665 + shift), [150, 111, 28, 255], "online heading moves below live");
  assert.deepEqual(at(right, filtered ? 790 : 1310 + shift), [235, 73, 179, 255], "last online player");
  assert.deepEqual(at(mid, height - 8), [38, 47, 73, 255], "footer");
  let sticky = 0;
  for (let y = 0; y < png.height; y++) {
    const [r, g, b] = pixel(png, Math.floor(mid * scale), y);
    if (r === 186 && g === 104 && b === 200) sticky++;
  }
  assert.ok(Math.abs(sticky - 30 * scale) <= 1, `sticky match header occupied ${sticky} rows`);
  for (let i = 3; i < png.data.length; i += 4) {
    if (png.data[i] !== 255) assert.fail("Transparent gap at output pixel " + Math.floor(i / 4));
  }
}

export function checkAccents(bytes) {
  const img = decodePng(bytes);
  assert.deepEqual([img.width, img.height], [940, 1110]);
  const isGold = (x, y) => pixel(img, x, y).join(",") === "237,173,38,255";
  const rows = Array.from({ length: img.height }, (_, i) => i).filter((y) => isGold(267, y));
  const columns = Array.from({ length: img.width }, (_, i) => i).filter((x) => isGold(x, 35));
  assert.equal(rows.length, 1, "the bottom accent remains one pixel tall");
  assert.equal(columns.length, 1, "the right accent remains one pixel wide");
  assert.equal(rows[0], 1079);
  assert.equal(columns[0], 699);
  assert.deepEqual(pixel(img, 150, 532), [239, 65, 54, 255], "extra space follows the last ranking");
  assert.deepEqual(pixel(img, 420, 1070), [9, 202, 120, 255]);
  const isPink = (x, y) => pixel(img, x, y).join(",") === "212,56,190,255";
  assert.deepEqual(Array.from({ length: img.height }, (_, y) => y).filter((y) => isPink(425, y)),
    [1078, 1079], "the panel frame only appears at the bottom");
  assert.deepEqual(Array.from({ length: img.width }, (_, x) => x).filter((x) => isPink(x, 255)),
    [698, 699], "the panel frame only appears on the right");
}

export function scrollPositions(page) {
  return page.locator(".panel-body").evaluateAll((items) => items.map((item) => item.scrollTop));
}
