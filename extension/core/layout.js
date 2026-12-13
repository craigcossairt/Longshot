import { limitScale } from "./fit.js";

// Each panel imposes a minimum span between two existing edges. Solve in
// far-edge order. Neighbours share the extra space while stacked lists add it.
function solveAxis(spans, length) {
  const cuts = [];
  const shift = (v) => cuts.reduce((n, c) => n + (c.edge <= v ? c.add : 0), 0);
  for (const { start, end, size } of [...spans].sort((a, b) => a.end - b.end)) {
    const add = size - (end + shift(end) - start - shift(start));
    if (add <= 0) continue;
    const last = cuts.at(-1);
    if (last?.edge === end) last.add += add;
    else {
      // Only move a split within a band crossed by the same set of panels.
      const edges = spans.flatMap((s) => [s.start, s.end]).filter((v) => v < end);
      cuts.push({ edge: end, from: Math.max(0, ...edges), add });
    }
  }
  return { length: length + shift(length), cuts, pos: (v) => v + shift(v) };
}

export function layoutAtScale(layers, k, modal = false) {
  const px = (n) => Math.round(n * k);
  const dim = (n) => Math.max(1, px(n));
  const w = dim(layers[0].fullW);
  const h = dim(layers[0].fullH);
  const axis = (key, span, full, length) => layers.slice(1).map((layer) => {
    const start = Math.max(0, Math.min(length - 1, px(layer.crop[key])));
    const end = Math.max(start + 1, Math.min(length, px(layer.crop[key] + layer.crop[span])));
    return { start, end, size: dim(layer[full]) };
  });
  const xs = axis("x", "w", "fullW", w);
  const ys = axis("y", "h", "fullH", h);
  const x = solveAxis(xs, w);
  const y = solveAxis(ys, h);
  const boxes = xs.map((col, i) => ({
    left: col.start, right: col.end, top: ys[i].start, bottom: ys[i].end,
    x: x.pos(col.start), y: y.pos(ys[i].start),
    width: x.pos(col.end) - x.pos(col.start), height: y.pos(ys[i].end) - y.pos(ys[i].start),
  }));
  return { width: x.length, height: y.length, columns: x.cuts, rows: y.cuts, boxes, modal };
}

export function fitLayout({ layers, modal }, dpr, settings, barHeight = 0) {
  const at = (scale) => layoutAtScale(layers, dpr * scale, modal);
  const dimensions = (scale) => {
    const { width, height } = at(scale);
    return { width, height: height + Math.round(barHeight * scale) };
  };
  const size = dimensions(1);
  const scale = limitScale(size.width, size.height, settings, dimensions);
  return { scale, layout: at(scale) };
}

// Standalone for Playwright evaluation and the extension service worker.
// The base has already been stitched and scaled, just like each list.
export function paintLayout(images, layout, createCanvas = (w, h) => new OffscreenCanvas(w, h)) {
  const [base] = images;
  const { width, height, boxes, columns, rows, modal } = layout;
  if (!boxes.length) return base;
  const output = createCanvas(width, height);
  const ctx = output.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  // Find the longest quiet band outside the moving lists. Allow small colour
  // variations from gradients and dithering. If every row has detail, use
  // the least changed one instead of pulling a corner or border into a stripe.
  function split({ edge, from }, vertical) {
    if (modal || edge - from < 2) return edge;
    const cross = vertical ? base.width : base.height;
    const n = Math.min(edge - from, Math.max(2, Math.floor(2_000_000 / cross)));
    const start = from + Math.floor((edge - from - n) / 2);
    const covered = boxes.filter((b) => vertical
      ? b.top <= from && b.bottom >= edge
      : b.left <= from && b.right >= edge);
    const compare = [];
    for (let j = 0; j < cross; j++) {
      const hidden = covered.some((b) => vertical ? b.left <= j && j < b.right : b.top <= j && j < b.bottom);
      if (!hidden) compare.push(vertical ? j : j * n);
    }
    if (!compare.length) return edge;
    const source = base.getContext("2d");
    const pixels = (vertical ? source.getImageData(0, start, cross, n) : source.getImageData(start, 0, n, cross)).data;
    const data = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 4);
    const step = vertical ? cross : 1;
    // A handful of faint pixels (for example a glow beside a panel) can
    // otherwise split a large blank margin into smaller runs than a line gap.
    const noise = 32 * 32;
    let run = 0, best = 0, cut = edge, lowest = Infinity;
    for (let i = 1; i < n; i++) {
      let cost = 0;
      for (const j of compare) {
        const a = i * step + j, b = a - step;
        if (data[a] === data[b]) continue;
        for (let channel = 0; channel < 4; channel++) {
          const delta = Math.abs(pixels[a * 4 + channel] - pixels[b * 4 + channel]);
          if (delta > 4) cost += delta * delta;
        }
        if (cost > noise && cost >= lowest) break;
      }
      if (!best && cost < lowest) {
        lowest = cost;
        cut = start + i;
      }
      run = cost <= noise ? run + 1 : 0;
      if (run && run >= best) {
        best = run;
        cut = start + i - Math.floor(run / 2);
      }
    }
    return cut;
  }

  function slices(cuts, length, vertical) {
    let start = 0, offset = 0;
    const parts = [];
    for (const cut of cuts) {
      const at = split(cut, vertical);
      if (at > start) parts.push([start, at - start, start + offset, at - start]);
      parts.push([at - 1, 1, at + offset, cut.add]);
      offset += cut.add;
      start = at;
    }
    if (length > start) parts.push([start, length - start, start + offset, length - start]);
    return parts;
  }
  const vertical = slices(rows, base.height, true);
  const horizontal = slices(columns, base.width, false);
  for (const [sx, sw, dx, dw] of horizontal) {
    for (const [sy, sh, dy, dh] of vertical) {
      ctx.drawImage(base, sx, sy, sw, sh, dx, dy, dw, dh);
    }
  }
  function sample(canvas, x, y) {
    const [r, g, b, a] = canvas.getContext("2d").getImageData(x, y, 1, 1).data;
    return `rgba(${r},${g},${b},${a / 255})`;
  }
  if (modal) {
    const box = boxes[0];
    ctx.fillStyle = sample(base, box.left >= 2 ? box.left - 2 : Math.min(base.width - 1, box.right + 2),
      Math.min(base.height - 1, box.top + 2));
    for (const cut of columns) ctx.fillRect(cut.edge, 0, cut.add, height);
    for (const cut of rows) ctx.fillRect(0, cut.edge, width, cut.add);
  }
  boxes.forEach((box, i) => {
    const image = images[i + 1];
    if (image.height < box.height || image.width < box.width) {
      // The adjacent column may be longer. Erase its neighbour's old,
      // stretched contents, leaving a plain area after the last real row.
      ctx.fillStyle = sample(image, 0, Math.floor(image.height / 2));
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
    ctx.drawImage(image, box.x, box.y);
  });
  return output;
}
