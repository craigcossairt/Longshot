// Capture logic that works on a Playwright Page someone else created.
// This module must not import playwright: the public API path runs on a Page
// from the caller's own Playwright install. Only duck-typed Page methods are used.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { REGION_GRID, sha256 } from "./verdict.mjs";
import { writeCapture } from "./output.mjs";
import {
  CANVAS_MAX_SIDE,
  captureLayout,
  fitLayout,
  paintLayout,
  visibleCoverage,
  DEFAULTS,
  EFFECTS_POLICY,
  HIDE_POLICY,
  OVERFLOW_POLICY,
  bindOverflowCapture,
  filename,
  fitFileSize,
  installHideSession,
  installScrollEffects,
  jpegToPdfBlob,
  limitScale,
  mimeFor,
  stitch,
  usesQuality,
} from "../extension/core/index.js";
import { EXIT, GROW_MAX_DEFAULT, WAIT_TIMEOUT_DEFAULT } from "./args.mjs";
import { assertUrlAllowed, checkUrlAllowed, normalizeAllowHosts } from "./host-guard.mjs";

export const CAPTURE_CSS = `
  html { scroll-behavior: auto !important; scrollbar-width: none !important; overflow-anchor: none !important; }
  body { scroll-behavior: auto !important; overflow-anchor: none !important; }
  * { scroll-behavior: auto !important; scroll-snap-type: none !important; }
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


// Chromium occasionally has no composited frame available for a screenshot.
// Give it one more chance, without repeating navigation, waits or user hooks.
async function screenshot(page, options, target = page) {
  if (!page.on || !page.off) return target.screenshot(options);
  let moved = false;
  const onNavigate = (frame) => { if (frame === page.mainFrame()) moved = true; };
  page.on("framenavigated", onNavigate);
  try {
    return await target.screenshot(options);
  } catch (error) {
    if (moved || page.isClosed() ||
        !error?.message?.includes("Protocol error (Page.captureScreenshot): Unable to capture screenshot")) throw error;
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (moved || page.isClosed()) throw error;
    const bytes = await target.screenshot(options);
    if (moved) throw error;
    return bytes;
  } finally {
    page.off("framenavigated", onNavigate);
  }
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
async function installStyles(page, state, hide, fullPage) {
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
  await session.send("CSS.setStyleSheetText", { styleSheetId,
    text: [fullPage && CAPTURE_CSS, extra].filter(Boolean).join("\n") });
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

async function encodeInPage(page, result, dpr, settings) {
  const { scale, layout } = fitLayout(result, dpr, settings);
  const format = settings.format === "pdf" ? "jpeg" : settings.format;
  const mime = mimeFor(format);
  const quality = usesQuality(format) ? settings.quality : 1;
  // Pass handles directly so a caller's Playwright instance owns all of them.
  // Keep the decoded canvases in Chromium until the final encode.
  const images = await page.evaluateHandle(() => []);
  try {
    for (const { shots, fullW, fullH } of result.layers) {
      const image = await page.evaluateHandle(stitch, {
        shots: shots.map(({ dataUrl, ...rest }) => ({ ...rest, bytes: new Uint8Array(dataUrl) })),
        fullW, fullH, dpr, scale,
      });
      try {
        await images.evaluate((parts, part) => { parts.push(part); }, image);
      } finally {
        await image.dispose();
      }
    }
    const canvas = await images.evaluateHandle(paintLayout, layout);
    try {
      const raw = await canvas.evaluate(async (out, options) => {
        const blob = await out.convertToBlob(options);
        return { data: new Uint8Array(await blob.arrayBuffer()), type: blob.type, width: out.width, height: out.height };
      }, { type: mime, quality });
      return encodedResult(raw, mime);
    } finally {
      await canvas.dispose();
    }
  } finally {
    await images.dispose();
  }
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

/**
 * For --fast: ends a fixed pause early once the page has stopped changing.
 * The pause stays the upper limit, so a page that never goes quiet is captured
 * with the usual timing. Work the page delays with a timer cannot be seen.
 * The first pause, and every pause until the network has gone idle once, runs
 * in full. Requests a caller's page opened after that are looked up; where
 * Playwright cannot list them (before 1.56), no pause is shortened.
 */
export function watchForQuiet(page) {
  let first = true;
  let idle = false;
  const listed = typeof page.requests === "function";
  if (listed) page.waitForLoadState("networkidle", { timeout: 0 }).then(() => { idle = true; }, () => {});
  const open = new Set();
  const add = (request) => open.add(request);
  const remove = (request) => open.delete(request);
  const events = [["request", add], ["requestfinished", remove], ["requestfailed", remove]];
  const watching = typeof page.on === "function" && typeof page.off === "function";
  if (watching) for (const [event, listener] of events) page.on(event, listener);
  if (listed) {
    page.requests().then((requests) => requests.forEach((request) => {
      add(request);
      request.response().then((response) => response?.finished()).catch(() => {}).finally(() => remove(request));
    }), () => {});
  }
  return {
    async wait(ms) {
      if (first || !idle) {
        first = false;
        return delay(ms);
      }
      const end = Date.now() + ms;
      for (let left = ms; left > 0; left = end - Date.now()) {
        await page.evaluate((limit) => new Promise((resolve) => {
          let still = 0;
          let frame = 0;
          const observer = new MutationObserver(() => { still = 0; });
          observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
          const finish = () => {
            observer.disconnect();
            clearTimeout(timer);
            cancelAnimationFrame(frame);
            resolve();
          };
          const timer = setTimeout(finish, limit);
          const loading = () => [...document.images].some((img) => {
            if (img.complete) return false;
            const r = img.getBoundingClientRect();
            return r.bottom > 0 && r.top < innerHeight;
          });
          const moving = () => document.getAnimations().some((a) => a.timeline === document.timeline &&
            a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime));
          const check = () => {
            still = loading() || moving() ? 0 : still + 1;
            if (still > 2) finish();
            else frame = requestAnimationFrame(check);
          };
          frame = requestAnimationFrame(check);
        }), left);
        if (!open.size) return;
        await delay(Math.min(20, Math.max(0, end - Date.now())));
      }
    },
    stop() {
      if (watching) for (const [event, listener] of events) page.off(event, listener);
    },
  };
}

async function tiledFullPage(page, settings, options) {
  const quiet = options.fast ? watchForQuiet(page) : null;
  try {
    return await captureTiles(page, settings, options, quiet ? quiet.wait : delay);
  } finally {
    quiet?.stop();
  }
}

async function captureTiles(page, settings, options, pause) {
  await page.evaluate(() => globalThis.__longshotEffects.prepare());
  const dim = await measure(page);
  const mode = options.overflow === false ? "preserve" : options.paneSelector ? "selected"
    : options.wholeShell ? "all" : options.panes || "auto";
  const plan = await page.evaluate((opts) => globalThis.__longshotOverflow.plan(opts),
    { mode, selector: options.paneSelector });
  if (plan.error) throw captureError(`${plan.error}: ${options.paneSelector}`, plan.invalid ? EXIT.ARGS : EXIT.TARGET);
  let active = false;
  const result = await captureLayout({
    dim, mode, plan, delay: pause, keepFrame: mode !== "auto", expandHint: "Use --panes all to include it.",
    activate: (index, modal) => {
      active = true;
      return page.evaluate(({ index, modal }) => globalThis.__longshotOverflow.activate(index, modal), { index, modal });
    },
    inventory: () => page.evaluate(() => globalThis.__longshotOverflow.inventory(true)),
    measure: () => active ? page.evaluate(() => globalThis.__longshotOverflow.measurePane()) : measure(page),
    scroll: (x, y) => page.evaluate(async ({ x, y }) => {
      if (globalThis.__longshotOverflow.active()) return globalThis.__longshotOverflow.scroll(x, y);
      await globalThis.__longshotEffects.lookahead(x, y);
      window.scrollTo({ left: x, top: y, behavior: "instant" });
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      globalThis.__longshotEffects.settle();
      return { x: window.scrollX, y: window.scrollY };
    }, { x, y }),
    hideChrome: (opts) => page.evaluate((opts) => globalThis.__longshotHide.hide(opts), opts),
    restore: (orig) => page.evaluate(({ x, y }) => {
      globalThis.__longshotHide.reset();
      if (globalThis.__longshotOverflow.active()) globalThis.__longshotOverflow.reset();
      else window.scrollTo({ left: x, top: y, behavior: "instant" });
    }, orig),
    captureTile: (crop) => screenshot(page, {
      type: "png", fullPage: false, animations: "disabled",
      ...(crop && { clip: { x: crop.x, y: crop.y, width: crop.w, height: crop.h } }),
    }),
    onProgress: ({ text }) => settings.log(text),
  });
  settings.log("Stitching");
  const rendered = await encodeInPage(page, result, dim.devicePixelRatio || 1, settings);
  const encoded = await applyByteBudget(page, rendered, settings);
  const { tiles, scroller, panes, complete, warnings } = result;
  return { encoded, dim, tiles, scroller, panes, complete, warnings };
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
  const buf = await screenshot(page, { type: "png", fullPage: false });
  return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller: null };
}

async function nativeFullPage(page, settings, options) {
  settings.log("Native full-page screenshot (sticky chrome is not suppressed)");
  const dim = await measure(page);
  const scroller = documentScroller(dim);
  const dpr = dim.devicePixelRatio || 1;
  const panes = (await page.evaluate(() => globalThis.__longshotOverflow.inventory(true))).map(visibleCoverage);
  const warnings = options.overflow !== false && panes.some((p) => !p.complete)
    ? ["Native full-page capture leaves scrolling panels as shown. Use tiled capture with --panes all to expand them."] : [];
  const info = { dim, scroller, panes, warnings };
  // A bitmap taller than the canvas limit cannot be decoded whole in the page, so
  // tall pages are shot in slices and stitched (scaled) like tiled captures.
  const sliceH = Math.floor(CANVAS_MAX_SIDE / 2 / dpr);
  if (dim.scrollHeight <= sliceH) {
    const buf = await screenshot(page, { type: "png", fullPage: true, animations: "disabled" });
    return { encoded: await reencodePng(page, buf, settings), tiles: 1, ...info };
  }
  const shots = [];
  for (let y = 0; y < dim.scrollHeight; y += sliceH) {
    const buf = await screenshot(page, {
      type: "png",
      fullPage: true,
      animations: "disabled",
      clip: { x: 0, y, width: dim.scrollWidth, height: Math.min(sliceH, dim.scrollHeight - y) },
    });
    shots.push({ x: 0, y, dataUrl: buf });
  }
  settings.log("Stitching");
  let encoded = await encodeInPage(page, { layers: [{ shots, fullW: dim.scrollWidth, fullH: dim.scrollHeight }] }, dpr, settings);
  encoded = await applyByteBudget(page, encoded, settings);
  return { encoded, tiles: shots.length, ...info };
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
  const buf = await screenshot(page, { type: "png", fullPage: false, animations: "disabled" });
  const dim = await measure(page);
  // Report the scroller as captured, at the grown size.
  const scroller = await describeOverflow(page, overflow, dim);
  const panes = (await page.evaluate(() => globalThis.__longshotOverflow.inventory(true))).map(visibleCoverage);
  const partial = options.overflow !== false && panes.some((p) => !p.complete);
  const complete = !partial && !warnings.length;
  if (partial && !warnings.length && (options.requireComplete || options.panes === "all")) {
    warnings.push("Some panels still have hidden content after growing the viewport. Try tiled capture with --panes all.");
  }
  return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller, warnings, panes, complete };
}

async function selectorCapture(page, options, settings) {
  const loc = page.locator(options.selector).first();
  const count = await page.locator(options.selector).count();
  if (!count) {
    throw captureError(`Selector not found: ${options.selector}`, EXIT.TARGET);
  }
  const dim = await measure(page);
  const buf = await screenshot(page, { type: "png", animations: "disabled" }, loc);
  return { encoded: await reencodePng(page, buf, settings), dim, tiles: 1, scroller: null };
}

async function regionCapture(page, options, settings) {
  const dim = await measure(page);
  const buf = await screenshot(page, {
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
  return resolve(options.out || leaf);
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
      try { globalThis.__longshotEffects?.reset(); } catch { /* page navigated */ }
      try { globalThis.__longshotOverflow?.finish(); } catch { /* page navigated */ }
      try { globalThis.__longshotHide?.reset(); } catch { /* page navigated */ }
      delete globalThis.__longshotEffects;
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

    if (options.fullPage || options.hide?.length) await installStyles(page, state, options.hide, options.fullPage);
    // Grow picks its pane by hidden height alone, since it only adds height: a
    // wide table inside the pane must not outscore the pane. growMinHidden
    // lowers (or raises) the hidden height a pane needs before grow will follow
    // it. Other engines always use the shared policy.
    // Grow and wholeShell lengthen the pane in place and keep the page around
    // it, so a pane of any width will do; tiled and native take a pane only
    // when it is the page's main content (OVERFLOW_POLICY.minWidthRatio).
    const policy = options.fullPage && options.engine === "grow"
      ? { ...OVERFLOW_POLICY, minWidthRatio: 0, vertical: true,
          minExtra: options.growMinHidden ?? (options.panes === "all" ? 1 : OVERFLOW_POLICY.minExtra) }
      : options.wholeShell
        ? { ...OVERFLOW_POLICY, minWidthRatio: 0 }
        : OVERFLOW_POLICY;
    if (options.fullPage) {
      state.touched = true;
      await page.evaluate(installHideSession, HIDE_POLICY);
      await page.evaluate(bindOverflowCapture, policy);
      if (options.engine !== "native" && options.engine !== "grow") await page.evaluate(installScrollEffects, EFFECTS_POLICY);
    }

    if (settings.outputIsPdf) settings = { ...settings, pdfTitle: await page.title() || "Page" };
    let result;
    const engine = options.fullPage ? options.engine : "viewport";
    try {
      if (options.selector) result = await selectorCapture(page, options, settings);
      else if (options.region) result = await regionCapture(page, options, settings);
      else if (options.fullPage && options.engine === "native") result = await nativeFullPage(page, settings, options);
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
    const output = {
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
      panes: result.panes || [],
      complete: result.complete ?? !result.warnings?.length,
      warnings: result.warnings || [],
      sha256: sha256(body),
      regions,
    };
    if (options.out || settings.writeDefault) {
      output.path = writeCapture(outputTarget(options, result.encoded, result.dim, settings), output, options, settings.writeDefault);
    }
    return output;
  } finally {
    await cleanup(page, state);
  }
}
