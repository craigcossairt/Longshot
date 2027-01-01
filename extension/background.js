import {
  EFFECTS_POLICY,
  HIDE_POLICY,
  OVERFLOW_POLICY,
  bindOverflowCapture,
  cropVisible,
  captureLayout,
  fitLayout,
  paintLayout,
  filename,
  fitFileSize,
  fitLimits,
  installHideSession,
  installScrollEffects,
  limitScale,
  mimeFor,
  stitch,
} from "./core/index.js";
import { getSettings, saveExport } from "./export.js";
import { captureMessages } from "./capture-messages.js";
import { longshotMigrateCurrent, longshotPushHistory, longshotSetCurrent } from "./history.js";

function isBrowserUiPage(url) {
  return /^(chrome|brave|edge|about|view-source):/i.test(url || "");
}

function canInjectIntoTab(url) {
  if (!url || isBrowserUiPage(url)) return false;
  if (/^(chrome-extension|moz-extension|data|blob):/i.test(url)) return false;
  return true;
}

function isOwnExtensionPage(url) {
  try {
    return Boolean(url && url.startsWith(chrome.runtime.getURL("")));
  } catch {
    return false;
  }
}

function sendToTab(tabId, msg, ownPage) {
  if (!ownPage) return chrome.tabs.sendMessage(tabId, msg);
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ ...msg, longshotTargetTabId: tabId }, (res) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(res);
    });
  });
}

function createCanvas(width, height) {
  return new OffscreenCanvas(width, height);
}

async function decode(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

async function encode(canvas, { type, quality }) {
  const blob = await canvas.convertToBlob({ type, quality });
  return { size: blob.size, blob };
}

let captureInFlight = false;
let lastCaptureAt = 0;

async function applyActionPopup() {
  const settings = await getSettings();
  await chrome.action.setPopup({ popup: settings.oneClickCapture ? "" : "popup.html" });
}

function startCapture(mode, sendResponse) {
  if (captureInFlight) {
    sendResponse?.({ ok: false, error: "Capture already in progress" });
    return Promise.resolve();
  }
  captureInFlight = true;
  void chrome.action.setBadgeText({ text: "" });
  void chrome.action.setTitle({ title: "Capture this page" });
  return captureActive(mode || "full", { popup: Boolean(sendResponse) })
    .then((result) => {
      try {
        sendResponse?.({ ok: true, ...result });
      } catch {
        /* popup closed */
      }
    })
    .catch((error) => {
      const message = friendlyError(error);
      try {
        sendResponse?.({ ok: false, error: message });
      } catch {
        /* popup closed */
      }
      void chrome.action.setBadgeText({ text: "!" });
      void chrome.action.setTitle({ title: message });
    })
    .finally(() => {
      captureInFlight = false;
    });
}

void longshotMigrateCurrent().catch(() => console.warn("Could not clean up the previous capture reference."));
void applyActionPopup();
chrome.runtime.onInstalled.addListener(() => void applyActionPopup());
chrome.runtime.onStartup.addListener(() => void applyActionPopup());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && (changes.oneClickCapture || changes.oneClickMode)) {
    void applyActionPopup();
  }
});
chrome.action.onClicked.addListener(async () => {
  const settings = await getSettings();
  if (!settings.oneClickCapture) return;
  await startCapture(settings.oneClickMode || "full");
});
chrome.commands.onCommand.addListener((command) => {
  if (command === "capture-full-page") {
    void startCapture("full");
  }
});

// Offscreen documents never have focus, so navigator.clipboard.write fails there
// ("Document is not focused"). Write from the captured tab instead, which has focus
// after a keyboard shortcut or one-click capture.
async function copyPngViaTab(tabId, dataUrl) {
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [dataUrl],
      func: async (url) => {
        try {
          const blob = await (await fetch(url)).blob();
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          return true;
        } catch {
          return false;
        }
      },
    });
    return injection?.result === true;
  } catch {
    return false;
  }
}

function showSkipResult(record) {
  if (record.complete === false) {
    void chrome.action.setBadgeText({ text: "!" });
    void chrome.action.setTitle({ title: "Partial capture. " + captureMessages(record)[0] });
    return;
  }
  void chrome.action.setBadgeBackgroundColor({ color: "#d2d6d0" });
  void chrome.action.setBadgeText({ text: "ok" });
  setTimeout(async () => {
    if (await chrome.action.getBadgeText({}) === "ok") await chrome.action.setBadgeText({ text: "" });
  }, 1800);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.longshotTargetTabId != null) return;
  if (msg.type === "LONGSHOT_PREPARE_HIDE" && sender.tab?.id != null) {
    installHideInTab(sender.tab.id).then(() => sendResponse(true), () => sendResponse(false));
    return true;
  }
  if (msg.type === "LONGSHOT_CAPTURE") {
    startCapture(msg.mode || "full", sendResponse);
    return true;
  }
});

