import assert from "node:assert/strict";
import { it } from "node:test";
import { launchExtension } from "./harness.mjs";

// Generic captures only: solid blocks of color, no real pages.
async function seedMany(ext, specs) {
  const page = await ext.context.newPage();
  await page.goto(ext.extUrl("options.html"));
  const ids = await page.evaluate(async (specs) => {
    const h = await import("./history.js");
    const ids = [];
    for (const [i, spec] of specs.entries()) {
      const c = document.createElement("canvas"); c.width = 360; c.height = 260;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "white"; ctx.fillRect(0, 0, 360, 260);
      // A red "secret" block the redact tests cover.
      ctx.fillStyle = "rgb(220,30,30)"; ctx.fillRect(40, 40, 120, 60);
      const item = await h.longshotPushHistory({ id: crypto.randomUUID(), title: spec.title, url: spec.url,
        width: 360, height: 260, dataUrl: c.toDataURL("image/png"), format: "png", createdAt: Date.now() - (specs.length - i) * 1000 });
      if (spec.note) await h.longshotHistorySetNote(item.id, spec.note);
      ids.push(item.id);
    }
    return ids;
  }, specs);
  return { page, ids };
}

async function openEditor(page, ext, id) {
  await page.goto(ext.extUrl(`editor.html?id=${id}`));
  await page.waitForFunction(() => document.getElementById("saveStatus").textContent === "Saved on this device");
}

async function drag(page, from, to) {
  const box = await page.locator("#canvas").boundingBox();
  const size = await page.locator("#canvas").evaluate((c) => ({ w: c.width, h: c.height }));
  await page.mouse.move(box.x + from[0] * box.width / size.w, box.y + from[1] * box.height / size.h);
  await page.mouse.down();
  await page.mouse.move(box.x + to[0] * box.width / size.w, box.y + to[1] * box.height / size.h, { steps: 5 });
  await page.mouse.up();
}

// page.waitForFunction treats a returned Promise as truthy, so async checks poll here.
async function until(page, check, arg, what) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await page.evaluate(check, arg)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function clickAt(page, at) {
  const box = await page.locator("#canvas").boundingBox();
  const size = await page.locator("#canvas").evaluate((c) => ({ w: c.width, h: c.height }));
  await page.mouse.click(box.x + at[0] * box.width / size.w, box.y + at[1] * box.height / size.h);
}

function waitSaved(page, id, annotations) {
  return until(page, async ({ id, annotations }) => {
    const item = await (await import("./history.js")).longshotHistoryGet(id);
    return document.getElementById("saveStatus").textContent === "Saved on this device" &&
      item.document?.annotations.length === annotations;
  }, { id, annotations }, `${annotations} saved annotation(s)`);
}

function storedNote(page, id) {
  return page.evaluate(async (id) => (await (await import("./history.js")).longshotHistoryGet(id)).note, id);
}

async function interceptDownloads(page) {
  await page.evaluate(() => {
    window.exported = [];
    chrome.downloads.download = async ({ url, filename, saveAs }) => {
      const blob = await (await fetch(url)).blob();
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });
      window.exported.push({ dataUrl, filename, saveAs, type: blob.type, text: blob.type.startsWith("text/") ? await blob.text() : null });
      return window.exported.length;
    };
  });
}

// RGB at (x, y) of an image data URL.
function pixelOf(page, dataUrl, x, y) {
  return page.evaluate(async ({ dataUrl, x, y }) => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)];
  }, { dataUrl, x, y });
}

