const LONGSHOT_HISTORY_DB = "longshot-history";
const STORE = "captures";
const DELETED = "deleted";
const LONGSHOT_HISTORY_MAX = 50;

export function longshotByteSize(dataUrl) {
  if (!dataUrl) return 0;
  const b64 = String(dataUrl).split(",").at(-1);
  return Math.max(0, Math.floor(b64.length * 0.75) - (b64.match(/=+$/)?.[0].length || 0));
}

export function longshotFormatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function openDb() {
  return new Promise((resolve, reject) => {
    let blocked = false;
    const req = indexedDB.open(LONGSHOT_HISTORY_DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      const captures = db.createObjectStore(STORE, { keyPath: "id" });
      captures.createIndex("updatedAt", "updatedAt");
      db.createObjectStore(DELETED);
      if (db.objectStoreNames.contains("items")) {
        const legacy = req.transaction.objectStore("items").get("list");
        legacy.onsuccess = () => {
          const items = Array.isArray(legacy.result) ? legacy.result : [];
          // Migration and removal commit together; a failed upgrade preserves v1.
          for (const [i, item] of items.entries()) {
            captures.put({ ...item, id: item.id || crypto.randomUUID(), revision: 1,
              updatedAt: item.updatedAt || item.createdAt || Date.now() - i });
          }
          db.deleteObjectStore("items");
        };
      }
    };
    req.onsuccess = () => {
      if (blocked) { req.result.close(); return; }
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => {
      blocked = true;
      reject(new Error("Close other Longshot tabs to update saved captures."));
    };
  });
}

async function transaction(mode, run) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([STORE, DELETED], mode);
      let result;
      let failure;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || tx.error || new Error("Could not save captures."));
      tx.onerror = () => { /* onabort owns rejection */ };
      run(tx.objectStore(STORE), tx.objectStore(DELETED), (value) => { result = value; }, (error) => {
        failure = error;
        tx.abort();
      });
    });
  } finally {
    db.close();
  }
}

export async function longshotHistoryGetAll() {
  return transaction("readonly", (captures, _deleted, done) => {
    captures.getAll().onsuccess = (e) => done(e.target.result.sort((a, b) => b.updatedAt - a.updatedAt));
  });
}

export async function longshotHistoryGet(id) {
  return transaction("readonly", (captures, _deleted, done) => {
    captures.get(id).onsuccess = (e) => done(e.target.result || null);
  });
}

function hasCapture(id) {
  return transaction("readonly", (captures, _deleted, done) => {
    captures.getKey(id).onsuccess = (e) => done(e.target.result !== undefined);
  });
}

// Files can delete a capture while the worker is setting its shortcut. Serialize
// the shortcut updates across extension contexts and check that the row survived.
const CURRENT_LOCK = "longshot-current";

export function longshotSetCurrent(id) {
  return navigator.locks.request(CURRENT_LOCK, async () => {
    if (await hasCapture(id)) await chrome.storage.local.set({ longshotCurrent: { id } });
  });
}

export function longshotMigrateCurrent(removed = []) {
  return navigator.locks.request(CURRENT_LOCK, async () => {
    const { longshotCurrent: current } = await chrome.storage.local.get("longshotCurrent");
    if (current == null) return;
    const { id } = current;
    if (typeof id !== "string" || !id || removed.includes(id)) {
      return chrome.storage.local.remove("longshotCurrent");
    }
    // Startup also repairs a dangling id if the browser stopped between the
    // IndexedDB commit and shortcut cleanup. Skip this read for unrelated deletes.
    const legacy = Object.keys(current).length > 1;
    if (removed.length && !legacy) return;
    // Older installs kept a second full image here, even after deletion. Drop
    // those bytes before checking IndexedDB, which may be blocked by an old tab.
    if (legacy) await chrome.storage.local.set({ longshotCurrent: { id } });
    if (!(await hasCapture(id))) await chrome.storage.local.remove("longshotCurrent");
  });
}

export async function longshotHistoryList() {
  return transaction("readonly", (captures, _deleted, done) => {
    const items = [];
    captures.index("updatedAt").openCursor(null, "prev").onsuccess = (event) => {
      const cursor = event.target.result;
      if (!cursor) { done(items); return; }
      const { dataUrl, document: _document, ...summary } = cursor.value;
      items.push({ ...summary, thumbUrl: summary.thumbUrl || dataUrl,
        byteSize: summary.byteSize || longshotByteSize(dataUrl) });
      cursor.continue();
    };
  });
}

async function makeThumb(dataUrl) {
  let bmp;
  try {
    bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const w = 144;
    const h = Math.max(1, Math.round(bmp.height / Math.max(1, bmp.width) * w));
    const canvas = new OffscreenCanvas(w, Math.min(h, 260));
    canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.72 });
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return dataUrl;
  } finally {
    bmp?.close();
  }
}

async function writeRecord(record, updateOnly) {
  const item = { ...record, id: record.id || crypto.randomUUID(),
    thumbUrl: await makeThumb(record.dataUrl), byteSize: longshotByteSize(record.dataUrl) };
  const evicted = [];
  await transaction("readwrite", (captures, deleted, _done, fail) => {
    deleted.get(item.id).onsuccess = (tombstone) => {
      if (tombstone.target.result) return fail(new Error("This capture was deleted. Your open copy has not been saved."));
      captures.get(item.id).onsuccess = (event) => {
        const previous = event.target.result;
        if (updateOnly && !previous) return fail(new Error("This capture is no longer in Files."));
        if (previous && record.revision !== previous.revision) {
          return fail(new Error("This capture changed in another tab. Reopen it before editing."));
        }
        // Notes change only through longshotHistorySetNote, so an open editor
        // saving its (older) record never undoes a note typed in Files.
        if (previous) {
          if (previous.note) item.note = previous.note;
          else delete item.note;
        }
        item.revision = (previous?.revision || 0) + 1;
        item.updatedAt = Date.now();
        captures.put(item);
        let count = 0;
        captures.index("updatedAt").openCursor(null, "prev").onsuccess = (e) => {
          const cursor = e.target.result;
          if (!cursor) return;
          if (++count > LONGSHOT_HISTORY_MAX) {
            evicted.push(cursor.primaryKey);
            deleted.put(true, cursor.primaryKey);
            cursor.delete();
          }
          cursor.continue();
        };
      };
    };
  });
  if (evicted.length) await longshotMigrateCurrent(evicted);
  return item;
}

export function longshotPushHistory(record) { return writeRecord(record, false); }
export function longshotHistoryUpdate(record) { return writeRecord(record, true); }

export const LONGSHOT_NOTE_MAX = 2000;

// Updates only the note. Revision and order are unchanged, so an editor open
// on the same capture keeps saving.
export async function longshotHistorySetNote(id, note) {
  const text = String(note ?? "").trim().slice(0, LONGSHOT_NOTE_MAX);
  return transaction("readwrite", (captures, _deleted, done, fail) => {
    captures.get(id).onsuccess = (event) => {
      const previous = event.target.result;
      if (!previous) return fail(new Error("This capture is no longer in Files."));
      const next = { ...previous };
      if (text) next.note = text;
      else delete next.note;
      captures.put(next);
      done(text);
    };
  });
}

export async function longshotHistoryDelete(ids) {
  await transaction("readwrite", (captures, deleted) => {
    for (const id of ids) {
      captures.delete(id);
      deleted.put(true, id);
    }
  });
  await longshotMigrateCurrent(ids);
}
