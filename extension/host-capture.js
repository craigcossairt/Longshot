import { HIDE_POLICY, OVERFLOW_POLICY, bindOverflowCapture, installHideSession } from "./core/index.js";

function measure() {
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
}

function waitFrames(count) {
  return new Promise((resolve) => {
    const step = () => {
      if (count <= 0) resolve();
      else {
        count -= 1;
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
}

function scrollInstant(x, y) {
  try {
    window.scrollTo({ left: x, top: y, behavior: "instant" });
  } catch {
    window.scrollTo(x, y);
  }
}

let scrollGeneration = 0;

async function scrollToPos(x, y) {
  const generation = scrollGeneration;
  const root = document.scrollingElement || document.documentElement;
  const maxX = Math.max(0, root.scrollWidth - window.innerWidth);
  const maxY = Math.max(0, root.scrollHeight - window.innerHeight);
  const tx = Math.min(Math.max(0, x), maxX);
  const ty = Math.min(Math.max(0, y), maxY);
  for (let i = 0; i < 6; i++) {
    scrollInstant(tx, ty);
    await waitFrames(2);
    if (generation !== scrollGeneration) break;
    if (Math.abs(window.scrollX - tx) < 1 && Math.abs(window.scrollY - ty) < 1) break;
  }
  return { x: window.scrollX, y: window.scrollY };
}

function dispatch(msg, sendResponse) {
  if (msg.type === "LONGSHOT_PING") {
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === "LONGSHOT_MEASURE") {
    installHideSession(HIDE_POLICY);
    bindOverflowCapture(OVERFLOW_POLICY);
    const dim = measure();
    if (msg.findOverflow && globalThis.__longshotOverflow) {
      const overflow = globalThis.__longshotOverflow.find({ anyWidth: Boolean(msg.paneInPlace) });
      if (overflow) dim.overflow = overflow;
    }
    sendResponse(dim);
    return;
  }
  if (msg.type === "LONGSHOT_HIDE_CHROME") {
    const preserved = globalThis.__longshotHide?.hide(msg);
    sendResponse({ ok: true, ...preserved });
    return;
  }
  if (msg.type === "LONGSHOT_SCROLL") {
    if (globalThis.__longshotOverflow?.active()) {
      globalThis.__longshotOverflow.scroll(msg.x, msg.y).then(sendResponse);
      return true;
    }
    scrollToPos(msg.x, msg.y).then(sendResponse);
    return true;
  }
  if (msg.type === "LONGSHOT_RESET") {
    scrollGeneration += 1;
    if (globalThis.__longshotOverflow?.active()) globalThis.__longshotOverflow.reset();
    else if (Number.isFinite(msg.x) && Number.isFinite(msg.y)) scrollInstant(msg.x, msg.y);
    globalThis.__longshotHide?.reset();
    sendResponse({ ok: true });
  }
  return false;
}

export function installHostCapture() {
  // Resolve this tab's id once so messages meant for another tab can be declined
  // synchronously; holding their channel open would hang the sender's PING.
  let ownTabId;
  const ownTab = chrome.tabs.getCurrent().then((tab) => {
    ownTabId = tab?.id ?? null;
    return ownTabId;
  });
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.longshotTargetTabId == null) return;
    if (ownTabId !== undefined) {
      if (ownTabId !== msg.longshotTargetTabId) return false;
      return dispatch(msg, sendResponse) === true;
    }
    ownTab.then((id) => {
      if (id === msg.longshotTargetTabId) dispatch(msg, sendResponse);
    });
    return true;
  });
}
