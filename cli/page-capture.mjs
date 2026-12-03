// Capture logic that works on a Playwright Page someone else created.
// This module must not import playwright: the public API path runs on a Page
// from the caller's own Playwright install. Only duck-typed Page methods are used.
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { REGION_GRID, assertBaselineSafeOutput, sha256 } from "./verdict.mjs";
import {
  CANVAS_MAX_SIDE,
  CAPTURE_DELAYS,
  DEFAULTS,
  HIDE_POLICY,
  OVERFLOW_POLICY,
  bindOverflowCapture,
  filename,
  fitFileSize,
  installHideSession,
  jpegToPdfBlob,
  limitScale,
  mimeFor,
  runTiledCapture,
  uniquePath,
  usesQuality,
} from "../extension/core/index.js";
import { EXIT, GROW_MAX_DEFAULT, WAIT_TIMEOUT_DEFAULT } from "./args.mjs";
import { assertUrlAllowed, checkUrlAllowed, normalizeAllowHosts } from "./host-guard.mjs";

export const CAPTURE_CSS = `
  html { scroll-behavior: auto !important; scrollbar-width: none !important; overflow-anchor: none !important; }
  body { scroll-behavior: auto !important; overflow-anchor: none !important; }
  * { scroll-behavior: auto !important; }
  html::-webkit-scrollbar, body::-webkit-scrollbar, *::-webkit-scrollbar {
    width: 0 !important;
    height: 0 !important;
    display: none !important;
  }
`;

export function captureError(message, code, reason) {
  const error = new Error(message);
  error.code = code;
  if (reason) error.reason = reason;
  return error;
}

function bufToDataUrl(buf) {
  return `data:image/png;base64,${Buffer.from(buf).toString("base64")}`;
}

function dataUrlToBytes(dataUrl) {
  const comma = String(dataUrl).indexOf(",");
  return new Uint8Array(Buffer.from(String(dataUrl).slice(comma + 1), "base64"));
}

function asUint8(value) {
  if (value instanceof Uint8Array) return value;
  return new Uint8Array(value);
}

// convertToBlob falls back to PNG for types it cannot encode instead of throwing.
function encodedResult(raw, mime) {
  if (raw.type !== mime) throw new Error(`This browser cannot encode ${mime}`);
  return { data: asUint8(raw.data), width: raw.width, height: raw.height };
}

function hideRules(selectors) {
  return (selectors || []).map((selector) => `${selector} { display: none !important; }`).join("\n");
}

// Inspector styles work with strict page CSP without disabling that CSP. The
// session stays open so the same sheet can be emptied when the capture ends.
async function installStyles(page, state, hide) {
  let session;
  try {
    session = await page.context().newCDPSession(page);
  } catch (error) {
    throw captureError(`Longshot needs a Chromium page (CDP session failed: ${error?.message || error})`, EXIT.BROWSER);
  }
  state.session = session;
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  const { frameTree } = await session.send("Page.getFrameTree");
  const { styleSheetId } = await session.send("CSS.createStyleSheet", { frameId: frameTree.frame.id });
  state.styleSheetId = styleSheetId;
  const extra = hideRules(hide);
  await session.send("CSS.setStyleSheetText", { styleSheetId, text: extra ? `${CAPTURE_CSS}\n${extra}\n` : CAPTURE_CSS });
  // The sheet stays applied with the agents off. Leaving them on streams every
  // DOM and style change of the capture over CDP and roughly doubles its time.
  await session.send("CSS.disable");
  await session.send("DOM.disable");
}

async function validateHideSelectors(page, selectors) {
  if (!selectors?.length) return;
  const bad = await page.evaluate((list) => list.filter((selector) => {
    try {
      document.querySelectorAll(selector);
      return false;
    } catch {
      return true;
    }
  }), selectors);
  if (bad.length) throw captureError(`hide selector is not valid CSS: ${JSON.stringify(bad[0])}`, EXIT.ARGS);
}

function redirectChain(response) {
  const urls = [];
  let request = response?.request?.();
  while (request) {
    urls.unshift(request.url());
    request = request.redirectedFrom?.();
  }
  return urls;
}

const STABLE_POLL_MS = 50;

// Waits until fonts are ready and neither the DOM nor any scroller's size has
// changed for quietMs. Resolves { ok } instead of throwing so the caller owns
// the error code.
async function settle(page, quietMs, timeoutMs) {
  // The in-page loop relies on the page's timers. A page that blocks its main
  // thread or stubs setTimeout must not hang the capture, so Node keeps its own
  // deadline too.
  let timer;
  let timedOut = false;
  // Each wait has its own token, so overlapping captures on one page cancel only their own.
  const token = randomUUID();
  const backstop = new Promise((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve({ ok: false, why: "the page did not respond" });
    }, timeoutMs + 5000);
  });
  try {
    return await Promise.race([settleInPage(page, quietMs, timeoutMs, token), backstop]);
  } finally {
    clearTimeout(timer);
    // Stop the in-page wait so its observer does not stay on the caller's page.
    // A page whose main thread is blocked runs this once it is free again.
    if (timedOut) page.evaluate((id) => globalThis.__longshotSettle?.[id]?.(), token).catch(() => {});
  }
}

