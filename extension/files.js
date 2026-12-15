import {
  LONGSHOT_NOTE_MAX,
  longshotByteSize,
  longshotFormatBytes,
  longshotHistoryDelete,
  longshotHistoryList,
  longshotHistoryGet,
  longshotHistorySetNote,
} from "./history.js";
import { exportCapture } from "./export.js";
import { exportBundle } from "./bundle.js";
import { sheetBlob } from "./sheet.js";
import { captureMessages } from "./capture-messages.js";
import { installHostCapture } from "./host-capture.js";

installHostCapture();

const rows = document.getElementById("rows");
const empty = document.getElementById("empty");
const noMatch = document.getElementById("noMatch");
const count = document.getElementById("count");
const search = document.getElementById("search");
const selectAll = document.getElementById("selectAll");
const bundleBtn = document.getElementById("bundleBtn");
const copyBtn = document.getElementById("copyBtn");
const downloadBtn = document.getElementById("downloadBtn");
const deleteBtn = document.getElementById("deleteBtn");

let items = [];
let notice = "";
const selected = new Set();
const busy = new Set();
count.setAttribute("role", "status");

function isHttp(url) {
  return /^https?:/i.test(url || "");
}

function matches(item, query) {
  if (!query) return true;
  return [item.title, item.url, item.note].some((field) => String(field || "").toLowerCase().includes(query));
}

function visibleItems() {
  const query = search.value.trim().toLowerCase();
  return items.filter((item) => matches(item, query));
}

// Notes by capture id, kept apart from the rows so a re-render (search, Select
// all, refresh) never loses what is typed or being saved:
//   draft:  the text in the box, until it is saved (null when nothing is unsaved)
//   queued: the last value sent to storage while a write is still running, so a
//           save is skipped only when that exact value is on its way; once the
//           queue is empty, edits compare with the stored note (which another
//           tab may have changed since)
//   error:  the last save's failure, cleared by the next successful save
const notes = new Map();

function noteState(id) {
  if (!notes.has(id)) notes.set(id, { draft: null, queued: null, writes: 0, pending: Promise.resolve(), error: null });
  return notes.get(id);
}

function storedNote(id) {
  return items.find((item) => item.id === id)?.note || "";
}

function showNoteState(id) {
  const state = noteState(id);
  const input = [...rows.querySelectorAll(".note")].find((el) => el.dataset.id === id);
  input?.classList.toggle("note-error", Boolean(state.error));
}

function saveNote(id) {
  const state = noteState(id);
  if (state.draft == null) return state.pending;
  const value = state.draft.trim();
  if (!state.error && value === (state.queued ?? storedNote(id))) return state.pending;
  state.queued = value;
  state.writes += 1;
  state.pending = state.pending.then(async () => {
    try {
      const text = await longshotHistorySetNote(id, value);
      const item = items.find((entry) => entry.id === id);
      if (item) {
        if (text) item.note = text;
        else delete item.note;
      }
      state.error = null;
      if (state.draft?.trim() === value) state.draft = null;
    } catch (error) {
      // Forget the queued value so the next save (or Export bundle) tries again.
      state.error = error;
      state.queued = null;
      count.textContent = `Could not save note: ${error?.message || error}`;
    }
    if (--state.writes === 0) state.queued = null;
    showNoteState(id);
  });
  return state.pending;
}

function noteInput(item) {
  const state = noteState(item.id);
  const input = document.createElement("input");
  input.type = "text";
  input.className = "note";
  input.dataset.id = item.id;
  input.maxLength = LONGSHOT_NOTE_MAX;
  input.placeholder = "Add a note";
  input.value = state.draft ?? item.note ?? "";
  input.classList.toggle("note-error", Boolean(state.error));
  input.setAttribute("aria-label", `Note for ${item.title || "capture"}`);
  input.addEventListener("input", () => {
    state.draft = input.value;
  });
  input.addEventListener("change", () => {
    state.draft = input.value;
    void saveNote(item.id);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    if (e.key === "Escape") {
      state.draft = null;
      input.value = state.queued ?? storedNote(item.id);
      input.blur();
    }
  });
  return input;
}

