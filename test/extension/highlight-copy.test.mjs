import assert from "node:assert/strict";
import { it } from "node:test";
import { launchExtension } from "./harness.mjs";

// Generic captures only: solid blocks of color, no real pages.
// spec: { title, url, note, fill, width, height, base } — base, when given, is a
// different editable original, which copies must never use.
async function seed(ext, specs) {
  const page = await ext.context.newPage();
  await page.goto(ext.extUrl("options.html"));
  const ids = await page.evaluate(async (specs) => {
    const h = await import("./history.js");
    const image = (w, height, fill, bar) => {
      const c = document.createElement("canvas"); c.width = w; c.height = height;
      const ctx = c.getContext("2d");
      ctx.fillStyle = fill; ctx.fillRect(0, 0, w, height);
      // A dark "line of text" for the highlighter to run over.
      if (bar) { ctx.fillStyle = "rgb(20,20,20)"; ctx.fillRect(40, 120, 110, 10); }
      return c.toDataURL("image/png");
    };
    const ids = [];
    for (const [i, s] of specs.entries()) {
      const width = s.width || 360;
      const height = s.height || 260;
      const dataUrl = image(width, height, s.fill || "white", s.bar);
      const record = { id: crypto.randomUUID(), title: s.title, url: s.url, width, height, dataUrl, format: "png",
        createdAt: Date.now() - (specs.length - i) * 1000 };
      if (s.base) record.document = { baseDataUrl: image(width, height, s.base), width, height, annotations: [] };
      const item = await h.longshotPushHistory(record);
      if (s.note) await h.longshotHistorySetNote(item.id, s.note);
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

async function canvasPoint(page, at) {
  const box = await page.locator("#canvas").boundingBox();
  const size = await page.locator("#canvas").evaluate((c) => ({ w: c.width, h: c.height }));
  return { x: box.x + at[0] * box.width / size.w, y: box.y + at[1] * box.height / size.h };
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

function stored(page, id) {
  return page.evaluate(async (id) => (await import("./history.js")).longshotHistoryGet(id), id);
}

function waitSaved(page, id, annotations) {
  return until(page, async ({ id, annotations }) => {
    const item = await (await import("./history.js")).longshotHistoryGet(id);
    return document.getElementById("saveStatus").textContent === "Saved on this device" &&
      item.document?.annotations.length === annotations;
  }, { id, annotations }, `${annotations} saved annotation(s)`);
}

// RGB at each [x, y] of an image data URL, plus its size.
function pixels(page, dataUrl, points) {
  return page.evaluate(async ({ dataUrl, points }) => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    return { width: c.width, height: c.height, at: points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)]) };
  }, { dataUrl, points });
}

async function clipboardImage(page) {
  return page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    const types = items.flatMap((item) => item.types);
    const blob = await items[0].getType("image/png");
    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(blob);
    });
    return { types, dataUrl };
  });
}

const near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