async function settleInPage(page, quietMs, timeoutMs, token) {
  return page.evaluate(async ({ quietMs, timeoutMs, pollMs, token }) => {
    const start = performance.now();
    const deadline = start + timeoutMs;
    let cancel;
    const cancelled = new Promise((resolve) => {
      cancel = () => resolve("cancelled");
    });
    const waits = (globalThis.__longshotSettle ??= {});
    waits[token] = () => cancel();
    const release = () => {
      delete waits[token];
      if (globalThis.__longshotSettle === waits && !Object.keys(waits).length) delete globalThis.__longshotSettle;
    };
    const sleep = (ms) => Promise.race([new Promise((resolve) => setTimeout(resolve, ms)), cancelled]);
    if (document.fonts?.ready) {
      const fonts = await Promise.race([document.fonts.ready.then(() => true), sleep(timeoutMs).then(() => false)]);
      if (!fonts) {
        release();
        return { ok: false, why: "fonts were not ready" };
      }
    }
    let last = performance.now();
    const observer = new MutationObserver(() => {
      last = performance.now();
    });
    const watch = { subtree: true, childList: true, attributes: true, characterData: true };
    observer.observe(document, watch);
    // A document observer does not see inside shadow roots, so each open one
    // is observed as it is found, and its scrollers are tracked too.
    const watchedRoots = new WeakSet();
    let scrollers = [];
    let refreshed = -Infinity;
    const findScrollers = () => {
      scrollers = [];
      const visit = (root) => {
        for (const node of root.querySelectorAll("*")) {
          const style = getComputedStyle(node);
          if (/(auto|scroll|overlay)/.test(style.overflowY + style.overflowX)) scrollers.push(node);
          if (node.shadowRoot) {
            if (!watchedRoots.has(node.shadowRoot)) {
              watchedRoots.add(node.shadowRoot);
              observer.observe(node.shadowRoot, watch);
            }
            visit(node.shadowRoot);
          }
        }
      };
      visit(document);
    };
    const signature = (now) => {
      if (now - refreshed > 500) {
        findScrollers();
        refreshed = now;
      }
      const root = document.documentElement;
      const parts = [innerWidth, innerHeight, root.scrollWidth, root.scrollHeight, document.body?.scrollHeight || 0];
      for (const node of scrollers) parts.push(node.scrollWidth, node.scrollHeight, node.clientWidth, node.clientHeight);
      return parts.join(",");
    };
    try {
      let previous = signature(performance.now());
      for (;;) {
        if ((await sleep(pollMs)) === "cancelled") return { ok: false, why: "the wait was cancelled" };
        const now = performance.now();
        const current = signature(now);
        if (current !== previous) {
          previous = current;
          last = now;
        }
        // The whole quiet period has to fit before the deadline.
        if (now - last >= quietMs && last + quietMs <= deadline) return { ok: true, waited: Math.round(now - start) };
        if (now >= deadline || last + quietMs > deadline) return { ok: false, why: "the page kept changing" };
      }
    } finally {
      observer.disconnect();
      release();
    }
  }, { quietMs, timeoutMs, pollMs: STABLE_POLL_MS, token });
}

async function runWaits(page, options, log) {
  const waits = options.wait == null ? [] : [].concat(options.wait);
  for (const wait of waits) {
    if (wait === "" || wait === null) continue;
    const ms = Number(wait);
    if (Number.isFinite(ms)) await page.waitForTimeout(ms);
    else await page.waitForSelector(String(wait), { timeout: 60000 });
  }
  if (options.waitStable) {
    const timeout = options.waitTimeout || WAIT_TIMEOUT_DEFAULT;
    log(`Waiting for ${options.waitStable}ms without changes`);
    const settled = await settle(page, options.waitStable, timeout);
    if (!settled.ok) {
      throw captureError(
        `Page did not settle for ${options.waitStable}ms within ${timeout}ms (${settled.why}); not capturing a page that may be half drawn`,
        EXIT.WAIT,
        "wait-stable-timeout",
      );
    }
  }
}

async function measure(page) {
  return page.evaluate(() => {
    const el = document.documentElement;
    const body = document.body;
    return {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      scrollWidth: Math.max(el.scrollWidth, body?.scrollWidth || 0),
      scrollHeight: Math.max(el.scrollHeight, body?.scrollHeight || 0),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1,
      title: document.title || "Page",
      url: location.href,
    };
  });
}

function documentScroller(dim) {
  return { kind: "document", element: "html", scrollHeight: dim.scrollHeight, clientHeight: dim.viewportHeight };
}

async function describeOverflow(page, overflow, dim) {
  if (!overflow) return documentScroller(dim);
  const described = await page.evaluate(() => globalThis.__longshotOverflow?.describe() || null);
  if (described) return described;
  // A modal whose content fits has no inner scroller.
  return { kind: "modal", element: "dialog", scrollHeight: dim.viewportHeight, clientHeight: dim.viewportHeight };
}

async function captureViewportPng(page) {
  const buf = await page.screenshot({ type: "png", fullPage: false, animations: "disabled" });
  return bufToDataUrl(buf);
}

