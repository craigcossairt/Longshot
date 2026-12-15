import { exportCapture } from "./export.js";
import { installHostCapture } from "./host-capture.js";
import { longshotFormatBytes } from "./history.js";
import { recordingSession } from "./recording-session.js";
import { listRecordings, readRecording, recordingBlob, deleteRecording } from "./recording-store.js";

installHostCapture();

const byId = (id) => document.getElementById(id);
const playback = byId("playback");
const hint = byId("hint");
const introHint = hint.textContent;
const start = byId("start");
const state = () => document.body.dataset.state;
const active = () => ["recording", "paused"].includes(state());
const busy = () => !["ready", "review"].includes(state());
const sessionLock = "longshot-screen-recorder";
let session, timer, selected, file, unsaved = false;
let refreshGeneration = 0;

function time(ms) {
  const seconds = Math.floor(ms / 1000);
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map((n) => String(n).padStart(2, "0")).join(":");
}

function audioLabel(clip) {
  if (clip.sharedAudio && clip.microphone) return "Shared audio and microphone";
  if (clip.microphone) return "Microphone";
  return clip.sharedAudio ? "Shared audio" : "No audio";
}

function notify(message = "", warn = false) {
  byId("status").textContent = message;
  byId("status").classList.toggle("warn", warn);
}

function render(next, clip) {
  document.body.dataset.state = next;
  const review = next === "review";
  const ready = next === "ready";
  byId("intro").hidden = review || active();
  byId("timer").hidden = !active();
  byId("transport").hidden = !active();
  byId("setup").hidden = !ready;
  byId("new").hidden = !review;
  byId("review").hidden = !review;
  playback.hidden = !review;
  document.title = active() ? (next === "paused" ? "Paused" : "Recording") + " · Longshot" : "Longshot screen recorder";
  for (const row of byId("clips").querySelectorAll("button")) {
    row.disabled = busy();
    if (row.dataset.id === selected?.id) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
  }
  clearInterval(timer);
  if (active()) {
    const paused = next === "paused";
    const tick = () => { byId("elapsed").textContent = time(session.duration()); };
    tick();
    if (!paused) timer = setInterval(tick, 250);
    byId("sessionState").textContent = paused ? "Paused" : "Recording";
    byId("source").textContent = clip.title + " · " + audioLabel(clip);
    byId("pause").textContent = paused ? "Resume" : "Pause";
    hint.textContent = paused
      ? "Recording is paused. Chrome is still sharing. Stop recording to release the source."
      : "Keep this tab open. You can also stop recording from Longshot’s toolbar menu or Chrome’s sharing controls.";
    if (clip.audioEnded) notify("An audio source disconnected. Video is still being captured.", true);
    else if (byId("sharedAudio").checked && !clip.sharedAudio) notify("Chrome didn’t share audio from this source.", true);
  } else if (!review) {
    const [title, text] = {
      ready: ["Record a tab, window, or screen", "Recording starts when you choose what to share in Chrome."],
      choosing: ["Choose what to share", "Select a source in Chrome’s sharing window."],
      microphone: ["Allow microphone access", "Recording will start once you allow microphone access."],
      saving: ["Saving recording…", "Keep this tab open until the video is ready."],
      loading: ["Opening recording…", ""],
    }[next];
    byId("prompt").textContent = title;
    byId("introText").textContent = text;
    hint.textContent = ready ? introHint : "";
  }
  hint.hidden = !hint.textContent || review;
}

async function refresh() {
  const generation = ++refreshGeneration;
  try {
    const saved = await listRecordings();
    // A duplicated tab must not open and delete a still-growing recording.
    const running = saved.some((clip) => clip.partial)
      ? await chrome.runtime.sendMessage({ type: "LONGSHOT_RECORDING_STATUS" }).catch(() => null)
      : null;
    const clips = saved.filter((clip) => clip.id !== running?.id);
    if (generation !== refreshGeneration) return;
    const rows = clips.map((clip) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.dataset.id = clip.id;
      button.disabled = busy();
      if (selected?.id === clip.id) button.setAttribute("aria-current", "true");
      const name = document.createElement("span");
      name.textContent = clip.title + (clip.partial ? " · Partial" : "");
      const date = document.createElement("small");
      date.textContent = new Date(clip.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
      name.append(date);
      const length = document.createElement("time");
      length.textContent = time(clip.duration);
      button.append(name, length);
      button.addEventListener("click", () => void openClip(clip));
      item.append(button);
      return item;
    });
    byId("clips").replaceChildren(...rows);
    byId("noClips").hidden = rows.length > 0;
  } catch { notify("Saved recordings are unavailable. You can still record and download from this tab.", true); }
}

