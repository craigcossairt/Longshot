// Public API: import { captureOnPage } from "@craigcossairt/longshot".
// Works on a Playwright Page the caller already holds (for example, one that
// has signed in). This module and its imports never load playwright.
import { EXIT, GROW_MAX_DEFAULT, WAIT_TIMEOUT_DEFAULT, WAIT_TIMEOUT_MAX, paneOptionsError, validHideSelector } from "./args.mjs";
import { normalizeAllowHosts } from "./host-guard.mjs";
import { validateOutput } from "./output.mjs";
import { capturePage, captureError, settingsFromOptions } from "./page-capture.mjs";
import { buildVerdict, compareVerdict, parseBaseline } from "./verdict.mjs";

export { EXIT, buildVerdict, compareVerdict, parseBaseline };
export { compareImages } from "./pixel-diff.mjs";

const ENGINES = new Set(["tiled", "native", "grow"]);
const FORMATS = new Set(["png", "jpeg", "webp", "avif", "pdf"]);

function isPageLike(page) {
  return Boolean(page) && ["evaluate", "screenshot", "context", "url", "viewportSize"].every((name) => typeof page[name] === "function");
}

function positiveInt(value, name) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value <= 0) throw captureError(`${name} must be a positive whole number`, EXIT.ARGS);
  return value;
}