function render() {
  rows.replaceChildren();
  const visible = visibleItems();
  empty.hidden = items.length > 0;
  noMatch.hidden = items.length === 0 || visible.length > 0;
  document.querySelector(".table-wrap").hidden = visible.length === 0;
  visible.forEach((item) => {
    const tr = document.createElement("tr");
    tr.dataset.id = item.id;
    const checkTd = document.createElement("td");
    checkTd.className = "check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = selected.has(item.id);
    box.setAttribute("aria-label", `Select ${item.title || "capture"}`);
    box.addEventListener("change", () => {
      notice = "";
      if (box.checked) selected.add(item.id);
      else selected.delete(item.id);
      syncActions();
    });
    checkTd.append(box);

    const capTd = document.createElement("td");
    const thumb = document.createElement("button");
    thumb.type = "button";
    thumb.className = "thumb";
    const img = document.createElement("img");
    img.src = item.thumbUrl || item.dataUrl;
    img.alt = "";
    const meta = document.createElement("span");
    const dims = document.createElement("span");
    dims.className = "dims";
    dims.textContent = `${item.width} × ${item.height}`;
    meta.append(dims);
    if (item.complete === false) {
      const partial = document.createElement("span");
      partial.className = "partial";
      partial.textContent = "Partial capture";
      partial.title = captureMessages(item).join("\n");
      meta.append(partial);
    }
    if (item.edited) {
      const edited = document.createElement("span");
      edited.className = "edited";
      edited.textContent = "(edited)";
      meta.append(edited);
    }
    thumb.append(img, meta);
    thumb.addEventListener("click", () => {
      location.href = `editor.html?id=${encodeURIComponent(item.id)}`;
    });
    capTd.append(thumb);

    const pageTd = document.createElement("td");
    if (isHttp(item.url)) {
      const a = document.createElement("a");
      a.className = "page";
      a.href = item.url;
      a.target = "_blank";
      a.rel = "noreferrer";
      a.textContent = item.url;
      pageTd.append(a);
    } else {
      const span = document.createElement("span");
      span.className = "muted";
      span.textContent = item.title || "Capture";
      pageTd.append(span);
    }

    const noteTd = document.createElement("td");
    noteTd.append(noteInput(item));

    const sizeTd = document.createElement("td");
    sizeTd.className = "tabular";
    sizeTd.textContent = longshotFormatBytes(item.byteSize || longshotByteSize(item.dataUrl || ""));

    const dateTd = document.createElement("td");
    dateTd.className = "tabular";
    dateTd.textContent = new Date(item.createdAt).toLocaleString(undefined, {
      month: "numeric",
      day: "numeric",
      year: "2-digit",
      hour: "numeric",
      minute: "2-digit",
    });

    tr.append(checkTd, capTd, pageTd, noteTd, sizeTd, dateTd);
    rows.append(tr);
  });
  syncActions();
}

function syncActions() {
  const n = selected.size;
  const visible = visibleItems();
  if (notice) count.textContent = notice;
  else if (n) {
    const hidden = n - visible.filter((item) => selected.has(item.id)).length;
    count.textContent = hidden ? `(${n} selected, ${hidden} not shown)` : `(${n} selected)`;
  }
  else if (visible.length !== items.length) count.textContent = `${visible.length} of ${items.length} shown`;
  else count.textContent = `${items.length} saved`;
  // A copy or bundle still running keeps its button off, whatever is selected.
  bundleBtn.disabled = n === 0 || busy.has(bundleBtn);
  copyBtn.disabled = n === 0 || busy.has(copyBtn);
  downloadBtn.disabled = n === 0;
  deleteBtn.disabled = n === 0;
  selectAll.checked = visible.length > 0 && visible.every((item) => selected.has(item.id));
}

function setNotice(text) {
  notice = text;
  syncActions();
}

search.addEventListener("input", () => {
  notice = "";
  render();
});

// Select all applies to the rows the search shows.
selectAll.addEventListener("change", () => {
  for (const item of visibleItems()) {
    if (selectAll.checked) selected.add(item.id);
    else selected.delete(item.id);
  }
  render();
});