function installHideInTab(tabId) {
  return chrome.scripting.executeScript({
    target: { tabId },
    func: installHideSession,
    args: [HIDE_POLICY],
  });
}

async function ensureContent(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "LONGSHOT_PING" });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }
  await installHideInTab(tabId);
  await chrome.scripting.executeScript({
    target: { tabId },
    func: bindOverflowCapture,
    args: [OVERFLOW_POLICY],
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    func: installScrollEffects,
    args: [EFFECTS_POLICY],
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isQuotaError(error) {
  return /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(String(error?.message || error));
}

function friendlyError(error) {
  const message = String(error?.message || error || "Capture failed");
  if (isQuotaError(error)) {
    return "Chrome limited screenshot speed. Wait a second and try again.";
  }
  return message;
}

function report(text, meta = {}) {
  chrome.runtime.sendMessage({ type: "LONGSHOT_STATUS", text, ...meta }, () => {
    void chrome.runtime.lastError;
  });
}

function captureGapMs() {
  const perSecond = chrome.tabs.MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND || 2;
  return Math.ceil(1000 / perSecond) + 80;
}

// CaptureVisibleTab selects by window, so a tab change invalidates the entire capture.
function createCaptureGuard(tab) {
  let error;
  let rejectCancelled;
  const cancelled = new Promise((_, reject) => { rejectCancelled = reject; });
  cancelled.catch(() => {});
  const cancel = () => {
    if (!error) {
      error = new Error("Capture cancelled because the page or active tab changed. Try again on the intended page.");
      rejectCancelled(error);
    }
  };
  const activated = (info) => { if (info.windowId === tab.windowId && info.tabId !== tab.id) cancel(); };
  const readDocument = async () => {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] }, injectImmediately: true, func: () => null,
    });
    if (!frame?.documentId) throw new Error("Main document is unavailable");
    return frame.documentId;
  };
  const initialDocument = canInjectIntoTab(tab.url) ? readDocument() : null;
  initialDocument?.catch(cancel);
  const checkDocument = async () => {
    if (initialDocument && await readDocument() !== await initialDocument) cancel();
  };
  const updated = (id, change) => {
    if (id !== tab.id) return;
    if (change.url && change.url !== tab.url) cancel();
    // Tab loading also fires for subframes. Compare the main document identity
    // instead, including same-URL reloads, without requesting new permissions.
    else if (change.status && initialDocument) void checkDocument().catch(cancel);
    else if (change.status === "loading") cancel();
  };
  const removed = (id) => { if (id === tab.id) cancel(); };
  chrome.tabs.onActivated.addListener(activated);
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onRemoved.addListener(removed);
  return {
    wait(promise) { return Promise.race([promise, cancelled]); },
    async check() {
      if (error) throw error;
      const [current] = await Promise.race([chrome.tabs.query({ active: true, windowId: tab.windowId }), cancelled]);
      if (!current || current.id !== tab.id || current.url !== tab.url || current.pendingUrl) cancel();
      await Promise.race([checkDocument().catch(cancel), cancelled]);
      if (error) throw error;
    },
    close() {
      chrome.tabs.onActivated.removeListener(activated);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
    },
  };
}

async function captureVisibleTabPaced(tab, guard) {
  const gap = captureGapMs();
  const wait = lastCaptureAt + gap - Date.now();
  if (wait > 0) await guard.wait(delay(wait));

  let lastError;
  for (let attempt = 0; attempt < 8; attempt++) {
    lastCaptureAt = Date.now();
    try {
      await guard.check();
      const dataUrl = await guard.wait(chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }));
      await guard.check();
      if (!dataUrl) throw new Error("Empty capture");
      return dataUrl;
    } catch (error) {
      lastError = error;
      if (!isQuotaError(error)) throw error;
      await guard.wait(delay(1000 + attempt * 250));
    }
  }
  throw lastError;
}

