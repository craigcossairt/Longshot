import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { it } from "node:test";
import { currentCapture, launchExtension, openPopup, requestCapture, serveFixtures, setSettings } from "./harness.mjs";

async function interceptDownloads(page) {
  await page.evaluate(() => {
    window.downloads = [];
    chrome.downloads.download = async ({ url, filename }) => {
      const blob = await (await fetch(url)).blob();
      window.downloads.push({ blob, filename });
      return window.downloads.length;
    };
  });
}

// Noise makes the selected quality and file size limit observable.
function drawNoise() {
  const canvas = document.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const pixels = ctx.createImageData(canvas.width, canvas.height);
  let state = 42;
  for (let i = 0; i < pixels.data.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    pixels.data[i] = state & 255;
    pixels.data[i + 1] = (state >>> 8) & 255;
    pixels.data[i + 2] = (state >>> 16) & 255;
    pixels.data[i + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
}

async function redact(page) {
  await page.locator('[data-tool="redact"]').click();
  const { x, y, width, height } = await page.locator("#canvas").boundingBox();
  await page.mouse.move(x + width * 0.1, y + height * 0.1);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.3, y + height * 0.3, { steps: 3 });
  await page.mouse.up();
}

async function waitSaved(page) {
  await page.waitForFunction(() => document.getElementById("saveStatus").textContent === "Saved on this device");
}

it("keeps one image in history, downloads its exact bytes, and deletes the last capture in Files", { timeout: 180000 }, async () => {
  const server = await serveFixtures();
  const ext = await launchExtension();
  try {
    const tab = await ext.context.newPage();
    await tab.setViewportSize({ width: 1276, height: 914 });
    await tab.goto(server.url("capture-near-footer.html"));
    await tab.setContent('<style>body{margin:0}</style><canvas width="1276" height="914"></canvas>');
    await tab.evaluate(drawNoise);
    await setSettings(ext.worker, { format: "jpeg", quality: 0.95, maxFileMB: 0.5 });
    const popup = await openPopup(ext);
    const opened = ext.context.waitForEvent("page", (p) => p.url().includes("editor.html"));
    assert.deepEqual(await requestCapture(popup, "visible"), { ok: true });
    const editor = await opened;
    await waitSaved(editor);
    const original = await currentCapture(ext.worker);
    const budget = 512 * 1024;
    assert.ok(original.byteSize <= budget);
    const pointer = () => ext.worker.evaluate(async () => (await chrome.storage.local.get("longshotCurrent")).longshotCurrent);
    assert.deepEqual(Object.keys(await pointer()), ["id"]);
    assert.equal((await pointer()).id, original.id);
    assert.equal(new URL(editor.url()).searchParams.get("id"), original.id);
    assert.deepEqual(original.exportSettings, { quality: 0.95, maxFileMB: 0.5 });
    // Later settings apply to the next capture. These bytes must keep their original budget.
    await setSettings(ext.worker, { quality: 1, maxFileMB: 0 });
    await interceptDownloads(editor);
    await editor.locator("#download").click();
    await editor.waitForFunction(() => window.downloads.length === 1);
    const exact = await editor.evaluate(async (dataUrl) => {
      const { blobDataUrl } = await import("./editor-document.js");
      return dataUrl === await blobDataUrl(window.downloads[0].blob);
    }, original.dataUrl);
    assert.ok(exact, "an untouched JPEG is never re-encoded");
    // Export immediately after an edit, before its debounced save can finish.
    await redact(editor);
    await editor.locator("#download").click();
    await editor.waitForFunction(() => window.downloads.length === 2);
    await editor.locator("#pdf").click();
    await editor.waitForFunction(() => window.downloads.length === 3);
    const result = await editor.evaluate(async () => {
      const [, image, pdf] = window.downloads;
      const bitmap = await createImageBitmap(image.blob);
      const ctx = new OffscreenCanvas(1, 1).getContext("2d");
      ctx.drawImage(bitmap, Math.floor(bitmap.width / 5), Math.floor(bitmap.height / 5), 1, 1, 0, 0, 1, 1);
      bitmap.close();
      return {
        image: image.blob.size, pdf: pdf.blob.size, pdfType: pdf.blob.type,
        rgb: [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)],
      };
    });
    assert.ok(result.image <= budget && result.pdf <= budget);
    assert.equal(result.pdfType, "application/pdf");
    assert.ok(result.rgb.every((n) => Math.abs(n - 17) < 5), "immediate download includes the redaction");
    await waitSaved(editor);
    const edited = await currentCapture(ext.worker);
    assert.ok(edited.byteSize <= budget);
    assert.equal(edited.document.annotations[0].type, "redact");
    await editor.locator('a[href="files.html"]').click();
    await editor.locator('#rows input[type="checkbox"]').check();
    await editor.locator("#deleteBtn").click();
    await editor.locator("#empty").waitFor({ state: "visible" });
    assert.equal(await pointer(), undefined);
    assert.equal(await editor.evaluate(async (id) => (await import("./history.js")).longshotHistoryGet(id), original.id), null);
  } finally {
    await ext.context.close();
    server.close();
  }
});

