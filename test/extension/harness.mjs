import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = join(root, "test/fixtures");
const TYPES = { ".html": "text/html; charset=utf-8", ".png": "image/png" };

// Content scripts cannot run on file:// without a user toggle, so fixtures are served.
export async function serveFixtures() {
  const server = createServer((req, res) => {
    const path = resolve(fixtures, `.${decodeURIComponent(new URL(req.url, "http://x").pathname)}`);
    if (!path.startsWith(fixtures) || !existsSync(path)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("content-type", TYPES[extname(path)] || "application/octet-stream");
    createReadStream(path).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: (name) => `http://127.0.0.1:${server.address().port}/${name}`, close: () => server.close() };
}

// The extension runs only in Chromium (not branded Chrome, which ignores --load-extension).
export async function launchExtension({ dpr = 1, recordTabTitle, recordTabAudio = false } = {}) {
  const ext = join(root, "extension");
  const context = await chromium.launchPersistentContext("", {
    headless: true,
    channel: "chromium",
    // Chromium's global mute switch also silences the recorded tab. The
    // audio fixture suppresses local playback on that one stream instead.
    ...(recordTabAudio && recordTabTitle ? { ignoreDefaultArgs: ["--mute-audio"] } : {}),
    viewport: { width: 800, height: 600 },
    // A real device scale, not Playwright's emulated one: captureVisibleTab ignores
    // emulation and would return 1x tiles.
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--force-device-scale-factor=${dpr}`,
      // Only select a named fixture tab in this fresh headless browser, never a desktop or a window.
      ...(recordTabTitle ? [`--auto-select-tab-capture-source-by-title=${recordTabTitle}`] : [])],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker");
  for (let i = 0; i < 100; i++) {
    const ready = await worker
      .evaluate(() => typeof chrome !== "undefined" && Boolean(chrome.tabs) && typeof setTimeout === "function")
      .catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const extUrl = (path) => `chrome-extension://${new URL(worker.url()).host}/${path}`;
  return { context, worker, extUrl };
}

// Invoke the actual toolbar action so Chromium grants activeTab to the selected
// tab. Opening popup.html directly does not count as a user invocation.
export async function clickAction({ context, worker, extUrl }) {
  const client = await context.browser().newBrowserCDPSession();
  try {
    const { targetInfos } = await client.send("Target.getTargets", { filter: [{ type: "tab" }] });
    const tab = targetInfos.find((target) => target.embedderData?.tabActive);
    if (!tab) throw new Error("No active tab for the Longshot action");
    const popup = await worker.evaluate(() => chrome.action.getPopup({}));
    await client.send("Extensions.triggerAction", { id: new URL(worker.url()).host, targetId: tab.targetId });
    if (!popup) return; // One-click capture runs directly in the service worker.
    // Playwright does not expose Chrome's transient toolbar popup as a Page.
    // Close it before opening the same UI in a controllable window below.
    for (let i = 0; i < 100; i++) {
      const pages = await client.send("Target.getTargets");
      const view = pages.targetInfos.find((p) => p.type === "page" && p.url === extUrl("popup.html"));
      if (view) {
        await client.send("Target.closeTarget", { targetId: view.targetId });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Longshot toolbar popup did not open");
  } finally {
    await client.detach();
  }
}

export async function openPopup(ext) {
  await clickAction(ext);
  const { context, worker, extUrl } = ext;
  const pending = context.waitForEvent("page", (p) => p.url().includes("popup.html"));
  await worker.evaluate((url) => chrome.windows.create({ url, type: "popup", focused: false }), extUrl("popup.html"));
  const popup = await pending;
  await popup.waitForLoadState();
  return popup;
}

// A real toolbar popup keeps the capture tab active. On Linux a pointer click
// can focus our separate popup window instead. Use the button's native click
// so the worker still sees the tab that received the activeTab grant.
export async function clickPopupAndWaitForClose(popup, selector) {
  const button = popup.locator(selector);
  await button.waitFor({ state: "visible" });
  await Promise.all([
    popup.waitForEvent("close"),
    button.evaluate((element) => element.click()),
  ]);
}

export function requestCapture(popup, mode = "full") {
  return popup.evaluate(
    (m) =>
      new Promise((r) =>
        chrome.runtime.sendMessage({ type: "LONGSHOT_CAPTURE", mode: m }, (res) =>
          r(res ?? { ok: false, error: chrome.runtime.lastError?.message }),
        ),
      ),
    mode,
  );
}

export async function setSettings(worker, settings) {
  await worker.evaluate((s) => chrome.storage.sync.set(s), settings);
}

export async function currentCapture(worker) {
  // Service workers cannot dynamically import history.js. Follow the same
  // id-only shortcut the editor uses and return the actual stored revision.
  return worker.evaluate(async () => {
    const { longshotCurrent } = await chrome.storage.local.get("longshotCurrent");
    if (!longshotCurrent?.id) return null;
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("longshot-history");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction("captures").objectStore("captures").get(longshotCurrent.id);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
        db.close();
      };
    });
  });
}

// Pixel samples from the middle column of a data URL image, decoded in a page.
export async function samplePixels(page, dataUrl, ys) {
  return page.evaluate(
    async ({ dataUrl, ys }) => {
      const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
      const canvas = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      return ys.map((y) => [...ctx.getImageData(Math.floor(bmp.width / 2), y < 0 ? bmp.height + y : y, 1, 1).data]);
    },
    { dataUrl, ys },
  );
}