async function finishCapture(canvas, dim, settings, { tab, popup, guard, alreadyScaled = false }) {
  const io = { decode, createCanvas, encode };
  canvas = fitLimits(canvas, alreadyScaled ? { ...settings, scalePercent: 100 } : settings, io);
  const mime = mimeFor(settings.format);
  const fitted = await fitFileSize(canvas, settings, io);
  canvas = fitted.canvas;
  const blob = fitted.encoded.blob;
  if (!blob || blob.type !== mime) {
    throw new Error(`This browser cannot encode ${String(settings.format).toUpperCase()}`);
  }
  if (!fitted.fits) throw new Error("The capture cannot fit the maximum file size. Increase the limit or choose another format.");
  await guard.check();
  guard.close();
  const dataUrl = await blobToDataUrl(blob);
  let record = {
    id: crypto.randomUUID(),
    title: dim.title,
    url: dim.url,
    dataUrl,
    width: canvas.width,
    height: canvas.height,
    format: settings.format,
    exportSettings: { quality: settings.quality, maxFileMB: settings.maxFileMB },
    complete: dim.complete ?? true,
    warnings: dim.warnings || [],
    panes: dim.panes || [],
    createdAt: Date.now(),
    byteSize: blob.size,
  };
  record = await longshotPushHistory(record);
  await longshotSetCurrent(record.id);
  if (settings.autoDownload || (settings.skipEditor && settings.skipEditorAction === "download")) {
    await saveExport(blob, filename(record, settings), settings);
  }
  if (settings.skipEditor) {
    if (settings.skipEditorAction === "download") {
      showSkipResult(record);
      return {};
    }
    const png = mime === "image/png" ? blob : await canvas.convertToBlob({ type: "image/png" });
    if (tab && canInjectIntoTab(tab.url) && (await copyPngViaTab(tab.id, await blobToDataUrl(png)))) {
      showSkipResult(record);
      return {};
    }
    // The popup has focus while it waits, so it can copy from history instead.
    if (popup) {
      if (record.complete === false) showSkipResult(record);
      return { copyId: record.id };
    }
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html?id=${encodeURIComponent(record.id)}`) });
  return {};
}

async function captureRegion(tab, settings, guard) {
  await guard.wait(ensureContent(tab.id));
  report("Select an area", { index: 0, total: 1, phase: "select" });
  try {
    const rect = await guard.wait(chrome.tabs.sendMessage(tab.id, { type: "LONGSHOT_SELECT_REGION" }));
    if (!rect?.w || !rect?.h) throw new Error("Selection cancelled");
    report("Capturing", { index: 1, total: 1, phase: "capture" });
    await delay(60);
    const dataUrl = await captureVisibleTabPaced(tab, guard);
    const canvas = await cropVisible(dataUrl, rect, rect.devicePixelRatio || 1, { decode, createCanvas });
    return finishCapture(canvas, rect, settings, { tab, popup: false, guard });
  } finally {
    await chrome.tabs.sendMessage(tab.id, { type: "LONGSHOT_CANCEL_REGION" }).catch(() => {});
  }
}

async function captureVisibleOnly(tab, settings, popup, guard) {
  report("Capturing", { index: 1, total: 1, phase: "capture" });
  const dataUrl = await captureVisibleTabPaced(tab, guard);
  const bmp = await decode(dataUrl);
  const dim = { title: tab.title || "Page", url: tab.url || "" };
  const bar = chromeHeight(settings);
  const scale = limitScale(bmp.width, bmp.height + bar, settings, (s) => ({
    width: Math.max(1, Math.round(bmp.width * s)),
    height: Math.max(1, Math.round(bmp.height * s)) + Math.round(bar * s),
  }));
  const canvas = createCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
  try {
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  } finally {
    bmp.close();
  }
  return finishCapture(compositeChrome(canvas, dim, settings, scale), dim, settings, { tab, popup, guard, alreadyScaled: true });
}

async function captureActive(mode, { popup = false } = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab");
  if (isBrowserUiPage(tab.url)) {
    throw new Error("This page cannot be captured");
  }
  const guard = createCaptureGuard(tab);
  try {
    await guard.check();
    return await captureTab(mode, tab, popup, guard);
  } finally {
    guard.close();
  }
}

async function captureTab(mode, tab, popup, guard) {
  const settings = await getSettings();
  const ownPage = isOwnExtensionPage(tab.url);
  if (!ownPage && !canInjectIntoTab(tab.url)) {
    if (mode === "region") {
      throw new Error("Area select is not available on this page. Use visible or full page.");
    }
    return captureVisibleOnly(tab, settings, popup, guard);
  }
  if (mode === "region") {
    if (ownPage) throw new Error("Area select is not available on this page.");
    return captureRegion(tab, settings, guard);
  }
  if (mode === "visible") {
    return captureVisibleOnly(tab, settings, popup, guard);
  }
  if (ownPage) {
    try {
      const pong = await guard.wait(sendToTab(tab.id, { type: "LONGSHOT_PING" }, true));
      if (!pong?.ok) throw new Error("No response");
    } catch {
      throw new Error("This Longshot tab needs to be refreshed before a full capture. Reload it or choose Visible viewport.");
    }
  } else {
    await guard.wait(ensureContent(tab.id));
  }
  const defaults = !settings.captureOverflow ? "preserve" : settings.paneInPlace ? "all" : "auto";
  const paneMode = mode === "pick" ? "selected" : ["preserve", "all", "auto"].includes(mode) ? mode : defaults;
  const send = (type, args) => guard.wait(sendToTab(tab.id, { type, ...args }, ownPage));
  let dim;
  let result;
  try {
    dim = await send("LONGSHOT_MEASURE", {
      mode: paneMode, expandFrames: Boolean(!ownPage && settings.captureIframes),
    });
    if (!dim?.plan) throw new Error("Reload the page to update Longshot’s capture tools.");
    const { plan } = dim;
    if (mode === "pick") {
      if (!plan.panes.some((pane) => !pane.obscured)) throw new Error("There are no scrolling panes in view.");
      report("Select a pane", { index: 0, total: 1, phase: "select" });
      const selected = await send("LONGSHOT_SELECT_PANE", { panes: plan.panes });
      if (!Number.isInteger(selected)) throw new Error("Selection cancelled");
      plan.selected = selected;
    }
    result = await captureLayout({
      dim, plan, mode: paneMode, keepFrame: true,
      activate: (index, modal) => send("LONGSHOT_PANE", { index, modal }),
      inventory: () => send("LONGSHOT_PANES"),
      scroll: (x, y) => send("LONGSHOT_SCROLL", { x, y }),
      measure: () => send("LONGSHOT_METRICS"),
      hideChrome: (opts) => send("LONGSHOT_HIDE_CHROME", opts),
      restore: (pos) => sendToTab(tab.id, { type: "LONGSHOT_RESTORE", ...pos }, ownPage),
      captureTile: async (crop) => {
        const dataUrl = await captureVisibleTabPaced(tab, guard);
        if (!crop) return dataUrl;
        const canvas = await cropVisible(dataUrl, crop, dim.devicePixelRatio || 1, { decode, createCanvas });
        return blobToDataUrl(await canvas.convertToBlob({ type: "image/png" }));
      },
      delay: (ms) => guard.wait(delay(ms)),
      onProgress: ({ index, total, text, phase }) => report(text, { index, total, phase }),
    });
  } finally {
    await sendToTab(tab.id, { type: "LONGSHOT_RESET", ...dim?.original }, ownPage).catch(() => {});
  }
  report("Stitching", { index: result.tiles, total: result.tiles, phase: "stitch" });
  const dpr = dim.devicePixelRatio || 1;
  const { scale, layout } = fitLayout(result, dpr, settings, chromeHeight(settings));
  const images = [];
  for (const { shots, fullW, fullH } of result.layers) {
    images.push(await stitch(shots, { fullW, fullH, dpr, scale }, { decode, createCanvas }));
  }
  const canvas = compositeChrome(paintLayout(images, layout, createCanvas), dim, settings, scale);
  const { panes, warnings, complete } = result;
  return finishCapture(canvas, { ...dim, panes, warnings, complete }, settings,
    { tab, popup: popup && mode !== "pick", guard, alreadyScaled: true });
}

function chromeHeight(settings) {
  if (settings.includeBrowserBar) return 86;
  if (settings.includeUrlBar) return 36;
  return 0;
}

function compositeChrome(source, dim, settings, scale = 1) {
  const extra = Math.round(chromeHeight(settings) * scale);
  if (!extra) return source;
  const canvas = new OffscreenCanvas(source.width, source.height + extra);
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = "#e8e6e1";
  ctx.fillRect(0, 0, canvas.width / scale, extra / scale);
  ctx.fillStyle = "#3a3834";
  ctx.font = "500 16px sans-serif";
  ctx.fillText((dim.url || "").slice(0, 80), 20, settings.includeBrowserBar ? 68 : 24);
  if (settings.includeBrowserBar) {
    ctx.fillStyle = "#d4d1cb";
    ctx.fillRect(0, 0, canvas.width / scale, 40);
    ["#e15a4a", "#e0b84e", "#5e9a7a"].forEach((c, i) => {
      ctx.beginPath();
      ctx.fillStyle = c;
      ctx.arc(22 + i * 18, 20, 6, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.fillStyle = "#3a3834";
    ctx.fillText((dim.title || "Page").slice(0, 40), 92, 26);
  }
  ctx.restore();
  ctx.drawImage(source, 0, extra);
  return canvas;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
