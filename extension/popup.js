import { longshotHistoryGet } from "./history.js";
import { DEFAULTS } from "./core/defaults.js";
import { openRecorder } from "./recorder-link.js";

const status = document.getElementById("status");
const fullBtn = document.getElementById("full");
const paneMode = document.getElementById("paneMode");
const visibleBtn = document.getElementById("visible");
const regionBtn = document.getElementById("region");
const progressWrap = document.getElementById("progressWrap");
const progressFill = document.getElementById("progressFill");
const progressBar = document.getElementById("progressBar");
const recordBtn = document.getElementById("record");
const stopBtn = document.getElementById("stopRecording");
const captureControls = [fullBtn, visibleBtn, regionBtn, paneMode, recordBtn];

recordBtn.addEventListener("click", async () => {
  try {
    await openRecorder();
    window.close();
  } catch {
    progressWrap.hidden = false;
    status.textContent = "Could not open the recorder. Try again from Settings.";
  }
});

chrome.runtime.sendMessage({ type: "LONGSHOT_RECORDING_STATUS" }).then((state) => {
  if (!state?.active) return;
  recordBtn.textContent = state.paused ? "Return to paused recording" : "Return to recording";
  stopBtn.hidden = false;
}).catch(() => { /* No recorder is open. */ });

stopBtn.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "LONGSHOT_RECORDING_STOP" }).catch(() => {});
  recordBtn.click();
});

async function showSavedMode() {
  const { captureOverflow, paneInPlace } = await chrome.storage.sync.get({
    captureOverflow: DEFAULTS.captureOverflow,
    paneInPlace: DEFAULTS.paneInPlace,
  });
  const label = !captureOverflow ? "Preserve layout" : paneInPlace ? "Lengthen panes in place" : "Auto";
  paneMode.querySelector('option[value="full"]').textContent = `Saved · ${label}`;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && (changes.captureOverflow || changes.paneInPlace)) void showSavedMode();
});
void showSavedMode();

function setBusy(busy) {
  captureControls.forEach((control) => {
    control.disabled = busy;
  });
}

function friendlyStatus(message) {
  if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(message || "")) {
    return "Chrome limited screenshot speed. Wait a second and try again.";
  }
  if (/must request permission to access this host/i.test(message || "")) {
    return "This page cannot be scripted. Reload Longshot and try Visible viewport.";
  }
  return message;
}

function setProgress(index, total, text) {
  progressWrap.hidden = false;
  const pct = total > 0 ? Math.max(4, Math.round((index / total) * 100)) : 8;
  const clamped = Math.min(100, pct);
  progressFill.style.width = `${clamped}%`;
  progressBar.setAttribute("aria-valuenow", String(clamped));
  status.textContent = text || `${clamped}%`;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type !== "LONGSHOT_STATUS") return;
  if (typeof msg.index === "number" && typeof msg.total === "number") {
    setProgress(msg.index, msg.total, msg.text || "");
    return;
  }
  if (msg.text) {
    progressWrap.hidden = false;
    status.textContent = msg.text;
  }
});

// The capture tab could not take the clipboard write; the popup still has focus.
async function copyFromHistory(id) {
  const item = await longshotHistoryGet(id);
  if (!item) throw new Error("Capture not found");
  let blob = await (await fetch(item.dataUrl)).blob();
  if (blob.type !== "image/png") {
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    try {
      canvas.getContext("2d").drawImage(bmp, 0, 0);
    } finally {
      bmp.close();
    }
    blob = await canvas.convertToBlob({ type: "image/png" });
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

function run(mode) {
  const prompt = mode === "pick" ? "Choose a pane on the page" : mode === "region" ? "Select an area on the page" : "";
  setProgress(0, 1, prompt || "Capturing");
  setBusy(true);
  chrome.runtime.sendMessage({ type: "LONGSHOT_CAPTURE", mode }, (res) => {
    setBusy(false);
    if (chrome.runtime.lastError) {
      progressFill.style.width = "0%";
      status.textContent = friendlyStatus(chrome.runtime.lastError.message);
      return;
    }
    if (!res?.ok) {
      progressFill.style.width = "0%";
      status.textContent = friendlyStatus(res?.error || "Capture failed");
      return;
    }
    if (res.copyId) {
      copyFromHistory(res.copyId)
        .then(() => {
          setProgress(1, 1, "Copied");
          setTimeout(() => window.close(), 600);
        })
        .catch(() => {
          chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html?id=${encodeURIComponent(res.copyId)}`) });
          window.close();
        });
      return;
    }
    setProgress(1, 1, "Opening editor");
    window.close();
  });
  if (prompt) window.close();
}

fullBtn.addEventListener("click", () => run(paneMode.value));
visibleBtn.addEventListener("click", () => run("visible"));
regionBtn.addEventListener("click", () => run("region"));
document.getElementById("options").addEventListener("click", () => chrome.runtime.openOptionsPage());
