import { HIDE_POLICY, OVERFLOW_POLICY, bindOverflowCapture, installHideSession } from "./core/index.js";
import "./content.js";

function dispatch(msg, sendResponse) {
  if (msg.type === "LONGSHOT_MEASURE") {
    installHideSession(HIDE_POLICY);
    bindOverflowCapture(OVERFLOW_POLICY);
  }
  return globalThis.__longshotDispatch(msg, null, sendResponse);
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
