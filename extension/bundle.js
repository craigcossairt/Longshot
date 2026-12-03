import { downloadFolder, slugify } from "./core/index.js";
import { downloadFile, getSettings } from "./export.js";
import { longshotGetDirHandle } from "./folder.js";

// A bundle is one folder: the selected captures as exported (annotations and
// redactions baked in), numbered in list order, plus index.md listing each
// file with its page and note. Point a coding agent at the folder, or drop
// the files into one message.

function pad(n, width = 2) {
  return String(n).padStart(width, "0");
}

function stamp(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function bundleFolderName(d) {
  return `longshot-bundle-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function formatOfBlob(blob) {
  if (blob.type === "image/jpeg") return "jpeg";
  if (blob.type === "image/webp") return "webp";
  if (blob.type === "image/avif") return "avif";
  return "png";
}

export function bundleFileName(index, record, format) {
  const ext = format === "jpeg" ? "jpg" : format;
  return `${pad(index + 1)}-${slugify(record.title)}.${ext}`;
}

// A note line that begins with "#", or a line of only "=" or "-" under another
// line, would become a heading; indent them so the index keeps one heading per
// capture.
function noteText(note) {
  return String(note).split(/\r?\n/)
    .map((line) => (/^\s*(#|=+\s*$|-+\s*$)/.test(line) ? `    ${line}` : line)).join("\n");
}

const LAST_BUNDLE = "longshot-last-bundle";

// Downloads cannot tell whether a folder exists, and Chrome renames clashing
// files one by one, which would leave an index pointing at another bundle's
// images. Two exports in the same second (say from two Files tabs) take
// name, name-2, name-3: the lock and the stored last name make that hold
// across tabs.
async function uniqueDownloadName(name) {
  const pick = () => {
    let last = null;
    try {
      last = JSON.parse(localStorage.getItem(LAST_BUNDLE) || "null");
    } catch { /* unreadable: start afresh */ }
    const n = last?.name === name ? last.n + 1 : 1;
    try {
      localStorage.setItem(LAST_BUNDLE, JSON.stringify({ name, n }));
    } catch { /* storage blocked: Chrome's per-file renaming is all that is left */ }
    return n === 1 ? name : `${name}-${n}`;
  };
  return globalThis.navigator?.locks ? navigator.locks.request("longshot-bundle-name", pick) : pick();
}

export function bundleIndex(entries, exportedAt) {
  const lines = [
    "# Longshot captures",
    "",
    `Exported ${stamp(exportedAt)}. ${entries.length} capture${entries.length === 1 ? "" : "s"}, ` +
      "each with its annotations; redacted areas are solid boxes.",
  ];
  entries.forEach(({ record, file }, i) => {
    const title = String(record.title || "Capture").replace(/\s+/g, " ").trim() || "Capture";
    lines.push("", `## ${i + 1}. ${title}`, "", `![${title.replace(/[[\]]/g, "")}](${file})`, "");
    lines.push(`- File: ${file}`);
    if (/^https?:/i.test(record.url || "")) lines.push(`- Page: ${record.url}`);
    lines.push(`- Size: ${record.width} × ${record.height}`);
    if (record.createdAt) lines.push(`- Captured: ${stamp(new Date(record.createdAt))}`);
    lines.push("", record.note ? `Note: ${noteText(record.note)}` : "Note: (none)");
  });
  return lines.join("\n") + "\n";
}

async function writeToFolder(handle, name, files) {
  let perm = await handle.queryPermission({ mode: "readwrite" });
  if (perm !== "granted" && handle.requestPermission) perm = await handle.requestPermission({ mode: "readwrite" });
  if (perm !== "granted") throw new Error("Folder permission needed");
  if (!globalThis.navigator?.locks) throw new Error("Safe folder saving is unavailable");
  return navigator.locks.request("longshot-folder-write", async () => {
    let folderName = name;
    for (let suffix = 1; ; suffix++) {
      try {
        await handle.getDirectoryHandle(folderName);
      } catch (error) {
        if (error?.name === "NotFoundError") break;
        if (error?.name !== "TypeMismatchError") throw error;
      }
      folderName = `${name} (${suffix})`;
    }
    const dir = await handle.getDirectoryHandle(folderName, { create: true });
    for (const { name: fileName, blob } of files) {
      const writable = await (await dir.getFileHandle(fileName, { create: true })).createWritable();
      try {
        await writable.write(blob);
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }
    }
    return folderName;
  });
}

// records: full history records (with dataUrl), in the order to number them.
// Uses only the exported image (dataUrl), never the editable original.
export async function exportBundle(records, now = new Date()) {
  if (!records.length) throw new Error("Select at least one capture.");
  const entries = [];
  for (const [i, record] of records.entries()) {
    const blob = await (await fetch(record.dataUrl)).blob();
    entries.push({ record, blob, file: bundleFileName(i, record, formatOfBlob(blob)) });
  }
  const index = new Blob([bundleIndex(entries, now)], { type: "text/markdown" });
  const files = [...entries.map(({ file, blob }) => ({ name: file, blob })), { name: "index.md", blob: index }];
  const name = bundleFolderName(now);
  const handle = await longshotGetDirHandle();
  if (handle) {
    try {
      return { folder: await writeToFolder(handle, name, files), files: files.map((f) => f.name) };
    } catch {
      /* permission expired — fall back to Downloads */
    }
  }
  const settings = await getSettings();
  const base = downloadFolder(settings);
  const unique = await uniqueDownloadName(name);
  const prefix = base ? `${base}/${unique}` : unique;
  // One prompt per file would be unusable for a bundle, so it always goes
  // straight to the Downloads subfolder.
  for (const { name: fileName, blob } of files) await downloadFile(blob, `${prefix}/${fileName}`, false);
  return { folder: prefix, files: files.map((f) => f.name) };
}
