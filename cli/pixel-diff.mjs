import { CANVAS_MAX_AREA, CANVAS_MAX_SIDE } from "../extension/core/fit.js";
import { compareVerdict } from "./verdict.mjs";

// The Longshot PDF writer wraps one JPEG in a single DCTDecode image object.
// Extract precisely that object rather than interpreting a PDF or rendering
// user-authored page content when comparing two Longshot reports.
function imageBytes(shot) {
  if (!(shot.buffer instanceof Uint8Array)) throw new TypeError("Both captures must include image bytes");
  if (shot.format !== "pdf") return shot.buffer;
  const bytes = Buffer.from(shot.buffer.buffer, shot.buffer.byteOffset, shot.buffer.byteLength);
  const header = bytes.toString("ascii", 0, 2048);
  const marker = /\/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/.exec(header);
  if (!marker) throw new Error("Expected a Longshot PDF");
  const start = marker.index + marker[0].length;
  const end = start + Number(marker[1]);
  if (end > bytes.length || bytes.toString("ascii", end, end + 10) !== "\nendstream") {
    throw new Error("Longshot PDF image is incomplete");
  }
  return bytes.subarray(start, end);
}

// Executed only in a separate, blank page. Baseline pixels never enter the
// captured site's execution context. Limit per-band readback memory for tall
// captures. The output canvas is allocated only when requested.
async function diffInPage({ current, baseline, checks, diff, maxSide, maxArea }) {
  const decode = async ({ data, width, height }) => {
    const image = await createImageBitmap(new Blob([data]));
    if (image.width !== width || image.height !== height) throw new Error("Image dimensions differ from its verdict");
    return image;
  };
  const before = await decode(baseline);
  const after = await decode(current);
  const width = Math.max(after.width, before.width);
  const height = Math.max(after.height, before.height);
  if (width > maxSide || height > maxSide || (diff && width * height > maxArea)) {
    throw new Error("The combined image dimensions exceed canvas limits");
  }
  const bandHeight = Math.min(height, Math.max(1, Math.floor(1024 * 1024 / width)));
  const scratch = new OffscreenCanvas(width, bandHeight).getContext("2d", { willReadFrequently: true });
  const output = diff ? new OffscreenCanvas(width, height) : null;
  const ctx = output?.getContext("2d");
  const read = (image, y, h) => {
    scratch.clearRect(0, 0, width, h);
    scratch.drawImage(image, 0, -y);
    return scratch.getImageData(0, 0, width, h);
  };
  const regionChecks = checks.map((rect) => ({
    ...rect,
    changedPixels: 0,
    inBounds: rect.x + rect.w <= Math.min(before.width, after.width) &&
      rect.y + rect.h <= Math.min(before.height, after.height),
  }));
  let changedPixels = 0;
  for (let y = 0; y < height; y += bandHeight) {
    const h = Math.min(bandHeight, height - y);
    const a = read(before, y, h).data;
    const pixels = read(after, y, h);
    const b = pixels.data;
    for (let row = 0; row < h; row++) {
      const yy = y + row;
      const active = regionChecks.filter((rect) => yy >= rect.y && yy < rect.y + rect.h);
      for (let x = 0; x < width; x++) {
        const i = (row * width + x) * 4;
        const addedOrRemoved = (x < before.width && yy < before.height) !== (x < after.width && yy < after.height);
        if (addedOrRemoved || a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
          changedPixels++;
          for (const rect of active) if (x >= rect.x && x < rect.x + rect.w) rect.changedPixels++;
          if (diff) {
            b[i] = 240; b[i + 1] = 32; b[i + 2] = 96; b[i + 3] = 255;
          }
        } else if (diff) {
          const gray = 42 + (b[i] + b[i + 1] + b[i + 2]) / 4;
          b[i] = b[i + 1] = b[i + 2] = gray;
          b[i + 3] = 255;
        }
      }
    }
    ctx?.putImageData(pixels, 0, y);
  }
  before.close();
  after.close();
  const result = { changedPixels, regionChecks };
  if (output) result.png = new Uint8Array(await (await output.convertToBlob({ type: "image/png" })).arrayBuffer());
  return result;
}

export async function compareImages(browser, current, baseline, options = {}) {
  const comparison = compareVerdict(current, baseline, options);
  const checks = options.checkRegions ?? [];
  if (!Array.isArray(checks) || !checks.every((r) => r && [r.x, r.y, r.w, r.h].every(Number.isSafeInteger)
    && r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0)) {
    throw new TypeError("checkRegions must contain integer x, y, w and h with positive sizes and nonnegative origins");
  }
  const image = (shot) => {
    // Playwright serializes a Node Buffer as an object. Send a plain typed
    // array, retaining the byte offset when this is the JPEG inside a PDF.
    const bytes = imageBytes(shot);
    const data = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { data, width: shot.width, height: shot.height };
  };
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const result = await page.evaluate(diffInPage, {
      current: image(current), baseline: image(baseline), checks, diff: Boolean(options.diff),
      maxSide: CANVAS_MAX_SIDE, maxArea: CANVAS_MAX_AREA,
    });
    for (const { x, y, w, h, changedPixels, inBounds } of result.regionChecks) {
      if (inBounds && !changedPixels) continue;
      const detail = inBounds ? changedPixels + " pixels changed" : "outside capture bounds";
      comparison.reasons.push("region " + [x, y, w, h].join(",") + ": " + detail);
    }
    return {
      ...comparison,
      divergesFromBaseline: comparison.reasons.length > 0,
      changedPixels: result.changedPixels,
      regionChecks: result.regionChecks,
      ...(result.png ? { diff: Buffer.from(result.png) } : {}),
    };
  } finally {
    await context.close();
  }
}
