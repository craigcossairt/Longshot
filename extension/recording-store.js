// Separate video parts from metadata. Listing clips never reads the videos,
// and keeping a recording never evicts a screenshot or its editable original.
async function withStore(mode, run) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open("longshot-recordings", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("clips", { keyPath: "id" });
      open.result.createObjectStore("parts");
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(["clips", "parts"], mode);
      tx.onabort = () => reject(tx.error || new Error("Could not save the recording."));
      try {
        const request = run(tx.objectStore("clips"), tx.objectStore("parts"));
        tx.oncomplete = () => resolve(request?.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

const clipRange = (id) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export async function listRecordings() {
  const clips = await withStore("readonly", (store) => store.getAll());
  return clips.sort((a, b) => b.createdAt - a.createdAt);
}

// Each checkpoint commits a playable prefix and its metadata together. An
// interrupted tab leaves only the parts Chrome had already delivered.
export function saveRecording(clip, part) {
  return withStore("readwrite", (clips, parts) => {
    if (part) parts.put(part, [clip.id, clip.count - 1]);
    clips.put(clip);
  });
}

export function readRecording(id) {
  return withStore("readonly", (_clips, parts) => parts.getAll(clipRange(id)));
}

export function deleteRecording(id) {
  return withStore("readwrite", (clips, parts) => {
    parts.delete(clipRange(id));
    clips.delete(id);
  });
}

// Chrome streams WebM with an unknown segment size and no Duration. Add it
// to the small Info element so a local player can seek before reaching the
// end. Only touch this known layout (1 ms ticks, no offsets or checksums).
// Slicing Blobs leaves the large media payload out of the JS heap.
export async function recordingBlob(parts, duration) {
  const video = new Blob(parts, { type: "video/webm" });
  if (!(duration > 0) || !video.size) return video;
  const header = new Uint8Array(await video.slice(0, 256).arrayBuffer());
  const bytes = String.fromCharCode(...header);
  const prefix = "\x18\x53\x80\x67\x01\xff\xff\xff\xff\xff\xff\xff\x15\x49\xa9\x66";
  const segment = bytes.indexOf(prefix);
  if (!bytes.startsWith("\x1a\x45\xdf\xa3") || segment < 0) return video;
  const sizeAt = segment + prefix.length;
  const size = header[sizeAt] - 0x80;
  const end = sizeAt + 1 + size;
  if (!(size > 0 && size + 11 < 127) || !bytes.startsWith("\x16\x54\xae\x6b", end)) return video;
  const info = bytes.slice(sizeAt + 1, end);
  if (!info.startsWith("\x2a\xd7\xb1\x83\x0f\x42\x40") || info.includes("\x44\x89") || info.includes("\xbf")) return video;
  const field = new Uint8Array(11);
  field.set([0x44, 0x89, 0x88]); // Duration element, 8-byte big-endian float.
  new DataView(field.buffer).setFloat64(3, duration);
  header[sizeAt] += field.length;
  return new Blob([header.subarray(0, end), field, video.slice(end)], { type: video.type });
}