async function encodeInPage(page, shots, { fullW, fullH, dpr }, settings, place = null) {
  const payload = shots.map((shot) => ({
    x: shot.x,
    y: shot.y,
    bottomRects: shot.bottomRects || [],
    bytes: dataUrlToBytes(shot.dataUrl),
  }));
  const mime = settings.format === "pdf" ? "image/jpeg" : mimeFor(settings.format);
  const outputW = place ? place.width + Math.max(0, fullW * dpr - place.crop.w * dpr) : fullW * dpr;
  const outputH = place ? place.height + Math.max(0, fullH * dpr - place.crop.h * dpr) : fullH * dpr;
  const scale = limitScale(outputW, outputH, settings, place ? (s) => {
    const k = dpr * s;
    return {
      width: Math.max(1, Math.round(place.width * s)) + Math.max(0, Math.max(1, Math.round(fullW * k)) - Math.round(place.crop.w * k)),
      height: Math.max(1, Math.round(place.height * s)) + Math.max(0, Math.max(1, Math.round(fullH * k)) - Math.round(place.crop.h * k)),
    };
  } : undefined);
  const raw = await page.evaluate(
    async ({ shots, geom, mime, quality, place }) => {
      // Scale before allocating, including the surrounding viewport of a modal.
      const k = geom.dpr * geom.scale;
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(geom.fullW * k)),
        Math.max(1, Math.round(geom.fullH * k)),
      );
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      for (let i = shots.length - 1; i >= 0; i--) {
        const shot = shots[i];
        const bmp = await createImageBitmap(new Blob([shot.bytes], { type: "image/png" }));
        const x0 = Math.round(shot.x * k);
        const y0 = Math.round(shot.y * k);
        const x1 = Math.round((shot.x * geom.dpr + bmp.width) * geom.scale);
        const y1 = Math.round((shot.y * geom.dpr + bmp.height) * geom.scale);
        ctx.drawImage(bmp, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
        bmp.close();
      }
      // The last tile's footer must paint over the preceding tile's overlap.
      for (const shot of shots) {
        if (!shot.bottomRects.length) continue;
        const bmp = await createImageBitmap(new Blob([shot.bytes], { type: "image/png" }));
        for (const rect of shot.bottomRects) {
          const sx = Math.max(0, Math.round(rect.x * geom.dpr));
          const sy = Math.max(0, Math.round(rect.y * geom.dpr));
          const right = Math.min(bmp.width, Math.round((rect.x + rect.w) * geom.dpr));
          const bottom = Math.min(bmp.height, Math.round((rect.y + rect.h) * geom.dpr));
          if (right <= sx || bottom <= sy) continue;
          const x0 = Math.round((shot.x * geom.dpr + sx) * geom.scale);
          const y0 = Math.round((shot.y * geom.dpr + sy) * geom.scale);
          const x1 = Math.round((shot.x * geom.dpr + right) * geom.scale);
          const y1 = Math.round((shot.y * geom.dpr + bottom) * geom.scale);
          if (x1 > x0 && y1 > y0) ctx.drawImage(bmp, sx, sy, right - sx, bottom - sy,
            x0, y0, x1 - x0, y1 - y0);
        }
        bmp.close();
      }
      let out = canvas;
      if (place?.base && place.crop) {
        const baseBmp = await createImageBitmap(new Blob([place.base], { type: "image/png" }));
        let baseW = Math.max(1, Math.round(baseBmp.width * geom.scale));
        const baseH = Math.max(1, Math.round(baseBmp.height * geom.scale));
        const extraW = Math.max(0, canvas.width - Math.round(place.crop.w * k));
        const base = new OffscreenCanvas(baseW + extraW, baseH);
        const bctx = base.getContext("2d");
        bctx.drawImage(baseBmp, 0, 0, baseW, baseH);
        if (extraW > 0) {
          const cut = Math.min(baseW, Math.max(0, Math.round((place.crop.x + place.crop.w) * k)));
          const sampleY = Math.max(0, Math.min(baseH - 1, Math.round(place.crop.y * k) + 2));
          const left = Math.round(place.crop.x * k) - 2;
          const right = Math.round((place.crop.x + place.crop.w) * k) + 2;
          const pixel = bctx.getImageData(left >= 0 ? left : right < baseW ? right : 0, sampleY, 1, 1).data;
          bctx.fillStyle = `rgba(${pixel[0]}, ${pixel[1]}, ${pixel[2]}, ${pixel[3] / 255})`;
          bctx.fillRect(cut, 0, extraW, baseH);
          if (baseW > cut) bctx.drawImage(baseBmp, cut / geom.scale, 0, (baseW - cut) / geom.scale, baseBmp.height,
            cut + extraW, 0, baseW - cut, baseH);
          baseW += extraW;
        }
        const extra = Math.max(0, canvas.height - Math.round(place.crop.h * k));
        const merged = new OffscreenCanvas(baseW, baseH + extra);
        const mctx = merged.getContext("2d");
        mctx.drawImage(base, 0, 0);
        if (extra > 0 && place.shell) {
          // App shell: stretch the frame at the most uniform row band beside
          // the pane (between nav items, say), so content anchored to the top
          // and bottom of a nav rail stays at the top and bottom.
          const top = Math.max(0, Math.min(baseH - 1, Math.round(place.crop.y * k)));
          const bottom = Math.max(top + 1, Math.min(baseH, Math.round((place.crop.y + place.crop.h) * k)));
          const px0 = Math.max(0, Math.round(place.crop.x * k));
          const px1 = Math.min(baseW, Math.round((place.crop.x + place.crop.w) * k));
          const pixels = bctx.getImageData(0, 0, baseW, baseH).data;
          const sameRow = (r) => {
            const a = r * baseW * 4;
            const b = (r + 1) * baseW * 4;
            for (let x = 0; x < baseW; x++) {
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
          const split = bestLen ? bestStart + Math.floor(bestLen / 2) : bottom - 1;
          mctx.imageSmoothingEnabled = false;
          mctx.drawImage(base, 0, split, baseW, 1, 0, split + 1, baseW, extra);
          const below = baseH - split - 1;
          if (below > 0) mctx.drawImage(base, 0, split + 1, baseW, below, 0, split + 1 + extra, baseW, below);
          mctx.imageSmoothingEnabled = true;
        } else if (extra > 0) {
          const cut = Math.min(baseH, Math.max(0, Math.round((place.crop.y + place.crop.h) * k)));
          const sampleY = Math.max(0, Math.min(baseH - 1, Math.round(place.crop.y * k) + 2));
          const left = Math.round(place.crop.x * k) - 2;
          const right = Math.round((place.crop.x + place.crop.w) * k) + 2;
          const sampleX = left >= 0 ? left : right < baseW ? right : 0;
          const pixel = mctx.getImageData(sampleX, sampleY, 1, 1).data;
          mctx.fillStyle = `rgba(${pixel[0]}, ${pixel[1]}, ${pixel[2]}, ${pixel[3] / 255})`;
          mctx.fillRect(0, cut, merged.width, extra);
          const below = baseH - cut;
          if (below > 0) {
            mctx.drawImage(base, 0, cut, baseW, below,
              0, cut + extra, baseW, below);
          }
        }
        mctx.drawImage(canvas, Math.round(place.crop.x * k), Math.round(place.crop.y * k));
        baseBmp.close();
        out = merged;
      }
      const blob = await out.convertToBlob({ type: mime, quality });
      return { data: new Uint8Array(await blob.arrayBuffer()), type: blob.type, width: out.width, height: out.height };
    },
    {
      shots: payload,
      geom: { fullW, fullH, dpr, scale },
      mime,
      quality: usesQuality(settings.format === "pdf" ? "jpeg" : settings.format) ? settings.quality : 1,
      place,
    },
  );
  return encodedResult(raw, mime);
}

async function reencodeEncoded(page, encoded, { width, height, mime, quality }) {
  const raw = await page.evaluate(
    async ({ data, width, height, mime, quality }) => {
      const bmp = await createImageBitmap(new Blob([data], { type: mime }));
      const w = width || bmp.width;
      const h = height || bmp.height;
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(bmp, 0, 0, w, h);
      const out = await canvas.convertToBlob({ type: mime, quality });
      return {
        data: new Uint8Array(await out.arrayBuffer()),
        type: out.type,
        width: w,
        height: h,
      };
    },
    { data: encoded.data, width, height, mime, quality },
  );
  return encodedResult(raw, mime);
}

async function applyByteBudget(page, encoded, settings) {
  if (!settings.maxFileMB) return encoded;
  const outputSize = (image) => settings.outputIsPdf
    ? jpegToPdfBlob(image.data, image.width, image.height, settings.pdfTitle).size
    : image.data.byteLength;
  if (outputSize(encoded) <= settings.maxFileMB * 1024 * 1024) return encoded;
  const useQ = usesQuality(settings.format === "pdf" ? "jpeg" : settings.format);
  const cache = new Map();
  const fakeCanvas = (width, height) => ({
    width, height,
    getContext: () => ({ imageSmoothingEnabled: true, drawImage() {} }),
  });
  const fitted = await fitFileSize(fakeCanvas(encoded.width, encoded.height), settings, {
    createCanvas: fakeCanvas,
    encode: async (canvas, { type, quality }) => {
      const q = useQ ? quality : 1;
      const key = `${canvas.width}x${canvas.height}:${q}:${type}`;
      if (!cache.has(key)) {
        const next = await reencodeEncoded(page, encoded, {
          width: canvas.width, height: canvas.height, mime: type, quality: q,
        });
        cache.set(key, { ...next, size: outputSize(next) });
      }
      return cache.get(key);
    },
  });
  if (!fitted.fits) {
    throw new Error(`Cannot meet --max-bytes (${Math.floor(settings.maxFileMB * 1024 * 1024)}); smallest encoded ${settings.outputIsPdf ? "PDF" : "image"} is ${fitted.encoded.size} bytes`);
  }
  return fitted.encoded;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tiledFullPage(page, settings, options) {
  const progress = settings.log;
  const dim = await measure(page);
  const overflow =
    options.overflow !== false ? await page.evaluate(() => globalThis.__longshotOverflow?.find() || null) : null;
  const scroller = await describeOverflow(page, overflow, dim);
  const captureDim = overflow
    ? {
        ...dim,
        scrollX: overflow.scrollLeft,
        scrollY: overflow.scrollTop,
        scrollWidth: overflow.scrollWidth,
        scrollHeight: overflow.scrollHeight,
        viewportWidth: overflow.clientWidth,
        viewportHeight: overflow.clientHeight,
      }
    : dim;
  let lastCrop = overflow?.crop || null;
  if (overflow?.kind === "modal" && overflow.fits) {
    progress("Modal fits the viewport");
    try {
      const buf = await page.screenshot({ type: "png", fullPage: false, animations: "disabled" });
      const encoded = await reencodePng(page, buf, settings);
      return { encoded, dim, tiles: 1, scroller };
    } finally {
      await page.evaluate(() => globalThis.__longshotOverflow?.reset());
    }
  }
  const shell = Boolean(options.wholeShell && overflow && overflow.kind !== "modal");
  let modalBase = null;
  if (overflow?.kind === "modal") {
    progress(`Modal ${overflow.clientWidth}×${overflow.scrollHeight}`);
    modalBase = await page.screenshot({ type: "png", fullPage: false, animations: "disabled" });
  } else if (overflow) {
    progress(`Overflow pane ${overflow.scrollWidth}×${overflow.scrollHeight}${shell ? " in its frame" : ""}`);
    if (shell) modalBase = await page.screenshot({ type: "png", fullPage: false, animations: "disabled" });
  } else {
    progress(`Page ${dim.scrollWidth}×${dim.scrollHeight} @ ${dim.devicePixelRatio}x`);
  }
  const result = await runTiledCapture({
    mode: "full",
    dim: captureDim,
    delays: CAPTURE_DELAYS,
    delay,
    scroll: async (x, y) => {
      if (overflow) {
        const pos = await page.evaluate(async ({ x, y }) => globalThis.__longshotOverflow.scroll(x, y), { x, y });
        if (pos?.crop) lastCrop = pos.crop;
        return pos;
      }
      return page.evaluate(async ({ x, y }) => {
        const root = document.scrollingElement || document.documentElement;
        const maxX = Math.max(0, root.scrollWidth - window.innerWidth);
        const maxY = Math.max(0, root.scrollHeight - window.innerHeight);
        const tx = Math.min(Math.max(0, x), maxX);
        const ty = Math.min(Math.max(0, y), maxY);
        try {
          window.scrollTo({ left: tx, top: ty, behavior: "instant" });
        } catch {
          window.scrollTo(tx, ty);
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return { x: window.scrollX, y: window.scrollY };
      }, { x, y });
    },
    hideChrome: async (opts) => {
      const anchor = lastCrop?.w ? { x: lastCrop.x, y: lastCrop.y, w: lastCrop.w, h: lastCrop.h } : null;
      const hidden = await page.evaluate(
        (payload) => globalThis.__longshotHide?.hide(payload),
        {
          top: opts?.top !== false,
          bottom: opts?.bottom !== false,
          barsOnly: overflow?.kind === "modal",
          anchor,
        },
      );
      if (!lastCrop) return hidden;
      return { bottomRects: (hidden?.bottomRects || []).map((rect) => {
        const x = Math.max(0, rect.x - lastCrop.x);
        const y = Math.max(0, rect.y - lastCrop.y);
        return { x, y, w: Math.min(lastCrop.w, rect.x + rect.w - lastCrop.x) - x,
          h: Math.min(lastCrop.h, rect.y + rect.h - lastCrop.y) - y };
      }).filter((rect) => rect.w > 0 && rect.h > 0) };
    },
    reset: async (orig) => {
      await page.evaluate(({ x, y, usedOverflow }) => {
        if (usedOverflow) globalThis.__longshotOverflow?.reset();
        else {
          try {
            window.scrollTo({ left: x, top: y, behavior: "instant" });
          } catch {
            window.scrollTo(x, y);
          }
        }
        globalThis.__longshotHide?.reset();
      }, { x: orig.x, y: orig.y, usedOverflow: Boolean(overflow) });
    },
    captureTile: async () => {
      if (lastCrop?.w && lastCrop?.h) {
        const buf = await page.screenshot({
          type: "png",
          animations: "disabled",
          clip: { x: lastCrop.x, y: lastCrop.y, width: lastCrop.w, height: lastCrop.h },
        });
        return bufToDataUrl(buf);
      }
      return captureViewportPng(page);
    },
    onProgress: ({ text }) => progress(text),
  });
  progress("Stitching");
  const dpr = dim.devicePixelRatio || 1;
  const place = modalBase
    ? { base: new Uint8Array(modalBase), crop: overflow.crop, dpr, shell,
        width: modalBase.readUInt32BE(16), height: modalBase.readUInt32BE(20) }
    : null;
  let encoded = await encodeInPage(page, result.shots, { fullW: result.fullW, fullH: result.fullH, dpr }, settings, place);
  encoded = await applyByteBudget(page, encoded, settings);
  return { encoded, dim: captureDim, tiles: result.tiles, scroller };
}

async function reencodePng(page, buf, settings) {
  // PNG IHDR: width and height are big-endian at bytes 16 and 20.
  const png = Buffer.from(buf);
  const srcW = png.readUInt32BE(16);
  const srcH = png.readUInt32BE(20);
  const scale = limitScale(srcW, srcH, settings);
  const encoded = await reencodeEncoded(
    page,
    { data: new Uint8Array(buf) },
    {
      width: Math.max(1, Math.round(srcW * scale)),
      height: Math.max(1, Math.round(srcH * scale)),
      mime: settings.format === "pdf" ? "image/jpeg" : mimeFor(settings.format),
      quality: usesQuality(settings.format === "pdf" ? "jpeg" : settings.format) ? settings.quality : 1,
    },
  );
  return applyByteBudget(page, encoded, settings);
}

async function regionHashesInPage(page, data, mime) {
  return page.evaluate(
    async ({ data, mime, grid }) => {
      const bmp = await createImageBitmap(new Blob([data], { type: mime }));
      const canvas = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
      const hashes = [];
      const cellW = Math.max(1, Math.floor(bmp.width / grid));
      const cellH = Math.max(1, Math.floor(bmp.height / grid));
      for (let gy = 0; gy < grid; gy++) {
        for (let gx = 0; gx < grid; gx++) {
          const x0 = gx * cellW;
          const y0 = gy * cellH;
          const x1 = gx === grid - 1 ? bmp.width : x0 + cellW;
          const y1 = gy === grid - 1 ? bmp.height : y0 + cellH;
          let h = 2166136261;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const i = (y * bmp.width + x) * 4;
              h ^= img.data[i];
              h = Math.imul(h, 16777619);
              h ^= img.data[i + 1];
              h = Math.imul(h, 16777619);
              h ^= img.data[i + 2];
              h = Math.imul(h, 16777619);
            }
          }
          hashes.push((h >>> 0).toString(16).padStart(8, "0"));
        }
      }
      return hashes;
    },
    { data, mime, grid: REGION_GRID },
  );
}

async function visibleCapture(page, settings) {
  const dim = await measure(page);
  const buf = await page.screenshot({ type: "png", fullPage: false, animations: "disabled" });
  return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller: null };
}