it("highlighter tints the page, keeps dark text dark, and stays a stroke you can select", { timeout: 300000 }, async () => {
  const ext = await launchExtension();
  try {
    const { page, ids: [id] } = await seed(ext, [{ title: "Form", url: "https://example.test/form", bar: true }]);
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await openEditor(page, ext, id);

    // White would not show as a highlight: picking the tool switches to yellow.
    await page.locator('.swatches i[data-color="#f7f7f2"]').click();
    await page.locator('[data-tool="highlight"]').click();
    assert.equal(await page.locator(".swatches i.on").getAttribute("data-color"), "#f0c14a");

    // Shift keeps the stroke straight along the "line of text" at y=125.
    const from = await canvasPoint(page, [30, 125]);
    const wobble = await canvasPoint(page, [180, 140]);
    const to = await canvasPoint(page, [320, 125]);
    await page.mouse.move(from.x, from.y);
    await page.keyboard.down("Shift");
    await page.mouse.down();
    await page.mouse.move(wobble.x, wobble.y, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await waitSaved(page, id, 1);

    const record = await stored(page, id);
    const [stroke] = record.document.annotations;
    assert.equal(stroke.type, "highlight");
    assert.equal(stroke.color, "#f0c14a");
    assert.equal(stroke.pts.length, 2, "a Shift stroke is one straight segment");
    assert.equal(stroke.w, 16, "width follows the image: 360 / 60, at least 16");

    const { at: [paper, text, outside] } = await pixels(page, record.dataUrl, [[250, 125], [100, 125], [250, 100]]);
    assert.ok(paper[0] > 235 && paper[1] > 210 && paper[2] < 190, `white under the stroke turns yellow: ${paper}`);
    assert.ok(text.every((v) => v < 40), `dark text under the stroke stays dark: ${text}`);
    assert.deepEqual(outside, [255, 255, 255]);

    // It is an annotation like any other: select it and delete it.
    await page.locator('[data-tool="select"]').click();
    const hit = await canvasPoint(page, [250, 125]);
    await page.mouse.click(hit.x, hit.y);
    await page.keyboard.press("Delete");
    await waitSaved(page, id, 0);
    const { at: [cleared] } = await pixels(page, (await stored(page, id)).dataUrl, [[250, 125]]);
    assert.deepEqual(cleared, [255, 255, 255]);

    // A click without a drag leaves a dot; it can be selected and deleted too.
    await page.locator('[data-tool="highlight"]').click();
    const dot = await canvasPoint(page, [300, 200]);
    await page.mouse.click(dot.x, dot.y);
    await waitSaved(page, id, 1);
    const { at: [inked] } = await pixels(page, (await stored(page, id)).dataUrl, [[300, 200]]);
    assert.ok(inked[2] < 190, `the dot shows: ${inked}`);
    await page.locator('[data-tool="select"]').click();
    await page.mouse.click(dot.x, dot.y);
    await page.keyboard.press("Delete");
    await waitSaved(page, id, 0);
    assert.deepEqual(errors, []);
  } finally {
    await ext.context.close();
  }
});

it("Copy puts one capture, or several as one numbered image, on the clipboard", { timeout: 300000 }, async () => {
  const ext = await launchExtension();
  try {
    const { page, ids } = await seed(ext, [
      { title: "Settings", url: "https://example.test/settings", fill: "rgb(40,90,200)", width: 200, height: 120 },
      { title: "Pricing table", url: "https://example.test/pricing", fill: "rgb(30,160,80)", note: "Prices wrap\non narrow screens" },
      // The exported image is orange; the editable original underneath is red.
      { title: "Checkout page", url: "https://example.test/checkout", fill: "rgb(230,140,30)", base: "rgb(220,30,30)" },
    ]);
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(ext.extUrl("files.html"));
    await page.waitForSelector(`tr[data-id="${ids[0]}"]`);
    // Extension pages have no web origin to grant to; grant for the whole context.
    await ext.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const order = await page.locator("#rows tr").evaluateAll((trs) => trs.map((tr) => tr.dataset.id));
    // Most recently saved first.
    assert.deepEqual(order, [ids[2], ids[1], ids[0]]);
    const copyBtn = page.locator("#copyBtn");
    assert.equal(await copyBtn.isDisabled(), true);

    // One capture: itself, at its own size, from the exported image.
    await page.locator(`tr[data-id="${ids[2]}"] input[type=checkbox]`).check();
    await copyBtn.click();
    await until(page, () => document.getElementById("count").textContent === "Copied 1 capture", null, "the copy notice");
    const one = await clipboardImage(page);
    assert.deepEqual(one.types, ["image/png"]);
    const single = await pixels(page, one.dataUrl, [[180, 130]]);
    assert.deepEqual([single.width, single.height], [360, 260]);
    assert.ok(near(single.at[0], [230, 140, 30]), `the exported image, not the original: ${single.at[0]}`);

    // All three: one image, in list order, each under its caption.
    await page.locator("#selectAll").check();
    await copyBtn.click();
    await until(page, () => document.getElementById("count").textContent === "Copied 3 captures as one image", null, "the copy notice");
    const sheet = await clipboardImage(page);
    assert.deepEqual(sheet.types, ["image/png"]);
    const layout = await page.evaluate(async () => (await import("./sheet.js")).sheetLayout(
      [{ width: 360, height: 260 }, { width: 360, height: 260 }, { width: 200, height: 120 }]));
    assert.equal(layout.scale, 1);
    const [a, b, c] = layout.items;
    const got = await pixels(page, sheet.dataUrl, [
      [a.x + 180, a.y + 130], [b.x + 180, b.y + 130], [c.x + 100, c.y + 60],
      [5, a.captionY + 5], [c.x - 5, c.y + 60],
    ]);
    assert.deepEqual([got.width, got.height], [layout.width, layout.height]);
    assert.ok(near(got.at[0], [230, 140, 30]), `1. Checkout page (exported, not the original): ${got.at[0]}`);
    assert.ok(near(got.at[1], [30, 160, 80]), `2. Pricing table: ${got.at[1]}`);
    assert.ok(near(got.at[2], [40, 90, 200]), `3. Settings, centred: ${got.at[2]}`);
    assert.deepEqual(got.at[3], [28, 28, 28], "caption strip");
    assert.deepEqual(got.at[4], [28, 28, 28], "beside a narrower capture");
    // Captions carry the number, the title, and the note (or else the page).
    const captions = await page.evaluate(async () => {
      const { sheetCaption } = await import("./sheet.js");
      return [sheetCaption({ title: "Pricing  table", note: "Prices wrap\non narrow screens", url: "https://example.test/p" }, 1),
        sheetCaption({ title: "", url: "https://example.test/s" }, 2), sheetCaption({ title: "Local", url: "file:///x" }, 0)];
    });
    assert.deepEqual(captions, [
      { title: "2. Pricing table", detail: "Prices wrap on narrow screens" },
      { title: "3. Capture", detail: "https://example.test/s" },
      { title: "1. Local", detail: "" },
    ]);

    // Too large to read once scaled into one image: refuse and point at the bundle.
    const refusal = await page.evaluate(async () => {
      const tall = document.createElement("canvas"); tall.width = 360; tall.height = 30000;
      const dataUrl = tall.toDataURL("image/png");
      try {
        await (await import("./sheet.js")).sheetBlob([{ title: "A", dataUrl }, { title: "B", dataUrl }]);
        return null;
      } catch (error) {
        return error.message;
      }
    });
    assert.match(refusal, /^2 captures make an image 360 × \d+px, too large to copy as one\. Select fewer, or use Export bundle\.$/);
    assert.deepEqual(errors, []);
  } finally {
    await ext.context.close();
  }
});

it("Copy stays off while it runs and copies the selection it started with", { timeout: 300000 }, async () => {
  const ext = await launchExtension();
  try {
    const { page, ids: [orange, green] } = await seed(ext, [
      { title: "Checkout page", url: "https://example.test/checkout", fill: "rgb(230,140,30)" },
      { title: "Pricing table", url: "https://example.test/pricing", fill: "rgb(30,160,80)" },
    ]);
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(ext.extUrl("files.html"));
    await page.waitForSelector(`tr[data-id="${orange}"]`);
    await ext.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => {
      // A readwrite transaction kept busy makes the note save, and so the copy, wait.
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
    });
    const box = (id) => page.locator(`tr[data-id="${id}"] input[type=checkbox]`);

    await box(orange).check();
    await page.locator(`tr[data-id="${orange}"] .note`).fill("slow note");
    await page.evaluate(() => window.holdDb());
    await page.locator("#copyBtn").click();
    // Mid-copy, the selection changes to the other capture.
    await box(green).check();
    assert.equal(await page.locator("#copyBtn").isDisabled(), true, "Copy stays off while it runs");
    await box(orange).uncheck();
    assert.equal(await page.locator("#copyBtn").isDisabled(), true);
    await page.evaluate(() => window.releaseDb());
    await until(page, () => document.getElementById("count").textContent === "Copied 1 capture", null, "the copy notice");
    assert.equal(await page.locator("#copyBtn").isDisabled(), false, "Copy is back on for the new selection");
    assert.equal((await stored(page, orange)).note, "slow note");
    const { at: [color] } = await pixels(page, (await clipboardImage(page)).dataUrl, [[180, 130]]);
    assert.ok(near(color, [230, 140, 30]), `the capture selected when Copy was clicked: ${color}`);
    assert.deepEqual(errors, []);
  } finally {
    await ext.context.close();
  }
});
