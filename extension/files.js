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

const rows = document.getElementById("rows");
const empty = document.getElementById("empty");
const noMatch = document.getElementById("noMatch");
const count = document.getElementById("count");
const search = document.getElementById("search");
const selectAll = document.getElementById("selectAll");
const bundleBtn = document.getElementById("bundleBtn");
const downloadBtn = document.getElementById("downloadBtn");
const deleteBtn = document.getElementById("deleteBtn");

let items = [];
let notice = "";
const selected = new Set();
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

function noteInput(item) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "note";
  input.maxLength = LONGSHOT_NOTE_MAX;
  input.placeholder = "Add a note";
  input.value = item.note || "";
  input.setAttribute("aria-label", `Note for ${item.title || "capture"}`);
  let pending = Promise.resolve();
  const save = () => {
    const value = input.value.trim();
    if (value === (item.note || "")) return pending;
    pending = pending.then(() => longshotHistorySetNote(item.id, value)).then((text) => {
      if (text) item.note = text;
      else delete item.note;
      input.classList.remove("note-error");
    }).catch((error) => {
      input.classList.add("note-error");
      count.textContent = `Could not save note: ${error?.message || error}`;
    });
    return pending;
  };
  input.addEventListener("change", save);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    if (e.key === "Escape") {
      input.value = item.note || "";
      input.blur();
    }
  });
  input.saveNote = save;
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
  bundleBtn.disabled = n === 0;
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

// Notes being typed are saved before anything reads them.
async function flushNotes() {
  await Promise.all([...rows.querySelectorAll(".note")].map((input) => input.saveNote?.()));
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

bundleBtn.addEventListener("click", async () => {
  bundleBtn.disabled = true;
  try {
    await flushNotes();
    const records = [];
    for (const chosenItem of chosenInOrder()) {
      const item = await longshotHistoryGet(chosenItem.id);
      if (!item) throw new Error(`${chosenItem.title || "A capture"} was deleted in another tab.`);
      records.push(item);
    }
    const result = await exportBundle(records);
    setNotice(`Exported ${records.length} to ${result.folder}`);
  } catch (error) {
    setNotice(`Could not export bundle: ${error?.message || error}`);
  } finally {
    bundleBtn.disabled = selected.size === 0;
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
  render();
}
window.addEventListener("focus", () => {
  void refresh().catch((error) => { count.textContent = `Could not load captures: ${error.message}`; });
});
void refresh().catch((error) => { count.textContent = `Could not load captures: ${error.message}`; });