it("redact covers the area with a solid box in every export, and stays editable", { timeout: 300000 }, async () => {
  const ext = await launchExtension();
  try {
    const { page, ids: [id] } = await seedMany(ext, [{ title: "Account page", url: "https://example.test/account" }]);
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await openEditor(page, ext, id);
    await page.locator('[data-tool="redact"]').click();
    await drag(page, [30, 30], [170, 110]);
    await waitSaved(page, id, 1);
    await interceptDownloads(page);
    await page.locator("#download").click();
    await page.waitForFunction(() => window.exported.length === 1);
    const { exported, flattened, annotation } = await page.evaluate(async (id) => {
      const item = await (await import("./history.js")).longshotHistoryGet(id);
      return { exported: window.exported[0].dataUrl, flattened: item.dataUrl, annotation: item.document.annotations[0] };
    }, id);
    assert.equal(annotation.type, "redact");
    for (const url of [exported, flattened]) {
      for (const [x, y] of [[40, 40], [100, 70], [159, 99]]) {
        assert.deepEqual(await pixelOf(page, url, x, y), [17, 17, 17], `secret pixel ${x},${y} is covered`);
      }
      assert.deepEqual(await pixelOf(page, url, 300, 200), [255, 255, 255], "outside the box is untouched");
    }
    // Giving the selected box a light color does not make it see-through or change its fill.
    await page.locator('[data-tool="select"]').click();
    await clickAt(page, [100, 70]);
    await page.locator(".swatches i").nth(5).click();
    await until(page, async (id) => {
      const item = await (await import("./history.js")).longshotHistoryGet(id);
      return item.document.annotations[0].color === "#f7f7f2" && document.getElementById("saveStatus").textContent === "Saved on this device";
    }, id, "the color change to save");
    await page.locator("#download").click();
    await page.waitForFunction(() => window.exported.length === 2);
    const again = await page.evaluate(() => window.exported[1].dataUrl);
    assert.deepEqual(await pixelOf(page, again, 100, 70), [17, 17, 17]);
    // The box is an annotation: undoing the color change, then the box, removes it from the next export.
    await page.locator("#undo").click();
    await page.locator("#undo").click();
    await waitSaved(page, id, 0);
    await page.locator("#download").click();
    await page.waitForFunction(() => window.exported.length === 3);
    const undone = await page.evaluate(() => window.exported[2].dataUrl);
    assert.deepEqual(await pixelOf(page, undone, 100, 70), [220, 30, 30]);
    assert.deepEqual(errors, []);
  } finally {
    await ext.context.close();
  }
});