function clearPreview() {
  selected = null;
  unsaved = false;
  file = null;
  playback.pause();
  if (playback.src) URL.revokeObjectURL(playback.src);
  playback.removeAttribute("src");
  playback.load();
  notify();
}

function canLeave() {
  return !unsaved || confirm("This recording couldn’t be saved in Longshot. Leave without downloading it?");
}

async function review(clip, parts, storageFailed = false) {
  if (!parts.length) throw new Error("Recording missing");
  file = await recordingBlob(parts, clip.duration);
  selected = clip;
  unsaved = storageFailed;
  const title = document.createElement("strong");
  title.textContent = clip.title;
  byId("details").replaceChildren(title, [time(clip.duration), longshotFormatBytes(file.size), audioLabel(clip)].join(" · "));
  playback.src = URL.createObjectURL(file);
  render("review");
  if (unsaved) notify("Couldn’t save the full recording on this device. Download it before leaving this tab.", true);
  else if (clip.partial) notify("Recording was interrupted. Only the saved portion is available.", true);
  else if (clip.audioEnded) notify("An audio source disconnected during this recording.", true);
  else notify("Saved on this device.");
  await refresh();
}

async function openClip(clip) {
  if (busy() || selected?.id === clip.id || !canLeave()) return;
  clearPreview();
  render("loading");
  try {
    await review(clip, await readRecording(clip.id));
  } catch {
    render("ready");
    notify("Couldn’t open this recording. It may have been deleted in another tab.", true);
    await refresh();
  }
}

async function record() {
  if (state() !== "ready") return;
  notify();
  render("choosing");
  try {
    await navigator.locks.request(sessionLock, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("A recording is already open. Return to the other Longshot tab.");
      session = recordingSession({
        sharedAudio: byId("sharedAudio").checked,
        microphone: byId("microphone").checked,
        onState: render,
      });
      const result = await session.start();
      await review(result.clip, result.parts, result.storageFailed);
    });
  } catch (error) {
    render("ready");
    notify(error instanceof DOMException ? "Couldn’t start the recorder. Check your browser permissions and try again." : error.message, true);
  } finally {
    session = null;
    byId("microphone").checked = byId("sharedAudio").checked = false;
  }
}

start.addEventListener("click", record);
byId("pause").addEventListener("click", () => session?.togglePause());
byId("stop").addEventListener("click", () => session?.stop());
byId("new").addEventListener("click", () => {
  if (!canLeave()) return;
  clearPreview();
  render("ready");
  start.focus();
});
byId("current").addEventListener("click", (event) => event.preventDefault());
byId("download").addEventListener("click", async () => {
  if (!file) return;
  byId("download").disabled = true;
  const target = selected;
  try {
    await exportCapture(file, target);
    if (selected === target) notify("Download requested. Check the file before deleting the recording.");
  } catch {
    if (selected === target) notify("Download canceled or unavailable. You can try again.", true);
  } finally { byId("download").disabled = false; }
});
byId("delete").addEventListener("click", async () => {
  if (!selected || !confirm("Delete this recording from Longshot? Downloaded copies will stay on your device.")) return;
  const target = selected;
  try {
    if (target.partial) {
      const removed = await navigator.locks.request(sessionLock, { ifAvailable: true }, async (lock) => {
        if (!lock) return false;
        await deleteRecording(target.id);
        return true;
      });
      if (!removed) return notify("Stop the current recording before deleting a partial video.", true);
    } else await deleteRecording(target.id);
    if (selected === target) {
      clearPreview();
      render("ready");
      notify("Recording deleted.");
      start.focus();
    }
    await refresh();
  } catch { notify("Couldn’t delete this recording. Try again.", true); }
});
playback.addEventListener("error", () => {
  if (file) notify("Chrome couldn’t play this video. You can still download the file.", true);
});

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (!session) return;
  if (message.type === "LONGSHOT_RECORDING_STATUS") {
    respond({ active: active(), paused: state() === "paused", id: session.id });
  }
  if (!active()) return;
  if (message.type === "LONGSHOT_RECORDING_STOP") {
    session.stop();
    respond({ stopped: true });
  }
});

window.addEventListener("beforeunload", (event) => {
  if (session || unsaved) {
    event.preventDefault();
    event.returnValue = true;
  }
});
window.addEventListener("pagehide", () => {
  session?.abandon();
  clearInterval(timer);
  clearPreview();
});
window.addEventListener("focus", () => { if (!busy()) void refresh(); });
if (navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder && navigator.locks) {
  start.disabled = false;
} else {
  notify("This browser can’t record the screen. Open Longshot in a current desktop version of Chrome.", true);
}
void refresh();