async function nativeFullPage(page, settings) {
  settings.log("Native full-page screenshot (sticky chrome is not suppressed)");
  const dim = await measure(page);
  const scroller = documentScroller(dim);
  const dpr = dim.devicePixelRatio || 1;
  // A bitmap taller than the canvas limit cannot be decoded whole in the page, so
  // tall pages are shot in slices and stitched (scaled) like tiled captures.
  const sliceH = Math.floor(CANVAS_MAX_SIDE / 2 / dpr);
  if (dim.scrollHeight <= sliceH) {
    const buf = await page.screenshot({ type: "png", fullPage: true, animations: "disabled" });
    return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller };
  }
  const shots = [];
  for (let y = 0; y < dim.scrollHeight; y += sliceH) {
    const buf = await page.screenshot({
      type: "png",
      fullPage: true,
      animations: "disabled",
      clip: { x: 0, y, width: dim.scrollWidth, height: Math.min(sliceH, dim.scrollHeight - y) },
    });
    shots.push({ x: 0, y, dataUrl: bufToDataUrl(buf) });
  }
  settings.log("Stitching");
  let encoded = await encodeInPage(page, shots, { fullW: dim.scrollWidth, fullH: dim.scrollHeight, dpr }, settings);
  encoded = await applyByteBudget(page, encoded, settings);
  return { encoded, dim, tiles: shots.length, scroller };
}