function normalizeOptions(input) {
  const o = input ?? {};
  if (typeof o !== "object") throw captureError("options must be an object", EXIT.ARGS);
  if (o.out != null) validateOutput(o.out);
  const fullPage = !(o.selector || o.region) && o.fullPage !== false;
  const engine = o.engine ?? "tiled";
  if (!ENGINES.has(engine)) throw captureError("engine must be tiled, native, or grow", EXIT.ARGS);
  if (engine === "grow" && !fullPage) throw captureError("engine grow needs a full-page capture", EXIT.ARGS);
  if (o.growMax != null && engine !== "grow") throw captureError("growMax applies only to engine grow", EXIT.ARGS);
  if (o.growMinHidden != null && engine !== "grow") throw captureError("growMinHidden applies only to engine grow", EXIT.ARGS);
  if (o.beforeScreenshot != null && engine !== "grow") throw captureError("beforeScreenshot applies only to engine grow", EXIT.ARGS);
  if (o.beforeScreenshot != null && typeof o.beforeScreenshot !== "function") {
    throw captureError("beforeScreenshot must be a function", EXIT.ARGS);
  }
  const format = o.format ?? "png";
  if (!FORMATS.has(format)) throw captureError("format must be png, jpeg, webp, avif, or pdf", EXIT.ARGS);
  if (o.colorScheme != null && o.colorScheme !== "light" && o.colorScheme !== "dark") {
    throw captureError("colorScheme must be light or dark", EXIT.ARGS);
  }
  const hide = o.hide == null ? [] : [].concat(o.hide).map(String);
  for (const selector of hide) {
    const problem = validHideSelector(selector);
    if (problem) throw captureError(problem.replace("--hide", "hide"), EXIT.ARGS);
  }
  let allowHosts = null;
  try {
    allowHosts = o.allowHosts == null ? null : [].concat(o.allowHosts);
    // An empty list must not quietly mean "no guard" (say, an unset config value).
    if (allowHosts && !allowHosts.length) throw new Error("allowHosts is empty; omit it to capture any host");
    normalizeAllowHosts(allowHosts);
  } catch (error) {
    throw captureError(error.message, EXIT.ARGS);
  }
  if (o.wholeShell && !(fullPage && engine === "tiled")) {
    throw captureError("wholeShell needs a full-page tiled capture", EXIT.ARGS);
  }
  if (o.fast && !(fullPage && engine === "tiled")) {
    throw captureError("fast needs a full-page tiled capture", EXIT.ARGS);
  }
  const paneError = paneOptionsError({ ...o, panes: o.panes ?? "auto", fullPage, engine });
  if (paneError) {
    // Translate the common CLI validation messages to the public option names.
    const message = paneError.replace(/--([a-z-]+)/g, (_, flag) =>
      flag === "no-overflow" ? "overflow: false" : flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
    throw captureError(message, EXIT.ARGS);
  }
  if (o.viewport != null && !(Number.isInteger(o.viewport.width) && o.viewport.width > 0 && Number.isInteger(o.viewport.height) && o.viewport.height > 0)) {
    throw captureError("viewport must be { width, height } in whole CSS pixels", EXIT.ARGS);
  }
  if (o.region != null) {
    const { x, y, w, h } = o.region;
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw captureError("region must be { x, y, w, h }", EXIT.ARGS);
  }
  if (o.waitTimeout != null && o.waitTimeout > WAIT_TIMEOUT_MAX) {
    throw captureError(`waitTimeout must be at most ${WAIT_TIMEOUT_MAX}`, EXIT.ARGS);
  }
  if (o.maxBytes != null && !(Number.isFinite(o.maxBytes) && o.maxBytes > 0)) {
    throw captureError("maxBytes must be a positive number", EXIT.ARGS);
  }
  return {
    url: o.url ?? null,
    fullPage,
    selector: o.selector ?? null,
    // Copied, so a caller changing its objects while the call is queued cannot change this capture.
    region: o.region == null ? null : { x: o.region.x, y: o.region.y, w: o.region.w, h: o.region.h },
    engine,
    overflow: o.overflow !== false,
    fast: Boolean(o.fast),
    format,
    maxBytes: o.maxBytes ?? 0,
    out: o.out ?? null,
    baseline: o.baseline ?? null,
    wait: o.wait == null ? null : Array.isArray(o.wait) ? [...o.wait] : o.wait,
    waitStable: positiveInt(o.waitStable, "waitStable") ?? 0,
    waitTimeout: positiveInt(o.waitTimeout, "waitTimeout") ?? WAIT_TIMEOUT_DEFAULT,
    colorScheme: o.colorScheme ?? null,
    reducedMotion: Boolean(o.reducedMotion),
    hide: hide.map((s) => s.trim()),
    allowHosts,
    wholeShell: Boolean(o.wholeShell),
    panes: o.panes ?? "auto",
    paneSelector: o.paneSelector?.trim() ?? null,
    requireComplete: Boolean(o.requireComplete),
    growMax: positiveInt(o.growMax, "growMax") ?? GROW_MAX_DEFAULT,
    // Unset follows the engine's policy, including the lower limit for panes: "all".
    growMinHidden: positiveInt(o.growMinHidden, "growMinHidden") ?? null,
    beforeScreenshot: o.beforeScreenshot ?? null,
    setViewport: o.viewport == null ? null : { width: o.viewport.width, height: o.viewport.height },
  };
}

/**
 * Captures a Playwright Page the caller owns and has already navigated.
 *
 * Never launches a browser, never closes the page, context or browser, never
 * navigates unless `url` is given, and never changes the viewport unless
 * `viewport` or `engine: "grow"` asks it to (both are restored). Scroll
 * positions, injected styles and hidden elements are restored on success and
 * on failure. Media emulation from `colorScheme` / `reducedMotion` stays on the
 * page, as with page.emulateMedia.
 *
 * Returns { buffer, width, height, format, bytes, engine, tiles, url, finalUrl,
 * scroller, panes, complete, warnings, sha256, regions, verdict, path? }. A file is written
 * only when `out` is given.
 *
 * Errors carry a numeric `code` from EXIT (6 wait-stable timeout, 7 host not
 * allowed, 2 bad options) and, for those two guards, a string `reason`.
 * With requireComplete, an incomplete capture throws code 8. error.result
 * contains the partial capture and its diagnostics.
 *
 * With `engine: "grow"`, `beforeScreenshot(page, info)` is awaited once, at
 * the final window size and right before the screenshot, with the same `page`
 * passed here; `info` is { width, height, original: { width, height }, hidden }.
 * An error it throws reaches the caller as the same object, with the page
 * restored.
 */
export async function captureOnPage(page, options = {}) {
  if (!isPageLike(page)) {
    throw new TypeError("captureOnPage needs a Playwright Page (from any Playwright install) as its first argument");
  }
  const normalized = normalizeOptions(options);
  const settings = {
    ...settingsFromOptions(normalized),
    log: typeof options?.onProgress === "function" ? options.onProgress : () => {},
    writeDefault: false,
  };
  const result = await capturePage(page, normalized, settings);
  const shot = { ...result, verdict: buildVerdict(result) };
  if (normalized.requireComplete && shot.complete !== true) {
    const error = captureError("Capture is incomplete", EXIT.INCOMPLETE, "incomplete");
    error.result = shot;
    throw error;
  }
  return shot;
}

// The same function under the name some callers expect.
export const captureFullPage = captureOnPage;
