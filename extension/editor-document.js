import { fitFileSize } from "./core/fit.js";
import { mimeFor } from "./core/formats.js";
import { jpegToPdfBlob } from "./core/pdf.js";

function arrowPts(x1, y1, x2, y2, width) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  const shaft = Math.max(1.5, width || 3);
  if (length < 0.5) {
    const s = Math.max(6, shaft);
    return [
      [x2, y2 - s * 1.2],
      [x2 + s, y2 + s * 0.7],
      [x2 - s, y2 + s * 0.7],
    ];
  }
  const ux = dx / length;
  const uy = dy / length;
  const px = -uy;
  const py = ux;
  const headLen = Math.min(length * 0.5, Math.max(shaft * 4.2, 24));
  const headHalf = Math.max(shaft * 1.5 + 3, headLen * 0.48);
  const half = shaft / 2;
  const neck = Math.max(0, length - headLen);
  const nx = x1 + ux * neck;
  const ny = y1 + uy * neck;
  return [
    [x1 + px * half, y1 + py * half],
    [nx + px * half, ny + py * half],
    [nx + px * headHalf, ny + py * headHalf],
    [x2, y2],
    [nx - px * headHalf, ny - py * headHalf],
    [nx - px * half, ny - py * half],
    [x1 - px * half, y1 - py * half],
  ];
}

// A redaction is an opaque box in one fixed color. Pixelation and blur are not
// offered: both can leak text that is reconstructed from the remaining pixels.
export const REDACT_FILL = "#111111";

// Highlighter strokes are see-through. The width scales with the image, so a
// stroke covers about one line of text at any device pixel ratio.
export const HIGHLIGHT_ALPHA = 0.45;
export function highlightWidth(imageWidth) {
  return Math.round(Math.max(16, imageWidth / 60));
}

export function drawAnnotation(ctx, a, { image = null, editingTextId = null } = {}) {
  ctx.save();
  if (a.type === "redact") {
    ctx.globalAlpha = 1;
    ctx.fillStyle = REDACT_FILL;
    ctx.fillRect(a.x, a.y, a.bw, a.bh);
    ctx.restore();
    return;
  }
  ctx.strokeStyle = a.color;
  ctx.fillStyle = a.color;
  ctx.lineWidth = a.w || 3;
  ctx.lineCap = "round";
  if (a.type === "highlight") {
    // Multiply tints the paper and leaves dark text dark, like a marker. One
    // path, so overlapping parts of a stroke do not get darker.
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = HIGHLIGHT_ALPHA;
    ctx.lineJoin = "round";
    ctx.beginPath();
    a.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (a.pts.length === 1) ctx.lineTo(a.pts[0].x, a.pts[0].y);
    ctx.stroke();
  } else if (a.type === "pen") {
    ctx.beginPath();
    a.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  } else if (a.type === "rect") {
    ctx.globalAlpha = 0.2;
    ctx.fillRect(a.x, a.y, a.bw, a.bh);
    ctx.globalAlpha = 1;
    ctx.strokeRect(a.x, a.y, a.bw, a.bh);
  } else if (a.type === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(a.x + a.bw / 2, a.y + a.bh / 2, Math.abs(a.bw / 2), Math.abs(a.bh / 2), 0, 0, Math.PI * 2);
    ctx.globalAlpha = 0.2;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.stroke();
  } else if (a.type === "arrow") {
    const pts = arrowPts(a.x, a.y, a.x + a.bw, a.y + a.bh, a.w || 3);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.lineJoin = "miter";
    ctx.miterLimit = 3;
    ctx.fill();
  } else if (a.type === "text") {
    if (editingTextId === a.id) {
      ctx.restore();
      return;
    }
    ctx.font = `${a.fontSize || 28}px sans-serif`;
    String(a.text || "").split("\n").forEach((line, i) => ctx.fillText(line, a.x, a.y + i * (a.fontSize || 28) * 1.3));
  } else if (a.type === "emoji") {
    ctx.font = `${a.size || 48}px sans-serif`;
    ctx.fillText(a.emoji, a.x, a.y + (a.size || 48) * 0.82);
  } else if (a.type === "image") {
    const img = image;
    if (img) ctx.drawImage(img, a.x, a.y, a.bw, a.bh);
  }
  ctx.restore();
}


export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read an image in this capture."));
    image.src = src;
  });
}

export async function renderDocument(doc, { baseImage = null } = {}) {
  // Editor image objects are replaced, never mutated, when a crop/undo loads.
  // Only reuse a fully decoded image belonging to this exact document snapshot.
  const reusable = baseImage?.complete && baseImage.naturalWidth && baseImage.src === doc.baseDataUrl;
  const [base, overlays] = await Promise.all([
    reusable ? baseImage : loadImage(doc.baseDataUrl),
    Promise.all(doc.annotations.map((a) => a.type === "image" ? loadImage(a.src) : null)),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = doc.width;
  canvas.height = doc.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(base, 0, 0);
  doc.annotations.forEach((a, i) => drawAnnotation(ctx, a, { image: overlays[i] }));
  return canvas;
}

function encodeCanvas(canvas, type, quality) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error("This capture is too large to export. Crop it and try again."));
  }, type, quality));
}

export async function documentBlob(doc, type = "image/png", quality = 0.92, images) {
  const canvas = await renderDocument(doc, images);
  try {
    return await encodeCanvas(canvas, type, quality);
  } finally {
    // Release the full-size backing store promptly after encoding tall captures.
    canvas.width = 0;
    canvas.height = 0;
  }
}

// Fit only the flattened copy. The editable base and annotation coordinates
// must stay at their original resolution, even when the exported file shrinks.
export async function documentFile(doc, record, { baseImage, pdf = false } = {}) {
  const { quality = 0.92, maxFileMB = 0 } = record.exportSettings || {};
  const format = pdf ? "jpeg" : record.format || "png";
  if (!pdf && !doc.annotations.length && doc.baseDataUrl === record.dataUrl &&
      doc.width === record.width && doc.height === record.height) {
    // Re-encoding an untouched JPEG would lose quality and could exceed its budget.
    const blob = await (await fetch(record.dataUrl)).blob();
    if (blob.type === mimeFor(format) && (!maxFileMB || blob.size <= maxFileMB * 1024 * 1024)) {
      return { blob, format, width: doc.width, height: doc.height };
    }
  }
  let active = await renderDocument(doc, { baseImage });
  try {
    const { encoded, canvas, fits } = await fitFileSize(active, { format, quality, maxFileMB }, {
      createCanvas(width, height) {
        const next = document.createElement("canvas");
        next.width = width;
        next.height = height;
        return next;
      },
      async encode(next, options) {
        // fitFileSize has finished drawing the previous size into this one.
        if (active !== next) {
          active.width = active.height = 0;
          active = next;
        }
        const image = await encodeCanvas(next, options.type, options.quality);
        if (!pdf) return image;
        if (image.type !== "image/jpeg") throw new Error("Could not prepare the image for PDF export.");
        // Count the PDF container and title in the file size budget.
        return jpegToPdfBlob(new Uint8Array(await image.arrayBuffer()), next.width, next.height, record.title);
      },
    });
    if (!fits) throw new Error("The file exceeds this capture’s size limit. Crop the image and try again.");
    // Chromium falls back to PNG when the requested encoder is unavailable.
    return { blob: encoded, format: encoded.type === "image/png" ? "png" : format, width: canvas.width, height: canvas.height };
  } finally {
    active.width = active.height = 0;
  }
}

export function blobDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