// Playwright's setViewportSize also sets the emulated screen to the new size,
// and restoring the viewport cannot bring back a separate screen size. Refuse
// to resize a page whose screen was emulated apart from its viewport.
async function assertResizable(page, viewport, what) {
  const screen = await page.evaluate(() => ({ width: globalThis.screen.width, height: globalThis.screen.height }));
  if (screen.width !== viewport.width || screen.height !== viewport.height) {
    throw captureError(
      `${what} would reset this page's emulated ${screen.width}x${screen.height} screen to the viewport size; leave the viewport as it is or drop the screen emulation`,
      EXIT.ARGS,
    );
  }
}

// Single-shot capture for pages that redraw when scrolled: enlarge the
// viewport until neither the document, the chosen pane nor any other
// page-sized scroller (a sidebar, say) hides anything.
async function growFullPage(page, settings, options, state) {
  const original = page.viewportSize();
  if (!original) {
    throw captureError("engine grow needs a page with a fixed viewport; this page has viewport: null and cannot be resized and restored", EXIT.ARGS);
  }
  await assertResizable(page, original, "engine grow");
  const cap = options.growMax || GROW_MAX_DEFAULT;
  // Choose the pane without scrolling it: grow exists for pages that redraw on scroll.
  const findPane = () => page.evaluate(() => globalThis.__longshotOverflow?.find({ keepScroll: true }) || null);
  let overflow = options.overflow !== false ? await findPane() : null;
  // Other page-sized scrollers: a sidebar whose links run past the window hides
  // its tail just as the pane does. Listed once here and again after the hook.
  const trackTall = () => page.evaluate(() => globalThis.__longshotOverflow?.trackTall?.() || 0);
  if (options.overflow !== false) await trackTall();
  // Raw hidden heights: the document, the chosen pane, and each tracked scroller.
  const measureHidden = () => page.evaluate(() => {
    const root = document.documentElement;
    const doc = Math.max(root.scrollHeight, document.body?.scrollHeight || 0) - innerHeight;
    const o = globalThis.__longshotOverflow;
    const m = o?.metrics();
    const pane = m ? m.scrollHeight - m.clientHeight : 0;
    return { doc: Math.max(0, doc), pane: Math.max(0, pane), others: o?.tallHidden?.() || [] };
  });
  // Scrollers that did not follow the window (a fixed height in px). Grow stops
  // following them, so they cannot hold back the rest, and warns instead.
  const dropped = new Map();
  const summarize = (raw) => {
    const main = Math.max(raw.doc, raw.pane);
    const others = raw.others.map((h, i) => (dropped.has(i) ? 0 : h));
    return { raw, main, others, hidden: Math.max(main, ...others), pane: raw.pane > 0 && raw.pane >= raw.doc };
  };
  const hiddenNow = async () => summarize(await measureHidden());
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const resize = async (h) => {
    state.viewport ??= original;
    await page.setViewportSize({ width: original.width, height: h });
    await frames();
  };
  let height = original.height;
  let last = await hiddenNow();
  // The window height `last` was measured at.
  let lastHeight = height;
  let { hidden } = last;
  // Window heights tried, with what each left hidden, to step back down to.
  const tried = [{ height, raw: last.raw }];
  // Set when a step leaves as much hidden as before: the pane (or document) has
  // a height of its own, so a taller window only adds empty space below it.
  let stuck = null;
  const grow = async () => {
    // How much hidden height one pixel of window removes, from the last step. A
    // pane sized in vh (say 50vh) follows the window at part speed.
    let ratio = 1;
    // The document or chosen pane shrank in an earlier step.
    let mainProgressed = false;
    let retried = false;
    for (let i = 0; i < 8 && hidden > 0; i++) {
      // A part-speed pane's height lands on fractions of a pixel, and rounding can
      // leave a step with nothing gained. After earlier progress, confirm with a
      // larger step before calling the pane stuck.
      const step = Math.ceil(hidden / ratio) + (retried ? 8 : 0);
      const next = Math.min(cap, height + step);
      if (next <= height) break;
      const prev = last;
      const from = lastHeight;
      height = next;
      await resize(height);
      const now = await hiddenNow();
      tried.push({ height, raw: now.raw });
      last = now;
      lastHeight = height;
      hidden = now.hidden;
      // Measured from the last step that counted, so retries add up.
      const moved = height - from;
      // Each is judged on its own, so a scroller that follows the window cannot
      // hide a document or pane that does not, or the other way round.
      const mainStalled = prev.main > 0 && now.main >= prev.main;
      const lagging = now.others.flatMap((h, index) => (h > 0 && h >= prev.others[index] ? [index] : []));
      // A step of 16px or more moves anything that follows the window at 0.1
      // speed or faster by over a pixel. Another scroller is dropped only after
      // that much; a smaller step is retried, and a part-speed step sized for
      // it cannot run on to the cap.
      if ((mainStalled && mainProgressed && !retried) || (!mainStalled && lagging.length && moved < 16)) {
        retried = true;
        last = prev;
        lastHeight = from;
        continue;
      }
      retried = false;
      if (mainStalled) {
        stuck = { pane: now.pane, before: prev.main, after: now.main, height };
        // Capture as the caller left the page, not a window of mostly empty space.
        height = original.height;
        await page.setViewportSize(original);
        await frames();
        last = await hiddenNow();
        ({ hidden } = last);
        return;
      }
      if (now.main < prev.main) mainProgressed = true;
      if (lagging.length) {
        // Other scrollers that did not follow the window: stop following them.
        for (const index of lagging) dropped.set(index, { hidden: now.others[index], height });
        last = summarize(now.raw);
        hidden = last.hidden;
        // The steps may have been sized for the dropped scrollers. Use the
        // shortest window tried that leaves nothing hidden in what is still
        // followed. If even a full-speed step from the tallest window that
        // still hid something would stop short of this one, go back there and
        // grow on from it instead.
        const fits = tried.filter((t) => summarize(t.raw).hidden === 0).sort((a, b) => a.height - b.height);
        const base = tried
          .filter((t) => t.height < height && summarize(t.raw).hidden > 0)
          .sort((a, b) => b.height - a.height)[0];
        let to = fits[0] && fits[0].height < height ? fits[0] : null;
        if (!to && hidden === 0 && base && base.height + summarize(base.raw).hidden < height) to = base;
        if (to) {
          height = to.height;
          await resize(height);
          last = await hiddenNow();
          lastHeight = height;
          hidden = last.hidden;
          ratio = 1;
        }
        continue;
      }
      // Rate from whichever set the step: the largest hidden height before it.
      const lead = prev.others.reduce((best, h, index) => (h > best.h ? { h, index } : best), { h: prev.main, index: -1 });
      const after = lead.index < 0 ? now.main : now.others[lead.index];
      if (lead.h > after) ratio = Math.min(1, Math.max(0.1, (lead.h - after) / moved));
    }
  };
  await grow();
  if (options.beforeScreenshot) {
    await options.beforeScreenshot(page, {
      width: original.width,
      height,
      original: { width: original.width, height: original.height },
      hidden,
    });
    // The hook may have drawn more (say, rows loaded at the new size): grow again
    // to show it, within the cap. A pane that did not follow stays as it is.
    // If no pane hid enough before the hook, look again: the hook may have
    // filled one, which need not make the document any taller.
    if (options.overflow !== false && !(await page.evaluate(() => !!globalThis.__longshotOverflow?.metrics()))) {
      overflow = await findPane();
    }
    if (options.overflow !== false) await trackTall();
    // The hook may have made a dropped scroller follow the window. Follow them
    // all again; one that still does not is dropped again.
    if (!stuck) dropped.clear();
    last = await hiddenNow();
    lastHeight = height;
    ({ hidden } = last);
    if (!stuck && hidden > 0) await grow();
  }
  const warnings = [];
  for (const [index, drop] of dropped) {
    // What it hides at the size captured, not when it was dropped.
    const left = last.raw.others[index] || 0;
    if (!left) continue;
    const name = await page.evaluate((i) => globalThis.__longshotOverflow?.tallLabel?.(i), index);
    const message = `engine grow left ${left}px hidden in ${name || "a scrolling element"}: it did not follow the window (still hidden at ${drop.height}px)`;
    warnings.push(message);
    settings.log(`Warning: ${message}`);
  }
  if (stuck) {
    const what = stuck.pane ? "scrolling pane" : "page";
    const message = `engine grow stopped: the ${what} did not follow the window (${stuck.after}px still hidden at ${stuck.height}px, ${stuck.before}px before); captured at the original ${original.width}x${original.height}`;
    warnings.push(message);
    settings.log(`Warning: ${message}`);
  } else if (hidden > 0) {
    const message = `engine grow stopped at ${height}px (cap ${cap}); ${hidden}px still hidden`;
    warnings.push(message);
    settings.log(`Warning: ${message}`);
  } else {
    settings.log(`Grew viewport to ${height}px`);
  }
  // grow only adds height; say so when content also runs off to the side.
  const wide = await page.evaluate(() => {
    const root = document.documentElement;
    const doc = Math.max(root.scrollWidth, document.body?.scrollWidth || 0) - root.clientWidth;
    const o = globalThis.__longshotOverflow;
    const m = o?.metrics();
    const pane = m ? m.scrollWidth - m.clientWidth : 0;
    // A wide table in a sideways scroller of its own, inside the pane.
    return Math.max(0, doc, pane, o?.wideHidden?.() || 0);
  });
  if (wide > 1) {
    const message = `engine grow keeps the viewport width; ${wide}px of content to the side is not captured`;
    warnings.push(message);
    settings.log(`Warning: ${message}`);
  }
  const buf = await page.screenshot({ type: "png", fullPage: false, animations: "disabled" });
  const dim = await measure(page);
  // Report the scroller as captured, at the grown size.
  const scroller = await describeOverflow(page, overflow, dim);
  return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller, warnings };
}