// Notes being typed, shown or hidden by the search, are saved before anything
// reads them. Throws when one could not be saved, so nothing is exported with
// an older note.
async function flushNotes(ids) {
  const active = document.activeElement;
  if (active?.classList?.contains("note") && rows.contains(active)) noteState(active.dataset.id).draft = active.value;
  await Promise.all(ids.map((id) => saveNote(id)));
  const failed = ids.filter((id) => noteState(id).error);
  if (failed.length) {
    const titles = failed.map((id) => items.find((item) => item.id === id)?.title || "a capture");
    throw new Error(`the note for ${titles.join(", ")} did not save (${noteState(failed[0]).error?.message || "unknown error"})`);
  }
}

function chosenInOrder() {
  return items.filter((item) => selected.has(item.id));
}

downloadBtn.addEventListener("click", async () => {
  const chosen = chosenInOrder();
  const failed = [];
  for (const chosenItem of chosen) {
    try {
      const item = await longshotHistoryGet(chosenItem.id);
      if (!item) throw new Error("This capture was deleted in another tab.");
      const blob = await (await fetch(item.dataUrl)).blob();
      const format = blob.type === "image/jpeg" ? "jpeg" : blob.type === "image/webp" ? "webp" : blob.type === "image/avif" ? "avif" : "png";
      await exportCapture(blob, { ...item, format }, "image");
    } catch (error) {
      failed.push(`${chosenItem.title || "Capture"}: ${error?.message || error}`);
    }
  }
  if (failed.length) alert(`Could not download:\n${failed.join("\n")}`);
});

// Records for the selected captures, in list order, with notes saved first.
// The selection is read once: changing it while notes save does not change
// what is copied or exported.
async function chosenRecords() {
  const chosen = chosenInOrder();
  await flushNotes(chosen.map((item) => item.id));
  const records = [];
  for (const chosenItem of chosen) {
    const item = await longshotHistoryGet(chosenItem.id);
    if (!item) throw new Error(`${chosenItem.title || "A capture"} was deleted in another tab.`);
    records.push(item);
  }
  return records;
}

copyBtn.addEventListener("click", async () => {
  busy.add(copyBtn);
  syncActions();
  let copied = 0;
  try {
    // Start the clipboard write while the click still counts as the user
    // asking; the image follows when it is ready.
    const blob = chosenRecords().then((records) => {
      copied = records.length;
      return sheetBlob(records);
    });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    setNotice(copied === 1 ? "Copied 1 capture" : `Copied ${copied} captures as one image`);
  } catch (error) {
    setNotice(`Could not copy: ${error?.message || error}`);
  } finally {
    busy.delete(copyBtn);
    syncActions();
  }
});

bundleBtn.addEventListener("click", async () => {
  busy.add(bundleBtn);
  syncActions();
  try {
    const records = await chosenRecords();
    const result = await exportBundle(records);
    setNotice(`Exported ${records.length} to ${result.folder}`);
  } catch (error) {
    setNotice(`Could not export bundle: ${error?.message || error}`);
  } finally {
    busy.delete(bundleBtn);
    syncActions();
  }
});

deleteBtn.addEventListener("click", async () => {
  const ids = [...selected];
  try {
    await longshotHistoryDelete(ids);
    ids.forEach((id) => selected.delete(id));
    notice = "";
    await refresh();
  } catch (error) { count.textContent = `Could not delete: ${error.message}`; }
});

async function refresh() {
  // Keep a note being typed: re-rendering would replace its input.
  if (rows.contains(document.activeElement) && document.activeElement.classList.contains("note")) return;
  items = await longshotHistoryList();
  const ids = new Set(items.map((item) => item.id));
  for (const id of selected) if (!ids.has(id)) selected.delete(id);
  for (const id of notes.keys()) if (!ids.has(id)) notes.delete(id);
  render();
}
window.addEventListener("focus", () => {
  void refresh().catch((error) => { count.textContent = `Could not load captures: ${error.message}`; });
});
void refresh().catch((error) => { count.textContent = `Could not load captures: ${error.message}`; });
