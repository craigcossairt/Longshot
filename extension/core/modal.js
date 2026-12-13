import { layoutAtScale, paintLayout } from "./layout.js";

// Keep the public single-pane helpers for callers who already have the
// viewport bitmap and a pre-scaled column. Both use the multi-pane renderer.
function compose(base, column, crop, dpr, createCanvas, outputScale, modal) {
  if (outputScale !== 1) {
    const scaled = createCanvas(Math.max(1, Math.round(base.width * outputScale)),
      Math.max(1, Math.round(base.height * outputScale)));
    scaled.getContext("2d").drawImage(base, 0, 0, scaled.width, scaled.height);
    base = scaled;
  }
  const k = (dpr || 1) * outputScale;
  const layout = layoutAtScale([
    { fullW: base.width / k, fullH: base.height / k },
    { fullW: column.width / k, fullH: column.height / k, crop },
  ], k, modal);
  return paintLayout([base, column], layout, createCanvas);
}

export function compositeModal(base, column, crop, dpr, createCanvas, outputScale = 1) {
  return compose(base, column, crop, dpr, createCanvas, outputScale, true);
}

export function compositeShell(base, column, crop, dpr, createCanvas, outputScale = 1) {
  return compose(base, column, crop, dpr, createCanvas, outputScale, false);
}