async function selectorCapture(page, options, settings) {
  const loc = page.locator(options.selector).first();
  const count = await page.locator(options.selector).count();
  if (!count) {
    throw captureError(`Selector not found: ${options.selector}`, EXIT.TARGET);
  }
  const dim = await measure(page);
  const buf = await loc.screenshot({ type: "png", animations: "disabled" });
  return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller: null };
}

async function regionCapture(page, options, settings) {
  const dim = await measure(page);
  const buf = await page.screenshot({
    type: "png",
    animations: "disabled",
    clip: {
      x: options.region.x,
      y: options.region.y,
      width: options.region.w,
      height: options.region.h,
    },
  });
  return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller: null };
}

export function settingsFromOptions(options) {
  const format = options.format === "pdf" ? "jpeg" : options.format;
  return {
    ...DEFAULTS,
    format,
    outputIsPdf: options.format === "pdf",
    quality: DEFAULTS.quality,
    maxFileMB: options.maxBytes ? options.maxBytes / (1024 * 1024) : 0,
    downloadDirectory: "Longshot",
    filenameTemplate: "{title}-{date}",
  };
}

async function encodeOutput(options, encoded, dim, settings) {
  let body = Buffer.from(encoded.data);
  if (options.format === "pdf") {
    const pdf = jpegToPdfBlob(body, encoded.width, encoded.height, dim.title);
    body = Buffer.from(await pdf.arrayBuffer());
  }
  if (options.maxBytes && body.length > options.maxBytes) {
    const format = options.format === "pdf" ? "pdf" : settings.format;
    throw new Error(`Cannot meet --max-bytes (${options.maxBytes}); final ${format} is ${body.length} bytes`);
  }
  return body;
}