it("Files keeps notes, searches title, page and note, and exports a bundle with index.md", { timeout: 300000 }, async () => {
  const ext = await launchExtension();
  try {
    const { page, ids } = await seedMany(ext, [
      { title: "Checkout page", url: "https://example.test/checkout" },
      { title: "Pricing table", url: "https://example.test/pricing", note: "Prices wrap on narrow screens" },
      { title: "Settings", url: "https://example.test/settings" },
    ]);
    const [checkout, pricing] = ids;
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));

    // Redact on the checkout capture, so the bundle must carry the covered image.
    await openEditor(page, ext, checkout);
    await page.locator('[data-tool="redact"]').click();
    await drag(page, [30, 30], [170, 110]);
    await waitSaved(page, checkout, 1);

    // A second tab keeps the editor open on the same capture while the note is typed.
    const editor = await ext.context.newPage();
    await openEditor(editor, ext, checkout);

    await page.goto(ext.extUrl("files.html"));
    await page.waitForSelector(`tr[data-id="${checkout}"]`);
    const note = page.locator(`tr[data-id="${checkout}"] .note`);
    const savedNote = "Total is misaligned";
    await note.fill(`  ${savedNote}  `);
    await note.press("Enter");
    await until(page, async ({ id, savedNote }) =>
      (await (await import("./history.js")).longshotHistoryGet(id)).note === savedNote, { id: checkout, savedNote }, "the note to save");

    // That editor, loaded before the note existed, saves an edit: the note stays.
    await editor.locator('[data-tool="rect"]').click();
    await drag(editor, [200, 150], [260, 200]);
    await waitSaved(editor, checkout, 2);
    assert.equal(await storedNote(page, checkout), savedNote);
    await editor.close();

    await page.goto(ext.extUrl("files.html"));
    await page.waitForSelector(`tr[data-id="${checkout}"]`);
    assert.equal(await page.locator(`tr[data-id="${checkout}"] .note`).inputValue(), savedNote, "note shows after reload");

    // Search matches title, URL and note; select all takes only the shown rows.
    const shown = async () => page.locator("#rows tr").evaluateAll((trs) => trs.map((tr) => tr.dataset.id));
    await page.locator("#search").fill("NARROW");
    assert.deepEqual(await shown(), [pricing]);
    await page.locator("#search").fill("example.test/check");
    assert.deepEqual(await shown(), [checkout]);
    await page.locator("#search").fill("zzz");
    assert.deepEqual(await shown(), []);
    assert.equal(await page.locator("#noMatch").isVisible(), true);
    await page.locator("#search").fill("p");
    assert.equal((await shown()).length, 3);
    await page.locator("#search").fill("page");
    assert.deepEqual(await shown(), [checkout]);
    await page.locator("#search").fill("pric");
    await page.locator("#selectAll").check();
    await page.locator("#search").fill("settings");
    assert.equal(await page.locator("#count").textContent(), "(1 selected, 1 not shown)");
    await page.locator("#search").fill("");
    assert.equal(await page.locator("#count").textContent(), "(1 selected)");
    await page.locator(`tr[data-id="${checkout}"] input[type=checkbox]`).check();

    await interceptDownloads(page);
    await page.locator("#bundleBtn").click();
    await page.waitForFunction(() => window.exported.length === 3);
    const files = await page.evaluate(() => window.exported.map(({ filename, saveAs, type, text }) => ({ filename, saveAs, type, text })));
    const folder = files[0].filename.split("/").slice(0, -1).join("/");
    assert.match(folder, /^Longshot\/longshot-bundle-\d{4}-\d{2}-\d{2}-\d{6}$/);
    // Files lists the most recently saved first; Checkout was edited last.
    const names = files.map((f) => f.filename.slice(folder.length + 1));
    assert.deepEqual(names, ["01-checkout-page.png", "02-pricing-table.png", "index.md"]);
    assert.ok(files.every((f) => f.saveAs === false), "a bundle never opens a dialog per file");
    const index = files[2].text;
    assert.match(index, /^# Longshot captures\n/);
    assert.match(index, /## 1\. Checkout page\n\n!\[Checkout page\]\(01-checkout-page\.png\)/);
    assert.match(index, /- Page: https:\/\/example\.test\/checkout/);
    assert.ok(index.includes(`Note: ${savedNote}`));
    assert.match(index, /## 2\. Pricing table[\s\S]*Note: Prices wrap on narrow screens/);
    assert.equal(index.match(/^## /gm).length, 2);
    await until(page, (text) => document.getElementById("count").textContent === text, `Exported 2 to ${folder}`, "the export notice");
    // Notes set another way can hold newlines; a "#" line must not become a heading.
    const guarded = await page.evaluate(async () => (await import("./bundle.js")).bundleIndex(
      [{ record: { title: "A", width: 1, height: 1, note: "one\n# two" }, file: "01-a.png" }], new Date(2026, 0, 2, 3, 4)));
    assert.match(guarded, /Exported 2026-01-02 03:04\. 1 capture,/);
    assert.match(guarded, /Note: one\n {4}# two\n$/);
    assert.equal(guarded.match(/^#/gm).length, 2);

    const first = await page.evaluate(() => window.exported[0].dataUrl);
    assert.deepEqual(await pixelOf(page, first, 100, 70), [17, 17, 17], "bundle image has the redaction");
    const second = await page.evaluate(() => window.exported[1].dataUrl);
    assert.deepEqual(await pixelOf(page, second, 100, 70), [220, 30, 30]);
    assert.deepEqual(errors, []);
  } finally {
    await ext.context.close();
  }
});

it("Files keeps notes through re-renders, slow saves and failed saves", { timeout: 300000 }, async () => {
  const ext = await launchExtension();
  try {
    const { page, ids } = await seedMany(ext, [
      { title: "Alpha screen", url: "https://example.test/alpha" },
      { title: "Beta screen", url: "https://example.test/beta" },
    ]);
    const [alpha, beta] = ids;
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(ext.extUrl("files.html"));
    await page.waitForSelector(`tr[data-id="${alpha}"]`);
    await page.evaluate(() => {
      // A readwrite transaction kept busy makes every note write wait behind it.
      window.holdDb = () => new Promise((ready) => {
        const req = indexedDB.open("longshot-history");
        req.onsuccess = () => {
          const db = req.result;
          const store = db.transaction(["captures"], "readwrite").objectStore("captures");
          window.held = true;
          const spin = () => { if (window.held) store.count().onsuccess = spin; else db.close(); };
          spin();
          ready();
        };
      });
      window.releaseDb = () => { window.held = false; };
      // Throwing in a request handler aborts the transaction, as a full disk would.
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (window.failPut) throw new DOMException("disk full (test)", "QuotaExceededError");
        return put.apply(this, args);
      };
    });
    const note = (id) => page.locator(`tr[data-id="${id}"] .note`);
    const stored = (id, text, what) => until(page, async ({ id, text }) =>
      (await (await import("./history.js")).longshotHistoryGet(id)).note === text, { id, text }, what);

    // A save still waiting when search and Select all rebuild the rows.
    await page.evaluate(() => window.holdDb());
    await note(alpha).fill("first");
    await note(alpha).press("Enter");
    await page.locator("#search").fill("alpha");
    await page.locator("#search").fill("");
    await page.locator("#selectAll").check();
    assert.equal(await note(alpha).inputValue(), "first", "the rebuilt row shows the note being saved");
    await page.evaluate(() => window.releaseDb());
    await stored(alpha, "first", "the first note to save");
    assert.equal(await note(alpha).inputValue(), "first");

    // A, B, then A again while B's write waits: A must be the one stored.
    await page.evaluate(() => window.holdDb());
    await note(alpha).fill("second");
    await note(alpha).press("Enter");
    await note(alpha).fill("first");
    await note(alpha).press("Enter");
    await page.evaluate(() => window.releaseDb());
    await stored(alpha, "first", "the last value typed to be stored");

    // Another tab changes the note; typing the earlier value back must save it.
    await page.evaluate(async (id) => (await import("./history.js")).longshotHistorySetNote(id, "other tab"), alpha);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await until(page, (id) => document.querySelector(`tr[data-id="${id}"] .note`).value === "other tab", alpha, "the refresh");
    await note(alpha).fill("first");
    await note(alpha).press("Enter");
    await stored(alpha, "first", "the earlier value to be saved again");

    // A note that fails to save stops the bundle, and the next try saves it.
    await interceptDownloads(page);
    await page.evaluate(() => { window.failPut = true; });
    await note(beta).fill("third");
    await note(beta).press("Enter");
    await page.waitForSelector(`tr[data-id="${beta}"] .note.note-error`);
    await page.locator("#bundleBtn").click();
    await until(page, () => document.getElementById("count").textContent.startsWith(
      "Could not export bundle: the note for Beta screen did not save"), null, "the bundle to refuse");
    assert.equal(await page.evaluate(() => window.exported.length), 0, "nothing exported with an unsaved note");
    await page.evaluate(() => { window.failPut = false; });
    await page.locator("#bundleBtn").click();
    await page.waitForFunction(() => window.exported.length === 3);
    assert.equal(await storedNote(page, beta), "third");
    assert.equal(await page.locator(".note.note-error").count(), 0);
    const index = await page.evaluate(() => window.exported[2].text);
    assert.ok(index.includes("Note: first") && index.includes("Note: third"), index);

    // Two Downloads bundles in the same second go to separate folders.
    const folders = await page.evaluate(async (id) => {
      const { exportBundle } = await import("./bundle.js");
      const record = await (await import("./history.js")).longshotHistoryGet(id);
      const now = new Date(2026, 0, 2, 3, 4, 5);
      return [(await exportBundle([record], now)).folder, (await exportBundle([record], now)).folder];
    }, alpha);
    assert.deepEqual(folders, ["Longshot/longshot-bundle-2026-01-02-030405", "Longshot/longshot-bundle-2026-01-02-030405-2"]);

    // Across tabs, the name is picked under a lock: while another Files tab
    // holds it, an export waits, then still gets a folder of its own.
    const other = await ext.context.newPage();
    await other.goto(ext.extUrl("files.html"));
    await other.waitForSelector(`tr[data-id="${alpha}"]`);
    await interceptDownloads(other);
    await page.evaluate(() => {
      window.lockHeld = new Promise((held) => navigator.locks.request("longshot-bundle-name",
        () => new Promise((release) => { window.releaseLock = release; held(); })));
      return window.lockHeld;
    });
    await other.evaluate((id) => {
      window.result = null;
      void (async () => {
        const { exportBundle } = await import("./bundle.js");
        const record = await (await import("./history.js")).longshotHistoryGet(id);
        window.result = await exportBundle([record], new Date(2026, 0, 2, 3, 4, 5));
      })();
    }, alpha);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(await other.evaluate(() => window.result), null, "the export waits for the lock");
    await page.evaluate(() => window.releaseLock());
    await other.waitForFunction(() => window.result);
    const third = await other.evaluate(() => window.result.folder);
    assert.ok(!folders.includes(third), `a folder of its own, not ${third}`);
    const otherFiles = await other.evaluate(() => window.exported.map((f) => f.filename));
    assert.ok(otherFiles.every((f) => f.startsWith(`${third}/`)), JSON.stringify(otherFiles));
    await other.close();

    // "---" or "===" under a note line would make that line a heading.
    const guarded = await page.evaluate(async () => (await import("./bundle.js")).bundleIndex(
      [{ record: { title: "A", width: 1, height: 1, note: "one\n---\ntwo\n===" }, file: "01-a.png" }], new Date(2026, 0, 2, 3, 4)));
    assert.match(guarded, /Note: one\n {4}---\ntwo\n {4}===\n$/);
    // The injected write failures surface as page errors; nothing else may.
    assert.deepEqual(errors.filter((m) => m !== "disk full (test)"), []);
  } finally {
    await ext.context.close();
  }
});
