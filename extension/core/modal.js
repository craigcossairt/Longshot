/**
 * Paint a stitched dialog back onto the viewport shot. Extra scrolled content
 * pushes the surrounding page right/down instead of clipping it or leaving gaps.
 */
export function compositeModal(base, column, crop, dpr, createCanvas, outputScale = 1) {
  base = rescale(base, outputScale, createCanvas);
  const scale = (dpr || 1) * outputScale;
  base = widen(base, column, crop, scale, createCanvas);
  const extra = Math.max(0, column.height - Math.round(crop.h * scale));
  const canvas = createCanvas(base.width, base.height + extra);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(base, 0, 0);
  if (extra > 0) {
    const cut = Math.min(base.height, Math.max(0, Math.round((crop.y + crop.h) * scale)));
    const sample = backdropSample(ctx, base, crop, scale);
    ctx.fillStyle = `rgba(${sample[0]}, ${sample[1]}, ${sample[2]}, ${sample[3] / 255})`;
    ctx.fillRect(0, cut, canvas.width, extra);
    const below = base.height - cut;
    if (below > 0) {
      ctx.drawImage(base, 0, cut, base.width, below, 0, cut + extra, base.width, below);
    }
  }
  ctx.drawImage(column, Math.round(crop.x * scale), Math.round(crop.y * scale));
  return canvas;
}

/**
 * Paint a stitched pane back into the page around it, lengthening the page
 * instead of filling with one colour: the added rows repeat one row from the
 * most uniform band beside the pane (between nav items, say), so whatever sits
 * above and below that band keeps its place. Extra width is filled as
 * compositeModal does.
 */
export function compositeShell(base, column, crop, dpr, createCanvas, outputScale = 1) {
  base = rescale(base, outputScale, createCanvas);
  const scale = (dpr || 1) * outputScale;
  base = widen(base, column, crop, scale, createCanvas);
  const w = base.width;
  const h = base.height;
  const extra = Math.max(0, column.height - Math.round(crop.h * scale));
  const px0 = Math.max(0, Math.round(crop.x * scale));
  const top = Math.max(0, Math.min(h - 1, Math.round(crop.y * scale)));
  const canvas = createCanvas(w, h + extra);
  const ctx = canvas.getContext("2d");
  if (!extra) {
    ctx.drawImage(base, 0, 0);
    ctx.drawImage(column, px0, top);
    return canvas;
  }
  const split = uniformRow(base, top, Math.max(top + 1, Math.min(h, Math.round((crop.y + crop.h) * scale))), px0, Math.min(w, px0 + column.width));
  ctx.drawImage(base, 0, 0, w, split + 1, 0, 0, w, split + 1);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(base, 0, split, w, 1, 0, split + 1, w, extra);
  ctx.imageSmoothingEnabled = true;
  const below = h - split - 1;
  if (below > 0) ctx.drawImage(base, 0, split + 1, w, below, 0, split + 1 + extra, w, below);
  ctx.drawImage(column, px0, top);
  return canvas;
}

// The middle row of the longest run of identical rows between top and bottom,
// ignoring the pane's own columns [px0, px1); the last row if there is none.
function uniformRow(base, top, bottom, px0, px1) {
  const w = base.width;
  const pixels = base.getContext("2d").getImageData(0, 0, w, base.height).data;
  const sameRow = (r) => {
    const a = r * w * 4;
    const b = (r + 1) * w * 4;
    for (let x = 0; x < w; x++) {
      if (x >= px0 && x < px1) continue;
      const o = x * 4;
      if (pixels[a + o] !== pixels[b + o] || pixels[a + o + 1] !== pixels[b + o + 1] ||
          pixels[a + o + 2] !== pixels[b + o + 2] || pixels[a + o + 3] !== pixels[b + o + 3]) return false;
    }
    return true;
  };
  let bestStart = bottom - 1;
  let bestLen = 0;
  let runStart = -1;
  for (let r = top; r < bottom - 1; r++) {
    if (sameRow(r)) {
      if (runStart < 0) runStart = r;
      const len = r - runStart + 1;
      if (len > bestLen) {
        bestLen = len;
        bestStart = runStart;
      }
    } else runStart = -1;
  }
  return bestLen ? bestStart + Math.floor(bestLen / 2) : bottom - 1;
}

function rescale(base, outputScale, createCanvas) {
  if (outputScale === 1) return base;
  const resized = createCanvas(Math.max(1, Math.round(base.width * outputScale)), Math.max(1, Math.round(base.height * outputScale)));
  resized.getContext("2d").drawImage(base, 0, 0, resized.width, resized.height);
  return resized;
}

// Content wider than the crop pushes what is right of it further right.
function widen(base, column, crop, scale, createCanvas) {
  const extraW = Math.max(0, column.width - Math.round(crop.w * scale));
  if (extraW <= 0) return base;
  const wide = createCanvas(base.width + extraW, base.height);
  const ctx = wide.getContext("2d");
  ctx.drawImage(base, 0, 0);
  const cut = Math.min(base.width, Math.max(0, Math.round((crop.x + crop.w) * scale)));
  const sample = backdropSample(ctx, base, crop, scale);
  ctx.fillStyle = `rgba(${sample[0]}, ${sample[1]}, ${sample[2]}, ${sample[3] / 255})`;
  ctx.fillRect(cut, 0, extraW, wide.height);
  const right = base.width - cut;
  if (right > 0) ctx.drawImage(base, cut, 0, right, base.height, cut + extraW, 0, right, base.height);
  return wide;
}

function backdropSample(ctx, base, crop, scale) {
  const y = Math.max(0, Math.min(base.height - 1, Math.round(crop.y * scale) + 2));
  const left = Math.round(crop.x * scale) - 2;
  const right = Math.round((crop.x + crop.w) * scale) + 2;
  let x = 0;
  if (left >= 0) x = left;
  else if (right < base.width) x = right;
  const pixel = ctx.getImageData(x, y, 1, 1).data;
  return [pixel[0], pixel[1], pixel[2], pixel[3]];
}
