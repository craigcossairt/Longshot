import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { EXIT } from "./args.mjs";
import { assertUrlAllowed, checkUrlAllowed, normalizeAllowHosts } from "./host-guard.mjs";
import { capturePage, captureError, settingsFromOptions } from "./page-capture.mjs";

function progress(message) {
  process.stderr.write(`${message}\n`);
}

// Reads a Playwright storageState file once. Fails closed, and never repeats
// any of the file's contents in an error (JSON.parse messages can quote it).
export function readStorageState(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw captureError(`--storage-state file could not be read (${error?.code || "read error"})`, EXIT.ARGS);
  }
  let state;
  try {
    state = JSON.parse(text);
  } catch {
    throw captureError("--storage-state file is not valid JSON", EXIT.ARGS);
  }
  const isArrayOrMissing = (value) => value === undefined || Array.isArray(value);
  if (!state || typeof state !== "object" || Array.isArray(state) ||
      !(Array.isArray(state.cookies) || Array.isArray(state.origins)) ||
      !isArrayOrMissing(state.cookies) || !isArrayOrMissing(state.origins)) {
    throw captureError("--storage-state file is not a Playwright storageState object (cookies and/or origins arrays)", EXIT.ARGS);
  }
  return { cookies: state.cookies || [], origins: state.origins || [] };
}

async function withBrowser(options, fn) {
  let browser;
  try {
    if (options.cdp) {
      progress(`Connecting over CDP`);
      browser = await chromium.connectOverCDP(options.cdp);
    } else {
      const launchOpts = {
        headless: !options.headed,
      };
      if (options.channel !== "chromium") launchOpts.channel = options.channel;
      progress(`Launching ${options.channel}`);
      browser = await chromium.launch(launchOpts);
    }
  } catch (error) {
    const err = new Error(String(error?.message || error));
    err.code = EXIT.BROWSER;
    throw err;
  }

  try {
    return await fn(browser);
  } finally {
    // For connectOverCDP, close releases the connection; the external browser stays open.
    await browser.close().catch(() => {});
  }
}

async function openPage(browser, options, storageState) {
  let context;
  if (options.cdp) {
    context = browser.contexts()[0] || (await browser.newContext());
  } else {
    try {
      context = await browser.newContext({
        viewport: { width: options.viewport.width, height: options.viewport.height },
        deviceScaleFactor: options.viewport.scale,
        bypassCSP: true,
        ...(storageState ? { storageState } : {}),
      });
    } catch (error) {
      // Playwright's validation messages can quote cookie fields.
      if (storageState) throw captureError("--storage-state was rejected by the browser (malformed cookies or origins)", EXIT.ARGS);
      throw error;
    }
  }
  // Over --cdp, open a fresh tab rather than navigating one the user already has open.
  let page;
  try {
    page = await context.newPage();
    if (options.cdp) {
      await page.setViewportSize({ width: options.viewport.width, height: options.viewport.height });
    }
    return page;
  } catch (error) {
    if (options.cdp) await page?.close().catch(() => {});
    else await context.close().catch(() => {});
    throw error;
  }
}

// Launch once per command. A fresh context for each job prevents one site's
// local changes from altering subsequent captures. Existing CDP sessions keep
// their context and we only close the tab created for that particular job.
export async function withCaptureSession(options, run) {
  if (options.storageState != null && options.cdp) {
    throw captureError("--storage-state cannot be combined with --cdp", EXIT.ARGS);
  }
  // A completely refused batch needs no browser. Keep individual failures
  // in its manifest and still let other URLs in a mixed batch run.
  const allow = normalizeAllowHosts(options.allowHosts);
  if (!options.batch) assertUrlAllowed(options.url, allow, "before navigation");
  if (options.batch && !options.urls.some((url) => checkUrlAllowed(url, allow).ok)) {
    return run(async (job) => assertUrlAllowed(job.url, allow, "before navigation"));
  }
  const storageState = options.storageState != null ? readStorageState(options.storageState) : null;
  return withBrowser(options, (browser) => run(async (job) => {
    assertUrlAllowed(job.url, allow, "before navigation");
    const settings = { ...settingsFromOptions(job), log: progress, writeDefault: true };
    const page = await openPage(browser, job, storageState);
    try {
      return await capturePage(page, job, settings);
    } finally {
      if (options.cdp) await page.close().catch(() => {});
      else await page.context().close().catch(() => {});
    }
  }, browser));
}

export async function capture(options) {
  return withCaptureSession(options, async (captureOne) => {
    const { buffer, ...result } = await captureOne(options);
    return result;
  });
}
