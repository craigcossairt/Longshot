// Playwright also serializes this function into the page. Keep all helpers local.
// Injected callers supply data URLs, browser-only calls supply PNG bytes.
export async function stitch(input, geometry, io) {
  const shots = Array.isArray(input) ? input : input.shots;
  const { fullW, fullH, dpr, scale = 1 } = geometry || input;
  const createCanvas = io?.createCanvas ?? ((w, h) => new OffscreenCanvas(w, h));
  const decode = (shot) => io?.decode
    ? io.decode(shot.dataUrl)
    : createImageBitmap(new Blob([shot.bytes], { type: "image/png" }));
  // Scale while painting so tall captures never allocate an oversized source canvas.
  const k = dpr * scale;
  const canvas = createCanvas(Math.max(1, Math.round(fullW * k)), Math.max(1, Math.round(fullH * k)));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  // First tiles own overlapping page content, including the original header.
  for (let i = shots.length - 1; i >= 0; i--) {
    const shot = shots[i];
    const bmp = await decode(shot);
    const x0 = Math.round(shot.x * k);
    const y0 = Math.round(shot.y * k);
    // Round the shared CSS edge once. At fractional DPR a rounded bitmap
    // dimension plus a rounded origin can miss the next tile by one pixel.
    const x1 = Math.round((shot.x + (shot.width ?? bmp.width / dpr)) * k);
    const y1 = Math.round((shot.y + (shot.height ?? bmp.height / dpr)) * k);
    if (shot.clip) {
      // Keep the original bitmap scale and let the adjacent tile own the
      // shared edge. The tiler has already verified the clipped coverage.
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, Math.round((shot.x + shot.clip.width) * k) - x0,
        Math.round((shot.y + shot.clip.height) * k) - y0);
      ctx.clip();
    }
    if (x1 - x0 === bmp.width && y1 - y0 === bmp.height) ctx.drawImage(bmp, x0, y0);
    else ctx.drawImage(bmp, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    if (shot.clip) ctx.restore();
    bmp.close?.();
  }
  // The final tile owns its footer, even when the page exceeds one viewport by 1px.
  for (const shot of shots) {
    if (!shot.bottomRects?.length) continue;
    const bmp = await decode(shot);
    const width = shot.width ?? bmp.width / dpr;
    const height = shot.height ?? bmp.height / dpr;
    for (const rect of shot.bottomRects) {
      const x = Math.max(0, rect.x);
      const y = Math.max(0, rect.y);
      const endX = Math.min(width, rect.x + rect.w);
      const endY = Math.min(height, rect.y + rect.h);
      const sx = Math.round(x * bmp.width / width);
      const sy = Math.round(y * bmp.height / height);
      const right = Math.round(endX * bmp.width / width);
      const bottom = Math.round(endY * bmp.height / height);
      if (right <= sx || bottom <= sy) continue;
      const dx = Math.round((shot.x + x) * k);
      const dy = Math.round((shot.y + y) * k);
      const dw = Math.round((shot.x + endX) * k) - dx;
      const dh = Math.round((shot.y + endY) * k) - dy;
      if (dw > 0 && dh > 0) ctx.drawImage(bmp, sx, sy, right - sx, bottom - sy, dx, dy, dw, dh);
    }
    bmp.close?.();
  }
  return canvas;
}