it("removes legacy copies, including orphaned images, and clears the pointer on eviction", { timeout: 180000 }, async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(ext.extUrl("options.html"));
    const result = await page.evaluate(async () => {
      const history = await import("./history.js");
      const pointer = async () => (await chrome.storage.local.get("longshotCurrent")).longshotCurrent;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 8;
      const image = { dataUrl: canvas.toDataURL(), width: 8, height: 8, format: "png" };
      const legacy = await history.longshotPushHistory({ ...image, id: "legacy" });
      await chrome.storage.local.set({ longshotCurrent: legacy });
      await history.longshotMigrateCurrent();
      const migrated = await pointer();
      const stored = await history.longshotHistoryGet(legacy.id);
      await chrome.storage.local.set({ longshotCurrent: { ...legacy, id: "deleted" } });
      await history.longshotMigrateCurrent();
      const orphan = await pointer();
      await chrome.storage.local.set({ longshotCurrent: { id: "deleted" } });
      await history.longshotMigrateCurrent();
      const staleId = await pointer();
      await history.longshotSetCurrent(legacy.id);
      await history.longshotHistoryDelete(["other"]);
      const afterOtherDelete = await pointer();
      await Promise.all(Array.from({ length: 50 }, (_, index) =>
        history.longshotPushHistory({ ...image, id: "other-" + index })));
      const evicted = await pointer();
      const latest = await history.longshotPushHistory({ ...image, id: "last" });
      await Promise.all([history.longshotSetCurrent(latest.id), history.longshotHistoryDelete([latest.id])]);
      return { migrated, kept: stored.dataUrl === legacy.dataUrl, orphan, staleId, afterOtherDelete, evicted, deleted: await pointer() };
    });
    assert.deepEqual(result.migrated, { id: "legacy" });
    assert.equal(result.kept, true);
    assert.equal(result.orphan, undefined);
    assert.equal(result.staleId, undefined);
    assert.deepEqual(result.afterOtherDelete, { id: "legacy" });
    assert.equal(result.evicted, undefined);
    assert.equal(result.deleted, undefined);
  } finally { await ext.context.close(); }
});

