import { loadImage } from "./editor-document.js";

// The clipboard holds one image, so several captures are copied as one sheet:
// each capture under a numbered caption (title, then its note or page), in
// list order. Only the exported image (annotations and redactions baked in) is
// used, never the editable original.

// Well inside Chrome's canvas limits, so the sheet can always be encoded.
export const SHEET_MAX_SIDE = 16384;
export const SHEET_MAX_AREA = 120_000_000;
// Below this the captures would be too small to read; Export bundle keeps them whole.
export const SHEET_MIN_SCALE = 0.5;

const BACKGROUND = "#1c1c1c";
const TITLE = "#f2efe6";
const MUTED = "#a9a59b";

export function sheetLayout(sizes) {
  const width = Math.max(...sizes.map((s) => s.width));
  const caption = Math.round(Math.max(48, width / 24));
  const gap = Math.round(caption / 3);
  const items = [];
  let y = 0;
  sizes.forEach((s, i) => {
    if (i) y += gap;
    const captionY = y;
    y += caption;
    items.push({ captionY, x: Math.round((width - s.width) / 2), y, w: s.width, h: s.height });
    y += s.height;
  });
  const height = y;
  const scale = Math.min(1, SHEET_MAX_SIDE / width, SHEET_MAX_SIDE / height, Math.sqrt(SHEET_MAX_AREA / (width * height)));
  return { width, height, caption, gap, items, scale };
}

function oneLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}

export function sheetCaption(record, i) {
  const title = `${i + 1}. ${oneLine(record.title) || "Capture"}`;
  const page = /^https?:/i.test(record.url || "") ? record.url : "";
  return { title, detail: oneLine(record.note) || page };
}

function toPng(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error("The captures are too large to copy as one image. Select fewer, or use Export bundle."));
  }, "image/png")).finally(() => {
    canvas.width = 0;
    canvas.height = 0;
  });
}

// records: full history records (with dataUrl), in the order to number them.
export async function sheetBlob(records) {
  if (!records.length) throw new Error("Select at least one capture.");
  const images = await Promise.all(records.map((r) => loadImage(r.dataUrl)));
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (images.length === 1) {
    // One capture copies as itself (as PNG, which is what the clipboard takes).
    canvas.width = images[0].naturalWidth;
    canvas.height = images[0].naturalHeight;
    ctx.drawImage(images[0], 0, 0);
    return toPng(canvas);
  }
  const layout = sheetLayout(images.map((img) => ({ width: img.naturalWidth, height: img.naturalHeight })));
  if (layout.scale < SHEET_MIN_SCALE) {
    throw new Error(`${records.length} captures make an image ${layout.width} × ${layout.height}px, too large to copy as one. ` +
      "Select fewer, or use Export bundle.");
  }
  canvas.width = Math.round(layout.width * layout.scale);
  canvas.height = Math.round(layout.height * layout.scale);
  ctx.scale(layout.scale, layout.scale);
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, layout.width, layout.height);
  const pad = Math.round(layout.caption * 0.3);
  const max = layout.width - pad * 2;
  layout.items.forEach((item, i) => {
    const { title, detail } = sheetCaption(records[i], i);
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = TITLE;
    ctx.font = `600 ${Math.round(layout.caption * 0.34)}px sans-serif`;
    const titleY = item.captionY + (detail ? layout.caption * 0.44 : layout.caption * 0.62);
    ctx.fillText(fit(ctx, title, max), pad, titleY);
    if (detail) {
      ctx.fillStyle = MUTED;
      ctx.font = `${Math.round(layout.caption * 0.27)}px sans-serif`;
      ctx.fillText(fit(ctx, detail, max), pad, item.captionY + layout.caption * 0.82);
    }
    ctx.drawImage(images[i], item.x, item.y, item.w, item.h);
  });
  return toPng(canvas);
}