function outputTarget(options, encoded, dim, settings) {
  const record = {
    title: dim.title,
    url: dim.url,
    width: encoded.width,
    height: encoded.height,
    format: options.format === "pdf" ? "pdf" : settings.format,
    createdAt: Date.now(),
  };
  const leaf = filename(record, settings).split("/").pop();
  return uniquePath(resolve(options.out || leaf), existsSync);
}

// Records the window scroll and every scrolled or scrollable element, so the
// caller's page can be put back however the capture scrolled it (an inner pane
// that a selector screenshot scrolled into view, or a position the browser
// clamped when the viewport changed). Open shadow roots are included, since
// selectors reach into them. Called again before capture: elements already
// recorded keep their first position, and ones added since (say, during a
// wait) are recorded then. A navigation drops the global, so the next call
// starts a fresh snapshot of the new document.
function snapshotScrollInPage() {
  const snapshot = (globalThis.__longshotScroll ??= { x: window.scrollX, y: window.scrollY, elements: [] });
  const known = new Set(snapshot.elements.map(([node]) => node));
  const visit = (root) => {
    for (const node of root.querySelectorAll("*")) {
      if (!known.has(node) &&
        (node.scrollTop || node.scrollLeft || node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) {
        snapshot.elements.push([node, node.scrollLeft, node.scrollTop]);
        known.add(node);
      }
      if (node.shadowRoot) visit(node.shadowRoot);
    }
  };
  visit(document);
}

function restoreScrollInPage() {
  const snapshot = globalThis.__longshotScroll;
  delete globalThis.__longshotScroll;
  if (!snapshot) return;
  const put = (target, left, top) => {
    try {
      target.scrollTo({ left, top, behavior: "instant" });
    } catch {
      target.scrollTo(left, top);
    }
  };
  for (const [node, left, top] of snapshot.elements) {
    if (node.isConnected && (node.scrollLeft !== left || node.scrollTop !== top)) put(node, left, top);
  }
  if (window.scrollX !== snapshot.x || window.scrollY !== snapshot.y) put(window, snapshot.x, snapshot.y);
}

async function cleanup(page, state) {
  for (const [event, listener] of [["framenavigated", state.onNavigate], ["request", state.onRequest]]) {
    if (!listener) continue;
    try {
      page.off(event, listener);
    } catch {
      /* page closed */
    }
  }
  if (state.touched) {
    await Promise.resolve().then(() => page.evaluate(() => {
      try { globalThis.__longshotOverflow?.reset(); } catch { /* page navigated */ }
      try { globalThis.__longshotHide?.reset(); } catch { /* page navigated */ }
      delete globalThis.__longshotOverflow;
      delete globalThis.__longshotHide;
    })).catch(() => {});
  }
  if (state.viewport) {
    await Promise.resolve().then(() => page.setViewportSize(state.viewport)).catch(() => {});
  }
  if (state.session) {
    if (state.styleSheetId) {
      try {
        await state.session.send("DOM.enable");
        await state.session.send("CSS.enable");
        await state.session.send("CSS.setStyleSheetText", { styleSheetId: state.styleSheetId, text: "" });
      } catch {
        /* page closed or navigated: the sheet went with the document */
      }
    }
    await state.session.detach().catch(() => {});
  }
  // Last, once the viewport and layout are back to the caller's.
  if (state.scrollSaved) {
    await Promise.resolve().then(() => page.evaluate(restoreScrollInPage)).catch(() => {});
  }
}

/**
 * Captures a page the caller already holds. Shared by the CLI and the public API.
 * Never launches, closes, or (without options.url) navigates. Restores scroll,
 * styles, hidden elements and viewport on success and on failure.
 *
 * settings.log receives progress lines; settings.writeDefault makes a missing
 * options.out fall back to a generated filename (the CLI); otherwise nothing is
 * written unless options.out is set.
 *
 * Captures on the same page run one at a time, in call order: each one changes
 * and then restores page state (scroll, styles, viewport, globals), so two
 * running at once would undo each other's changes.
 */
const pageQueues = new WeakMap();

export async function capturePage(page, options, settings) {
  const previous = pageQueues.get(page) ?? Promise.resolve();
  const run = previous.then(() => capturePageNow(page, options, settings));
  const tail = run.catch(() => {});
  pageQueues.set(page, tail);
  try {
    return await run;
  } finally {
    if (pageQueues.get(page) === tail) pageQueues.delete(page);
  }
}

async function capturePageNow(page, options, settings) {
  const log = settings.log || (() => {});
  settings = { ...settings, log };
  const allow = normalizeAllowHosts(options.allowHosts);
  const state = { session: null, styleSheetId: null, viewport: null, scrollSaved: false, touched: false, onNavigate: null, onRequest: null };
  // Point checks can miss a page that leaves the list and comes back between
  // them, so every main-frame navigation during the call is checked as well:
  // each navigation request (every redirect hop included) and each commit.
  let leftList = null;
  const assertStayedOnList = (stage) => {
    if (leftList) assertUrlAllowed(leftList, allow, stage);
  };
  const noteMainFrameUrl = (frame, url) => {
    if (leftList || frame.parentFrame() !== null) return;
    if (!checkUrlAllowed(url, allow).ok) leftList = url;
  };
  const saveScroll = async () => {
    await page.evaluate(snapshotScrollInPage);
    state.scrollSaved = true;
  };
  try {
    if (!options.url && allow) assertUrlAllowed(page.url(), allow, "before capture");
    if (allow && typeof page.on === "function") {
      state.onNavigate = (frame) => {
        try {
          noteMainFrameUrl(frame, frame.url());
        } catch {
          /* frame detached */
        }
      };
      state.onRequest = (request) => {
        try {
          if (request.isNavigationRequest()) noteMainFrameUrl(request.frame(), request.url());
        } catch {
          /* service worker or detached frame */
        }
      };
      page.on("framenavigated", state.onNavigate);
      page.on("request", state.onRequest);
    }
    // Without a url the caller's page stays, so remember its scroll before
    // anything (a viewport change included) can move it.
    if (!options.url) await saveScroll();
    if (options.colorScheme || options.reducedMotion) {
      await page.emulateMedia({
        ...(options.colorScheme ? { colorScheme: options.colorScheme } : {}),
        ...(options.reducedMotion ? { reducedMotion: "reduce" } : {}),
      });
    }
    if (options.setViewport) {
      const original = page.viewportSize();
      if (!original) throw captureError("viewport cannot be set and restored on a page with viewport: null", EXIT.ARGS);
      await assertResizable(page, original, "viewport");
      state.viewport = original;
      await page.setViewportSize({ width: options.setViewport.width, height: options.setViewport.height });
    }
    if (options.url) {
      assertUrlAllowed(options.url, allow, "before navigation");
      log(`Opening ${options.url}`);
      let response;
      try {
        response = await page.goto(options.url, { waitUntil: "domcontentloaded", timeout: 60000 });
      } catch (error) {
        // A redirect off the list can make the load fail; report the refusal, not the symptom.
        assertStayedOnList("during a redirect");
        throw error;
      }
      if (allow) {
        for (const hop of redirectChain(response)) assertUrlAllowed(hop, allow, "during a redirect");
        assertUrlAllowed(page.url(), allow, "after navigation");
      }
      await saveScroll();
    }
    try {
      await runWaits(page, options, log);
    } catch (error) {
      // A wait that fails because the page went elsewhere is a host refusal.
      assertStayedOnList("while waiting (the page navigated off the list)");
      throw error;
    }
    if (allow) {
      assertStayedOnList("while waiting (the page navigated off the list)");
      assertUrlAllowed(page.url(), allow, "after waiting");
    }
    await validateHideSelectors(page, options.hide);
    // Add anything the waits created (or start afresh if the page navigated)
    // before the capture can scroll it.
    await saveScroll();

    state.touched = true;
    await installStyles(page, state, options.hide);
    await page.evaluate(installHideSession, HIDE_POLICY);
    // Grow picks its pane by hidden height alone, since it only adds height: a
    // wide table inside the pane must not outscore the pane. growMinHidden
    // lowers (or raises) the hidden height a pane needs before grow will follow
    // it. Other engines always use the shared policy.
    // Grow and wholeShell lengthen the pane in place and keep the page around
    // it, so a pane of any width will do; tiled and native take a pane only
    // when it is the page's main content (OVERFLOW_POLICY.minWidthRatio).
    const policy = options.fullPage && options.engine === "grow"
      ? { ...OVERFLOW_POLICY, minWidthRatio: 0, vertical: true, ...(options.growMinHidden ? { minExtra: options.growMinHidden } : {}) }
      : options.wholeShell
        ? { ...OVERFLOW_POLICY, minWidthRatio: 0 }
        : OVERFLOW_POLICY;
    await page.evaluate(bindOverflowCapture, policy);

    if (settings.outputIsPdf) settings = { ...settings, pdfTitle: await page.title() || "Page" };
    let result;
    const engine = options.fullPage ? options.engine : "viewport";
    try {
      if (options.selector) result = await selectorCapture(page, options, settings);
      else if (options.region) result = await regionCapture(page, options, settings);
      else if (options.fullPage && options.engine === "native") result = await nativeFullPage(page, settings);
      else if (options.fullPage && options.engine === "grow") result = await growFullPage(page, settings, options, state);
      else if (options.fullPage) result = await tiledFullPage(page, settings, options);
      else result = await visibleCapture(page, settings);
    } catch (error) {
      // A capture that fails because the page went elsewhere is a host refusal.
      assertStayedOnList("during capture (the page navigated off the list)");
      throw error;
    }

    const finalUrl = page.url();
    if (allow) {
      assertStayedOnList("during capture (the page navigated off the list)");
      assertUrlAllowed(finalUrl, allow, "after capture");
    }

    const body = await encodeOutput(options, result.encoded, result.dim, settings);
    const mime = settings.format === "pdf" ? "image/jpeg" : mimeFor(settings.format);
    let regions;
    try {
      regions = await regionHashesInPage(page, result.encoded.data, mime);
    } catch (error) {
      assertStayedOnList("before writing (the page navigated off the list)");
      throw error;
    }
    // Hashing runs in the page too, so check once more before anything is written.
    if (allow) {
      assertStayedOnList("before writing (the page navigated off the list)");
      assertUrlAllowed(page.url(), allow, "before writing");
    }
    let path;
    if (options.out || settings.writeDefault) {
      path = outputTarget(options, result.encoded, result.dim, settings);
      assertBaselineSafeOutput(path, options.baseline);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
    return {
      ...(path ? { path } : {}),
      buffer: body,
      width: result.encoded.width,
      height: result.encoded.height,
      format: options.format,
      bytes: body.length,
      engine,
      tiles: result.tiles,
      url: result.dim.url,
      finalUrl,
      scroller: result.scroller ?? null,
      warnings: result.warnings || [],
      sha256: sha256(body),
      regions,
    };
  } finally {
    await cleanup(page, state);
  }
}