it("keeps capture warnings and editable dimensions when a flattened image needs resizing", { timeout: 180000 }, async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(ext.extUrl("options.html"));
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 800; canvas.height = 600;
      document.body.append(canvas);
    });
    await page.evaluate(drawNoise);
    const id = await page.evaluate(async () => {
      const item = await (await import("./history.js")).longshotPushHistory({
        title: "Dashboard", format: "png", width: 800, height: 600, dataUrl: document.querySelector("canvas").toDataURL(),
        exportSettings: { quality: 0.75, maxFileMB: 0.5 }, warnings: ["Live still has 60 pixels hidden.", "Online did not finish loading."],
        complete: false,
      });
      return item.id;
    });
    await page.goto(ext.extUrl("editor.html?id=" + id));
    await waitSaved(page);
    await redact(page);
    await waitSaved(page);
    const state = await page.evaluate(async (id) => {
      const item = await (await import("./history.js")).longshotHistoryGet(id);
      const image = await createImageBitmap(await (await fetch(item.dataUrl)).blob());
      return {
        bytes: item.byteSize, record: [item.width, item.height], flattened: [image.width, image.height],
        source: [item.document.width, item.document.height],
      };
    }, id);
    assert.ok(state.bytes <= 512 * 1024);
    assert.deepEqual(state.source, [800, 600]);
    assert.deepEqual(state.record, state.flattened);
    assert.ok(state.record[0] < 800);
    await page.reload();
    await waitSaved(page);
    assert.deepEqual(await page.locator("#canvas").evaluate((c) => [c.width, c.height]), state.source);
    assert.equal(await page.locator("#meta").textContent(), `${state.record.join(" × ")} · PNG · Editing at 800 × 600`);
    const warning = page.getByRole("status", { name: "Capture warnings" });
    assert.match(await warning.textContent(), /Partial capture.*Live.*Online/s);
    await mkdir(resolve("screenshots"), { recursive: true });
    await page.screenshot({ path: resolve("screenshots/editor-capture-warnings.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: resolve("screenshots/editor-capture-warnings-mobile.png") });
  } finally { await ext.context.close(); }
});

it("honors JPEG quality, counts PDF overhead, and refuses an oversize edit without falling back to the original", { timeout: 180000 }, async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    await page.goto(ext.extUrl("options.html"));
    await page.evaluate(() => document.body.append(document.createElement("canvas")));
    await page.evaluate(drawNoise);
    const result = await page.evaluate(async () => {
      const { blobDataUrl, documentBlob, documentFile } = await import("./editor-document.js");
      const canvas = document.querySelector("canvas");
      const doc = {
        baseDataUrl: canvas.toDataURL(), width: canvas.width, height: canvas.height,
        annotations: [{ type: "redact", x: 20, y: 10, bw: 50, bh: 50 }],
      };
      const record = { ...doc, format: "jpeg", exportSettings: { quality: 0.55, maxFileMB: 0 } };
      const expected = await documentBlob(doc, "image/jpeg", 0.55);
      const image = await documentFile(doc, record);
      const sameQuality = await blobDataUrl(image.blob) === await blobDataUrl(expected);
      record.exportSettings.maxFileMB = expected.size / (1024 * 1024);
      const pdf = await documentFile(doc, record, { pdf: true });
      // A one-byte budget forces the failure path, regardless of compression.
      const { id } = await (await import("./history.js")).longshotPushHistory({
        title: "Tiny limit", dataUrl: doc.baseDataUrl, width: doc.width, height: doc.height, format: "png",
        exportSettings: { maxFileMB: 1 / (1024 * 1024) },
      });
      return { id, sameQuality, size: pdf.blob.size, limit: expected.size };
    });
    assert.ok(result.sameQuality);
    assert.ok(result.size <= result.limit);
    await page.goto(ext.extUrl("editor.html?id=" + result.id));
    await waitSaved(page);
    await interceptDownloads(page);
    await redact(page);
    await page.locator("#retrySave").waitFor({ state: "visible" });
    assert.match(await page.locator("#saveStatus").textContent(), /Not saved.*size limit/);
    await page.locator("#download").click();
    await page.waitForFunction(() => /Could not export.*size limit/.test(document.getElementById("saveStatus").textContent));
    assert.equal(await page.evaluate(() => window.downloads.length), 0);
    assert.equal(await page.locator("#retrySave").isVisible(), true);
  } finally { await ext.context.close(); }
});
