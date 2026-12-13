import assert from "node:assert/strict";
import { decodePng, pixel } from "./png.mjs";

export function checkScrollResult(bytes, height) {
  const png = decodePng(bytes);
  assert.equal(png.height, height);
  const end = height === 2040 ? height - 192 : height;
  assert.deepEqual(pixel(png, 400, end - 10), [36, 180, 116, 255], "end marker");
  if (height > end) assert.deepEqual(pixel(png, 400, height - 1), [236, 223, 219, 255], "below the clipped frame");
  for (let y = 0; y < height; y++) {
    const rgba = pixel(png, 400, y);
    if (rgba[3] !== 255) assert.fail("Gap at y=" + y);
  }
}

export function checkFrame(bytes) {
  const png = decodePng(bytes);
  assert.deepEqual([png.width, png.height], [800, 600]);
  assert.deepEqual(pixel(png, 400, 150), [57, 93, 184, 255], "frame");
  assert.deepEqual(pixel(png, 400, 180), [36, 180, 116, 255], "footer immediately below frame");
}
