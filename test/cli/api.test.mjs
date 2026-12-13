import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as nodeModule from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { captureFullPage, captureOnPage, compareVerdict, EXIT } from "@craigcossairt/longshot";
import { capture } from "../../cli/playwright-adapter.mjs";
import { countNear, decodePng, near, pixel } from "../helpers/png.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const fixture = (name, query = "") => `${pathToFileURL(join(root, "test/fixtures", name)).href}${query}`;
const channel = process.env.LONGSHOT_CHANNEL || "chrome";
const tmp = mkdtempSync(join(tmpdir(), "longshot-api-"));

const RED = [210, 75, 64];
const BLUE = [52, 86, 171];
const GREEN_END = [47, 111, 79];
const NAV = [196, 85, 74];
const NAV_ITEM = [250, 220, 120];
const NAV_FOOT = [120, 200, 140];
const TOP = [40, 44, 52];
const BAR = [255, 200, 0];
const MAGENTA = [255, 0, 255];
const CHART = [30, 120, 220];

let browser;
before(async () => {
  const launch = { headless: true };
  if (channel !== "chromium") launch.channel = channel;
  browser = await chromium.launch(launch);
});
after(async () => {
  await browser?.close();
  rmSync(tmp, { recursive: true, force: true });
});

// A Page as another Playwright install would hand it over: every Playwright
// object Longshot sees (page, context, CDP session, locator, response) is a
// stand-in with the same methods but no relation to this install's classes,
// so any instanceof check in Longshot would fail. Objects passed back into
// Playwright are unwrapped, as the caller's own install would accept its own.
function foreign(real) {
  const wrapped = new WeakMap();
  const unwrap = new WeakMap();
  // Channel objects carry a _guid; locators are the one plain wrapper Longshot uses.
  const isPlaywright = (value) => value && typeof value === "object" && !Buffer.isBuffer(value) &&
    (typeof value._guid === "string" || (typeof value.first === "function" && typeof value.count === "function"));
  const out = (value) => {
    if (value && typeof value.then === "function") return value.then(out);
    if (!isPlaywright(value)) return value;
    if (!wrapped.has(value)) {
      const stand = new Proxy(Object.create(null), {
        get(_, key) {
          const member = value[key];
          if (typeof member !== "function") return member;
          return (...args) => out(member.apply(value, args.map((arg) => unwrap.get(arg) ?? arg)));
        },
      });
      wrapped.set(value, stand);
      unwrap.set(stand, value);
    }
    return wrapped.get(value);
  };
  const page = out(real);
  assert.equal(Object.getPrototypeOf(page), null);
  return page;
}

async function openPage(url, viewport = { width: 800, height: 600 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  if (url) await page.goto(url);
  return { context, page };
}

// Everything captureOnPage is allowed to touch, so a test can prove it put it back.
async function pageState(page) {
  return page.evaluate(() => {
    const pane = document.getElementById("pane");
    return {
      url: location.href,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      paneTop: pane ? pane.scrollTop : null,
      scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
      overlayDisplay: document.querySelector("dev-overlay") ? getComputedStyle(document.querySelector("dev-overlay")).display : null,
      globals: Object.keys(globalThis).filter((key) => key.startsWith("__longshot")),
      inlineVisibility: [...document.querySelectorAll("[style*='visibility']")].length,
    };
  });
}

describe("public API surface", () => {
  it("exports captureOnPage and its captureFullPage alias from the package name", () => {
    assert.equal(typeof captureOnPage, "function");
    assert.equal(captureFullPage, captureOnPage);
    assert.equal(EXIT.WAIT, 6);
    assert.equal(EXIT.HOST, 7);
  });

  // The child refuses any playwright import through a resolve hook. Node 22.15+
  // has module.registerHooks (in-thread); every Node 22 has module.register
  // (off-thread). Both are run where available, so the check never depends on
  // the Node release.
  const blockPlaywright = `
    export async function resolve(specifier, context, next) {
      if (specifier === "playwright" || specifier.startsWith("playwright/") || specifier.startsWith("playwright-core")) {
        throw new Error("API path imported " + specifier);
      }
      return next(specifier, context);
    }
  `;
  const hookModes = [...(typeof nodeModule.registerHooks === "function" ? ["registerHooks"] : []), "register"];
  for (const mode of hookModes) {
    it(`does not load playwright on the API path (module.${mode})`, () => {
      const install =
        mode === "registerHooks"
          ? `const { resolve } = await import(${JSON.stringify(`data:text/javascript,${encodeURIComponent(blockPlaywright.replace("async ", ""))}`)});
             nodeModule.registerHooks({ resolve });`
          : `nodeModule.register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(blockPlaywright)}`)});`;
      const script = `
        import * as nodeModule from "node:module";
        ${install}
        // Prove the hook is live before trusting a clean import.
        const blocked = await import("playwright").then(() => "loaded", (error) => error.message);
        if (!/API path imported playwright/.test(blocked)) throw new Error("hook not active: " + blocked);
        const api = await import("@craigcossairt/longshot");
        console.log(typeof api.captureOnPage);
      `;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trim(), "function");
    });
  }

  it("rejects something that is not a page before doing anything", async () => {
    await assert.rejects(captureOnPage({}), (error) => error instanceof TypeError && /Playwright Page/.test(error.message));
    await assert.rejects(captureOnPage(null), TypeError);
  });

  it("rejects bad options before touching the page", async () => {
    const { context, page } = await openPage(fixture("dev-overlay.html"));
    try {
      const calls = [];
      const spy = new Proxy(page, {
        get: (t, k) => {
          const v = t[k];
          return typeof v === "function" ? (...args) => { calls.push(k); return v.apply(t, args); } : v;
        },
      });
      for (const options of [{ hide: ["x{}"] }, { allowHosts: ["https://x.test"] }, { allowHosts: [] }, { engine: "warp" }, { format: "bmp" }, { colorScheme: "sepia" }, { waitStable: -1 }, { engine: "grow", fullPage: false }, { engine: "grow", selector: "body" }, { growMax: 4000 }, { engine: "native", growMax: 4000 }, { waitTimeout: 2147483647 },
        { growMinHidden: 1 }, { engine: "grow", growMinHidden: 0 }, { engine: "grow", growMinHidden: 1.5 },
        { beforeScreenshot: () => {} }, { engine: "native", beforeScreenshot: () => {} }, { engine: "grow", beforeScreenshot: "wait" }]) {
        await assert.rejects(captureOnPage(spy, options), (error) => error.code === EXIT.ARGS, JSON.stringify(options));
      }
      assert.deepEqual(calls.filter((k) => ["evaluate", "screenshot", "goto", "emulateMedia", "setViewportSize"].includes(k)), []);
    } finally {
      await context.close();
    }
  });
});

describe("captureOnPage on a page the caller owns", { timeout: 240000 }, () => {
  it("retries a missing Chromium screenshot once, only in the same document", async () => {
    const { context, page } = await openPage(fixture("sticky.html"));
    try {
      const original = page.screenshot.bind(page);
      const listeners = page.listenerCount("framenavigated");
      const frameUnavailable = new Error("page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot\nCall log:");
      const calls = [];
      page.screenshot = async (options) => {
        calls.push(options);
        if (calls.length === 1) throw frameUnavailable;
        return original(options);
      };
      const visible = { fullPage: false };
      const result = await captureOnPage(page, visible);
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[0], calls[1]);
      assert.equal(result.tiles, 1);
      assert.equal(decodePng(result.buffer).width, 800);
      assert.equal(page.listenerCount("framenavigated"), listeners);

      for (const [error, reload, expected] of [
        [frameUnavailable, false, 2],
        [new Error("Selector wait timed out"), false, 1],
        [frameUnavailable, true, 1],
      ]) {
        let attempts = 0;
        page.screenshot = async () => {
          attempts++;
          if (reload) await page.reload();
          throw error;
        };
        await assert.rejects(captureOnPage(page, visible), (e) => e === error);
        assert.equal(attempts, expected);
        assert.equal(page.listenerCount("framenavigated"), listeners);
      }
    } finally {
      await context.close();
    }
  });

  it("copies the caller's option objects, so changing them later cannot change the capture", async () => {
    const { context, page } = await openPage(fixture("sticky.html"));
    try {
      const viewport = { width: 640, height: 480 };
      const region = { x: 0, y: 0, w: 100, h: 50 };
      const first = captureOnPage(page, { viewport, fullPage: false });
      const second = captureOnPage(page, { region });
      viewport.width = 400;
      region.w = 30;
      assert.equal((await first).width, 640);
      assert.equal((await second).width, 100);
    } finally {
      await context.close();
    }
  });

  it("refuses to resize a page whose screen is emulated apart from its viewport", async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 }, screen: { width: 1440, height: 900 } });
    try {
      const page = await context.newPage();
      await page.goto(fixture("app-shell.html"));
      for (const options of [{ engine: "grow" }, { viewport: { width: 640, height: 480 } }]) {
        await assert.rejects(captureOnPage(page, options), (error) => error.code === EXIT.ARGS && /screen/.test(error.message), JSON.stringify(options));
      }
      assert.deepEqual(await page.evaluate(() => [screen.width, screen.height]), [1440, 900]);
      assert.ok((await captureOnPage(page, { fullPage: false })).bytes > 0, "captures that keep the viewport still work");
    } finally {
      await context.close();
    }
  });

  it("follows the inner pane, reports it, and leaves the page as it found it", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      await page.evaluate(() => { document.getElementById("pane").scrollTop = 300; });
      const before = await pageState(page);
      const pagesBefore = context.pages().length;
      const contextsBefore = browser.contexts().length;
      let navigations = 0;
      page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations++; });

      const result = await captureOnPage(foreign(page));

      assert.equal(navigations, 0, "navigated without a url");
      assert.equal(page.isClosed(), false);
      assert.equal(context.pages().length, pagesBefore);
      assert.equal(browser.contexts().length, contextsBefore, "launched or opened a context");
      assert.deepEqual(page.viewportSize(), { width: 800, height: 600 });
      assert.deepEqual(await pageState(page), before);

      assert.equal(result.path, undefined, "wrote a file without out");
      assert.ok(Buffer.isBuffer(result.buffer));
      assert.deepEqual([result.width, result.height], [600, 2100]);
      assert.equal(result.finalUrl, before.url);
      assert.deepEqual(result.scroller, { kind: "pane", element: "main#pane", scrollHeight: 2100, clientHeight: 552 });
      assert.deepEqual(result.verdict.scroller, result.scroller);
      assert.equal(result.verdict.finalUrl, before.url);
      const png = decodePng(result.buffer);
      assert.ok(near(pixel(png, 300, 200), RED));
      assert.ok(near(pixel(png, 300, 600), BLUE));
      assert.ok(near(pixel(png, 300, 2050), GREEN_END));
    } finally {
      await context.close();
    }
  });

  it("matches the CLI camera for the same page", async () => {
    const cli = await capture({
      url: fixture("app-shell.html"), fullPage: true, engine: "tiled", overflow: true, device: "desktop",
      width: 800, height: 600, scale: 1, format: "png", maxBytes: 0, out: join(tmp, "cli-shell.png"),
      channel, headed: false, selector: null, region: null, wait: 200, cdp: null,
      viewport: { width: 800, height: 600, scale: 1 },
    });
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      await page.waitForTimeout(200);
      const api = await captureOnPage(page, { out: join(tmp, "api-shell.png") });
      assert.equal(existsSync(api.path), true);
      const cmp = compareVerdict(api.verdict, { ...cli, finalUrl: cli.finalUrl, scroller: cli.scroller, grid: 8 });
      assert.equal(cmp.divergesFromBaseline, false, cmp.reasons.join("; "));
      assert.deepEqual(cli.scroller, api.scroller);
    } finally {
      await context.close();
    }
  });

  it("reports the document as the scroller when the page itself scrolls", async () => {
    const { context, page } = await openPage(fixture("sticky.html"));
    try {
      const result = await captureOnPage(page);
      assert.equal(result.scroller.kind, "document");
      assert.equal(result.scroller.element, "html");
      assert.ok(result.scroller.scrollHeight > result.scroller.clientHeight);
      const viewportOnly = await captureOnPage(page, { fullPage: false });
      assert.equal(viewportOnly.scroller, null);
      assert.equal(viewportOnly.engine, "viewport");
    } finally {
      await context.close();
    }
  });

  it("restores scroll, styles, hidden elements and globals when the capture fails", async () => {
    const { context, page } = await openPage(fixture("dev-overlay.html"));
    try {
      await page.evaluate(() => window.scrollTo(0, 500));
      const before = await pageState(page);
      await assert.rejects(captureOnPage(page, { hide: ["dev-overlay"], maxBytes: 1 }), /max-bytes|maxBytes/);
      assert.deepEqual(await pageState(page), before);
    } finally {
      await context.close();
    }
  });

  it("restores the pane position after a whole-shell capture fails", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      await page.evaluate(() => { document.getElementById("pane").scrollTop = 450; });
      const before = await pageState(page);
      await assert.rejects(captureOnPage(page, { wholeShell: true, maxBytes: 1 }));
      assert.deepEqual(await pageState(page), before);
    } finally {
      await context.close();
    }
  });

  it("navigates only when given a url, and reports the final URL", async () => {
    const { context, page } = await openPage(null);
    try {
      const target = fixture("sticky.html", "#top");
      const result = await captureOnPage(page, { url: target, fullPage: false });
      assert.equal(page.url(), target);
      assert.equal(result.finalUrl, target);
    } finally {
      await context.close();
    }
  });

  it("captures light and dark on the same page", async () => {
    const { context, page } = await openPage(fixture("scheme.html"));
    try {
      const light = decodePng((await captureOnPage(page, { fullPage: false, colorScheme: "light" })).buffer);
      const dark = decodePng((await captureOnPage(page, { fullPage: false, colorScheme: "dark", reducedMotion: true })).buffer);
      assert.ok(near(pixel(light, 400, 300), [250, 250, 250]), `light ${pixel(light, 400, 300)}`);
      assert.ok(near(pixel(dark, 400, 300), [17, 17, 17]), `dark ${pixel(dark, 400, 300)}`);
      assert.ok(near(pixel(light, 50, 50), [200, 0, 0]));
      assert.ok(near(pixel(dark, 50, 50), [0, 200, 0]), "reduced motion");
    } finally {
      await context.close();
    }
  });

  it("hides a named dev overlay through the inspector sheet, then shows it again", async () => {
    const { context, page } = await openPage(fixture("dev-overlay.html"));
    try {
      const shown = decodePng((await captureOnPage(page)).buffer);
      assert.ok(countNear(shown, MAGENTA, 4) > 1000, "fixture overlay is visible without --hide");
      const hidden = decodePng((await captureOnPage(page, { hide: ["dev-overlay"] })).buffer);
      assert.equal(countNear(hidden, MAGENTA, 4), 0);
      assert.equal((await pageState(page)).overlayDisplay, "block");
    } finally {
      await context.close();
    }
  });

  it("refuses a hide selector the page cannot parse, without capturing", async () => {
    const { context, page } = await openPage(fixture("dev-overlay.html"));
    try {
      const before = await pageState(page);
      await assert.rejects(captureOnPage(page, { hide: ["::nonsense("] }), (error) => error.code === EXIT.ARGS);
      assert.deepEqual(await pageState(page), before);
    } finally {
      await context.close();
    }
  });
});

describe("waiting for client-drawn content", { timeout: 240000 }, () => {
  it("captures an empty chart without waiting (the fixture is meaningful)", async () => {
    const { context, page } = await openPage(fixture("chart-late.html"));
    try {
      const png = decodePng((await captureOnPage(page, { fullPage: false })).buffer);
      assert.equal(countNear(png, CHART, 8), 0);
    } finally {
      await context.close();
    }
  });

  it("waits for a fixed-size web component that keeps changing inside its shadow root", async () => {
    const { context, page } = await openPage();
    try {
      // Text in a fixed-size component changes every 100ms for 1.5s, then stops.
      await page.setContent(`<div id="host" style="width:200px;height:40px;overflow:hidden"></div><script>
        const label = document.createElement("span");
        document.getElementById("host").attachShadow({ mode: "open" }).appendChild(label);
        const started = performance.now();
        const tick = setInterval(() => {
          label.textContent = String(Math.round(performance.now()));
          if (performance.now() - started > 1500) { clearInterval(tick); window.componentDone = true; }
        }, 100);
      </script>`);
      await captureOnPage(page, { fullPage: false, waitStable: 500, waitTimeout: 10000 });
      assert.equal(await page.evaluate(() => window.componentDone === true), true, "captured only after the component stopped");
    } finally {
      await context.close();
    }
  });

  it("waits for the chart with waitStable", async () => {
    const { context, page } = await openPage(fixture("chart-late.html"));
    try {
      const result = await captureOnPage(page, { fullPage: false, waitStable: 1000 });
      const png = decodePng(result.buffer);
      // Tallest bar reaches y=150 once fully drawn.
      assert.ok(near(pixel(png, 140 + 140 + 50, 155), CHART), `top of tallest bar ${pixel(png, 330, 155)}`);
      assert.equal(await page.evaluate(() => document.getElementById("chart").dataset.ready), "1");
    } finally {
      await context.close();
    }
  });

  it("runs waits in order, a selector then a delay", async () => {
    const { context, page } = await openPage(fixture("chart-late.html"));
    try {
      const result = await captureOnPage(page, { fullPage: false, wait: ["#chart[data-ready]", 50] });
      assert.ok(near(pixel(decodePng(result.buffer), 330, 155), CHART));
    } finally {
      await context.close();
    }
  });

  it("fails with the wait exit code when the page never settles", async () => {
    const { context, page } = await openPage(fixture("chart-late.html", "?ticker=1"));
    try {
      const before = await pageState(page);
      const started = Date.now();
      await assert.rejects(
        captureOnPage(page, { fullPage: false, waitStable: 500, waitTimeout: 2000 }),
        (error) => error.code === EXIT.WAIT && error.reason === "wait-stable-timeout" && /2000/.test(error.message),
      );
      assert.ok(Date.now() - started < 10000, "timed out promptly");
      assert.deepEqual(await pageState(page), before);
    } finally {
      await context.close();
    }
  });

  it("times out when the quiet period cannot fit before the deadline", async () => {
    const { context, page } = await openPage(fixture("sticky.html"));
    try {
      await assert.rejects(
        // The first check comes after 50ms, when 30ms of quiet has passed but the
        // 10ms deadline has too.
        captureOnPage(page, { fullPage: false, waitStable: 30, waitTimeout: 10 }),
        (error) => error.code === EXIT.WAIT && error.reason === "wait-stable-timeout",
      );
    } finally {
      await context.close();
    }
  });

  // Counts observers so a test can see each in-page wait let go of the page.
  async function countObservers(page) {
    await page.evaluate(() => {
      const proto = MutationObserver.prototype;
      const observe = proto.observe;
      const disconnect = proto.disconnect;
      globalThis.testObservers = { observed: 0, disconnected: 0 };
      proto.observe = function (...args) {
        globalThis.testObservers.observed++;
        return observe.apply(this, args);
      };
      proto.disconnect = function () {
        globalThis.testObservers.disconnected++;
        return disconnect.call(this);
      };
    });
  }

  // Polled from Node: page.waitForFunction needs the setTimeout these pages replace.
  async function assertWaitsReleased(page, expected) {
    const released = () => page.evaluate((n) =>
      globalThis.testObservers.observed === n && globalThis.testObservers.disconnected === n &&
      !("__longshotSettle" in globalThis), expected);
    let ok = false;
    for (let i = 0; i < 50 && !ok; i++) {
      ok = await released();
      if (!ok) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ok, `all ${expected} observers disconnected and cancel handles removed: ${JSON.stringify(await page.evaluate(() => globalThis.testObservers))}`);
  }

  const timedOut = (error) => error.code === EXIT.WAIT && error.reason === "wait-stable-timeout";

  it("still times out when the page has replaced setTimeout", async () => {
    const { context, page } = await openPage(fixture("chart-late.html", "?stubtimers=1"));
    try {
      await countObservers(page);
      const started = Date.now();
      await assert.rejects(captureOnPage(page, { fullPage: false, waitStable: 300, waitTimeout: 1000 }), timedOut);
      assert.ok(Date.now() - started < 15000, "Node-side deadline fired");
      await assertWaitsReleased(page, 1);
    } finally {
      await context.close();
    }
  });

  it("recovers from queued timeouts on one page, releasing each wait", async () => {
    const { context, page } = await openPage(fixture("chart-late.html", "?stubtimers=1"));
    try {
      await countObservers(page);
      const first = captureOnPage(page, { fullPage: false, waitStable: 300, waitTimeout: 1000 });
      const second = captureOnPage(page, { fullPage: false, waitStable: 300, waitTimeout: 1000 });
      await assert.rejects(first, timedOut);
      await assert.rejects(second, timedOut);
      await assertWaitsReleased(page, 2);
    } finally {
      await context.close();
    }
  });
});

describe("app shells with an inner pane", { timeout: 240000 }, () => {
  function assertShell(png) {
    assert.deepEqual([png.width, png.height], [800, 2148]);
    assert.ok(near(pixel(png, 400, 20), TOP), `top bar once ${pixel(png, 400, 20)}`);
    assert.ok(near(pixel(png, 100, 84), NAV_ITEM), `nav item ${pixel(png, 100, 84)}`);
    assert.ok(near(pixel(png, 100, 1000), NAV), `nav rail continues ${pixel(png, 100, 1000)}`);
    assert.ok(near(pixel(png, 100, 2148 - 32), NAV_FOOT), `nav footer at the bottom ${pixel(png, 100, 2116)}`);
    assert.equal(countNear(png, TOP, 4) >= 800 * 48 * 0.95 && countNear(png, TOP, 4) <= 800 * 48 * 1.05, true, "top bar drawn once");
    for (let i = 0; i < 5; i++) {
      assert.ok(near(pixel(png, 500, 48 + 400 * i + 200), i % 2 ? BLUE : RED), `block ${i}`);
    }
    assert.ok(near(pixel(png, 500, 48 + 2050), GREEN_END), "end of pane");
  }

  it("keeps the frame once with wholeShell", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      const result = await captureOnPage(page, { wholeShell: true });
      assertShell(decodePng(result.buffer));
      assert.equal(result.scroller.kind, "pane");
      assert.equal(result.engine, "tiled");
    } finally {
      await context.close();
    }
  });

  it("grows the viewport for a pane that redraws on scroll, then restores it", async () => {
    const { context, page } = await openPage(fixture("app-shell.html", "?redraw=1"));
    try {
      const result = await captureOnPage(page, { engine: "grow" });
      const png = decodePng(result.buffer);
      assertShell(png);
      for (let i = 0; i < 5; i++) {
        assert.ok(near(pixel(png, 760, 48 + 400 * i + 40), BAR), `bar ${i} fully drawn ${pixel(png, 760, 48 + 400 * i + 40)}`);
      }
      assert.equal(result.engine, "grow");
      assert.equal(result.tiles, 1);
      assert.deepEqual(result.warnings, []);
      // Measured at the grown size the screenshot was taken at.
      assert.deepEqual(result.scroller, { kind: "pane", element: "main#pane", scrollHeight: 2100, clientHeight: 2100 });
      assert.deepEqual(page.viewportSize(), { width: 800, height: 600 });
    } finally {
      await context.close();
    }
  });

  it("picks the grow pane without scrolling it", async () => {
    const { context, page } = await openPage();
    try {
      await page.setContent(`<body style="margin:0;height:100vh;overflow:hidden">
        <main id="pane" style="height:100vh;overflow:auto"><div style="width:2000px;height:1500px;background:rgb(52,86,171)"></div></main></body>`);
      await page.evaluate(async () => {
        const pane = document.getElementById("pane");
        pane.scrollLeft = 120;
        // Let the scroll event from this setup fire before counting.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        globalThis.scrolls = 0;
        pane.addEventListener("scroll", () => globalThis.scrolls++);
      });
      const result = await captureOnPage(page, { engine: "grow" });
      assert.equal(result.scroller.element, "main#pane");
      assert.deepEqual(await page.evaluate(() => [globalThis.scrolls, document.getElementById("pane").scrollLeft]), [0, 120]);
    } finally {
      await context.close();
    }
  });

  it("warns when grow leaves content off to the side", async () => {
    const { context, page } = await openPage();
    try {
      await page.setContent(`<body style="margin:0"><div style="width:3000px;height:200px;background:rgb(52,86,171)"></div></body>`);
      const result = await captureOnPage(page, { engine: "grow" });
      assert.equal(result.width, 800);
      assert.ok(result.warnings.some((w) => /to the side is not captured/.test(w)), JSON.stringify(result.warnings));
    } finally {
      await context.close();
    }
  });

  it("stops growing at the cap and warns", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      const result = await captureOnPage(page, { engine: "grow", growMax: 1000 });
      assert.equal(result.height, 1000);
      assert.equal(result.warnings.length, 1);
      assert.match(result.warnings[0], /cap 1000/);
      assert.match(result.warnings[0], /1148px still hidden/);
      assert.deepEqual(page.viewportSize(), { width: 800, height: 600 });
    } finally {
      await context.close();
    }
  });

  it("refuses to grow a page without a fixed viewport", async () => {
    const context = await browser.newContext({ viewport: null });
    try {
      const page = await context.newPage();
      await page.goto(fixture("app-shell.html"));
      await assert.rejects(captureOnPage(page, { engine: "grow" }), (error) => error.code === EXIT.ARGS && /viewport/.test(error.message));
    } finally {
      await context.close();
    }
  });

  it("sets and restores a viewport only when asked", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      const result = await captureOnPage(page, { viewport: { width: 1000, height: 700 } });
      assert.equal(result.width, 800, "pane is 1000 - 200 wide");
      assert.deepEqual(page.viewportSize(), { width: 800, height: 600 });
    } finally {
      await context.close();
    }
  });

  it("keeps the caller's scroll when a taller viewport would clamp it", async () => {
    const { context, page } = await openPage(fixture("sticky.html"), { width: 800, height: 400 });
    try {
      // At the bottom of the page, a 1000px viewport can only scroll 600px less far.
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
      const before = await pageState(page);
      assert.ok(before.scrollY > 600);
      await captureOnPage(page, { viewport: { width: 800, height: 1000 }, fullPage: false });
      assert.deepEqual(page.viewportSize(), { width: 800, height: 400 });
      assert.deepEqual(await pageState(page), before);
    } finally {
      await context.close();
    }
  });

  it("puts an inner pane back after a selector capture scrolls it", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      const before = await pageState(page);
      assert.equal(before.paneTop, 0);
      const result = await captureOnPage(page, { selector: "#pane .b3" });
      assert.ok(result.height > 0);
      assert.deepEqual(await pageState(page), before);
    } finally {
      await context.close();
    }
  });

  // A 300px pane whose button sits below 2000px of filler.
  const PANE = `<div id="pane" style="height:300px;overflow:auto"><div style="height:2000px"></div><button id="deep">Deep</button></div>`;
  const paneTop = (page, inShadow) => page.evaluate((shadow) =>
    (shadow ? document.querySelector("#host").shadowRoot : document).querySelector("#pane").scrollTop, inShadow);

  it("puts a pane inside an open shadow root back after a selector capture", async () => {
    const { context, page } = await openPage();
    try {
      await page.setContent(`<div id="host"></div><script>
        document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(PANE)};
      </script>`);
      assert.equal(await paneTop(page, true), 0);
      const result = await captureOnPage(page, { selector: "#deep" });
      assert.ok(result.height > 0, "Playwright reached into the shadow root");
      assert.equal(await paneTop(page, true), 0);
    } finally {
      await context.close();
    }
  });

  it("runs overlapping captures on one page in turn and leaves its scroll as found", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      await page.evaluate(() => document.getElementById("pane").scrollTo({ top: 53, behavior: "instant" }));
      const before = await pageState(page);
      assert.equal(before.paneTop, 53);
      const finished = [];
      // The first capture waits 800ms first; the second would otherwise finish
      // inside that wait and clean up while the first is still working.
      const first = captureOnPage(page, { selector: "#pane .b4", wait: [800] }).then((r) => (finished.push("first"), r));
      const second = captureOnPage(page, { fullPage: false }).then((r) => (finished.push("second"), r));
      const [a, b] = await Promise.all([first, second]);
      assert.ok(a.height > 0 && b.height > 0);
      assert.deepEqual(finished, ["first", "second"]);
      assert.deepEqual(await pageState(page), before);
    } finally {
      await context.close();
    }
  });

  it("puts back a pane the page added while Longshot waited", async () => {
    const { context, page } = await openPage();
    try {
      await page.setContent(`<main></main><script>
        setTimeout(() => { document.querySelector("main").innerHTML = ${JSON.stringify(PANE)}; }, 300);
      </script>`);
      const result = await captureOnPage(page, { selector: "#deep", wait: ["#deep"] });
      assert.ok(result.height > 0);
      assert.equal(await paneTop(page, false), 0);
    } finally {
      await context.close();
    }
  });

  it("writes a file only when out is given, and never over an existing name", async () => {
    const { context, page } = await openPage(fixture("app-shell.html"));
    try {
      const out = join(tmp, "named.png");
      const first = await captureOnPage(page, { out });
      const second = await captureOnPage(page, { out });
      assert.equal(first.path, out);
      assert.notEqual(second.path, out);
      assert.deepEqual(readFileSync(first.path), first.buffer);
    } finally {
      await context.close();
    }
  });
});

// grow-shell.html at 1440x900: a 56px top bar, a 240px nav rail and an 844px
// pane whose content is ?hide=<px> taller than the pane, ending in a 30px band.
describe("engine grow on an app shell at 1440x900", { timeout: 240000 }, () => {
  const DESKTOP = { width: 1440, height: 900 };
  const shell = (query) => openPage(fixture("grow-shell.html", query), DESKTOP);
  const PENDING = MAGENTA;

  // Records the order of viewport changes, screenshots and hook calls.
  function recorder(page, events) {
    return new Proxy(page, {
      get: (target, key) => {
        const value = target[key];
        if (typeof value !== "function") return value;
        if (key === "setViewportSize") return (size) => { events.push(["resize", size.height]); return value.call(target, size); };
        if (key === "screenshot") return (...args) => { events.push(["screenshot", target.viewportSize().height]); return value.apply(target, args); };
        return value.bind(target);
      },
    });
  }

  it("leaves a pane hiding 30px alone by default", async () => {
    const { context, page } = await shell("?hide=30");
    try {
      const result = await captureOnPage(page, { engine: "grow", growMax: 16000 });
      assert.deepEqual([result.width, result.height], [1440, 900]);
      const png = decodePng(result.buffer);
      assert.ok(near(pixel(png, 800, 895), BLUE), `the end band is cut off ${pixel(png, 800, 895)}`);
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(page.viewportSize(), DESKTOP);
    } finally {
      await context.close();
    }
  });

  it("grows a pane hiding 30px with growMinHidden, through a duck-typed page", async () => {
    const { context, page } = await shell("?hide=30");
    try {
      const result = await captureOnPage(foreign(page), { engine: "grow", growMax: 16000, growMinHidden: 1 });
      assert.deepEqual([result.width, result.height], [1440, 930]);
      const png = decodePng(result.buffer);
      assert.ok(near(pixel(png, 800, 880), BLUE), `content ${pixel(png, 800, 880)}`);
      assert.ok(near(pixel(png, 800, 915), GREEN_END), `the end band is captured ${pixel(png, 800, 915)}`);
      assert.equal(result.scroller.element, "main#pane");
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(page.viewportSize(), DESKTOP);
    } finally {
      await context.close();
    }
  });

  it("stops and captures at the original size when a fixed-height pane does not follow the window", async () => {
    const { context, page } = await shell("?pane=fixed&hide=1200");
    try {
      const events = [];
      const result = await captureOnPage(recorder(page, events), { engine: "grow", growMax: 16000 });
      assert.deepEqual([result.width, result.height], [1440, 900]);
      // One step to 900 + 1200 showed nothing more, so it went straight back.
      assert.deepEqual(events.slice(0, 3), [["resize", 2100], ["resize", 900], ["screenshot", 900]]);
      assert.equal(result.warnings.length, 1, JSON.stringify(result.warnings));
      assert.match(result.warnings[0], /scrolling pane did not follow the window/);
      assert.match(result.warnings[0], /1200px still hidden at 2100px/);
      assert.match(result.warnings[0], /captured at the original 1440x900/);
      assert.deepEqual(page.viewportSize(), DESKTOP);
    } finally {
      await context.close();
    }
  });

  it("runs beforeScreenshot once, after the last grow and before the screenshot", async () => {
    const { context, page } = await shell("?hide=600");
    try {
      const events = [];
      const wrapped = recorder(page, events);
      const calls = [];
      const result = await captureOnPage(wrapped, {
        engine: "grow",
        growMax: 16000,
        beforeScreenshot: async (hookPage, info) => {
          calls.push({ samePage: hookPage === wrapped, info, viewport: page.viewportSize() });
          events.push(["hook"]);
        },
      });
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0], {
        samePage: true,
        info: { width: 1440, height: 1500, original: { width: 1440, height: 900 }, hidden: 0 },
        viewport: { width: 1440, height: 1500 },
      });
      assert.deepEqual(events.slice(0, 3), [["resize", 1500], ["hook"], ["screenshot", 1500]]);
      assert.equal(result.height, 1500);
      assert.deepEqual(page.viewportSize(), DESKTOP);
    } finally {
      await context.close();
    }
  });

  it("captures what the hook waited for at the grown size", async () => {
    const { context, page } = await shell("?hide=600&draw=hold");
    try {
      // Control: without a hook the content is still redrawing when shot. The
      // fixture holds the redraw until released, so no timer can race the shot.
      const plain = decodePng((await captureOnPage(page, { engine: "grow" })).buffer);
      assert.ok(near(pixel(plain, 800, 400), PENDING), `control shows the redraw pending ${pixel(plain, 800, 400)}`);
      await page.evaluate(() => globalThis.releaseDraw(300));
      const result = await captureOnPage(page, {
        engine: "grow",
        beforeScreenshot: (p) => p.waitForFunction(() => document.body.dataset.drawn === String(innerHeight)),
      });
      const png = decodePng(result.buffer);
      assert.equal(result.height, 1500);
      assert.ok(near(pixel(png, 800, 400), BLUE), `drawn at the grown size ${pixel(png, 800, 400)}`);
    } finally {
      await context.close();
    }
  });

  it("grows a pane the hook filled, though no pane hid enough before it", async () => {
    const { context, page } = await shell("?hide=0");
    try {
      const result = await captureOnPage(page, {
        engine: "grow",
        beforeScreenshot: (p) => p.evaluate(() => {
          const content = document.getElementById("content");
          content.style.height = content.offsetHeight + 400 + "px";
        }),
      });
      const png = decodePng(result.buffer);
      // The pane is 844px at 900; 400px more content ends at 56 + 1244.
      assert.equal(result.height, 1300);
      assert.ok(near(pixel(png, 800, 56 + 1244 - 15), GREEN_END), `the end band is captured ${pixel(png, 800, 1285)}`);
      assert.equal(result.scroller.element, "main#pane");
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(page.viewportSize(), DESKTOP);
    } finally {
      await context.close();
    }
  });

  it("follows a pane that grows at part speed, whatever the rounding", async () => {
    // calc(50vh + 90px) is 540px at 900. At these sizes a step that lands on a
    // half pixel once left 1px hidden and was taken for a stuck pane.
    for (const hide of [77, 150, 333]) {
      const { context, page } = await shell(`?pane=half&hide=${hide}`);
      try {
        const result = await captureOnPage(page, { engine: "grow", growMinHidden: 1 });
        const png = decodePng(result.buffer);
        assert.deepEqual(result.warnings, [], `hide=${hide}`);
        // The pane shows everything once 50vh + 90 rounds to 540 + hide.
        assert.ok(result.height >= 900 + 2 * hide - 1, `hide=${hide}: grew to ${result.height}`);
        const end = 56 + 540 + hide - 15;
        assert.ok(near(pixel(png, 800, end), GREEN_END), `hide=${hide}: the end band is captured ${pixel(png, 800, end)}`);
        assert.deepEqual(page.viewportSize(), DESKTOP);
      } finally {
        await context.close();
      }
    }
  });

  it("passes an error from beforeScreenshot through unchanged and restores the page", async () => {
    const { context, page } = await shell("?hide=600");
    try {
      const before = await pageState(page);
      // A plain function that throws, and an async one that rejects.
      for (const rejects of [false, true]) {
        const refusal = new Error("something unwanted is on screen");
        let seen;
        await assert.rejects(
          captureOnPage(foreign(page), {
            engine: "grow",
            beforeScreenshot: rejects
              ? async (p) => {
                seen = p.viewportSize();
                await new Promise((r) => setTimeout(r, 10));
                throw refusal;
              }
              : (p) => {
                seen = p.viewportSize();
                throw refusal;
              },
          }),
          (error) => error === refusal,
          rejects ? "async rejection" : "synchronous throw",
        );
        assert.deepEqual(seen, { width: 1440, height: 1500 }, "the hook ran at the grown size");
        assert.deepEqual(page.viewportSize(), DESKTOP);
        assert.deepEqual(await pageState(page), before);
      }
    } finally {
      await context.close();
    }
  });

  it("grows again when the page gets taller during the hook", async () => {
    const { context, page } = await shell("?hide=600");
    try {
      let calls = 0;
      const result = await captureOnPage(page, {
        engine: "grow",
        beforeScreenshot: (p) => {
          calls++;
          return p.evaluate(() => {
            const content = document.getElementById("content");
            content.style.height = content.offsetHeight + 400 + "px";
          });
        },
      });
      assert.equal(calls, 1);
      assert.equal(result.height, 1900);
      assert.deepEqual(result.warnings, []);
      assert.ok(near(pixel(decodePng(result.buffer), 800, 1885), GREEN_END), "the added rows are captured");
      assert.deepEqual(page.viewportSize(), DESKTOP);
    } finally {
      await context.close();
    }
  });
});

// columns.html at 800x600: a top bar over three columns, of which only the
// middle box (320px of 800) scrolls, hiding 1000px. It is part of the page, not
// its main content.
describe("a scrolling box that is one column of the page", { timeout: 240000 }, () => {
  const LEFT = [210, 75, 64];
  const ROWS = [250, 220, 120];
  const BLUE_RIGHT = [52, 86, 171];

  it("captures the page as shown with the tiled engine", async () => {
    const { context, page } = await openPage(fixture("columns.html"));
    try {
      const result = await captureOnPage(page);
      assert.deepEqual([result.width, result.height], [800, 600]);
      assert.equal(result.scroller.kind, "document");
      const png = decodePng(result.buffer);
      assert.ok(near(pixel(png, 120, 300), LEFT) && near(pixel(png, 380, 300), ROWS) && near(pixel(png, 700, 300), BLUE_RIGHT));
    } finally {
      await context.close();
    }
  });

  it("lengthens the box in place with wholeShell", async () => {
    const { context, page } = await openPage(fixture("columns.html"));
    try {
      const result = await captureOnPage(page, { wholeShell: true });
      assert.deepEqual([result.width, result.height], [800, 1600]);
      assert.equal(result.scroller.kind, "pane");
      const png = decodePng(result.buffer);
      assert.ok(near(pixel(png, 380, 1585), GREEN_END), "the box's last rows");
      assert.ok(near(pixel(png, 120, 1590), NAV_FOOT), "the left footer stays at the bottom");
      assert.ok(near(pixel(png, 700, 1000), BLUE_RIGHT), "the right column is lengthened");
    } finally {
      await context.close();
    }
  });
});

// Grow and the other scrollers on a page, at 1280x800. grow-wide-table.html: a
// full-height pane hiding 1000px holds a table 4000px wider than the pane, in
// a sideways scroller of its own. grow-sidebar.html: a content pane hiding
// 1100px beside a 240px sidebar hiding 1150px, whose last item is #last.
describe("engine grow with more than one scroller at 1280x800", { timeout: 240000 }, () => {
  const VIEW = { width: 1280, height: 800 };

  it("follows the pane by its hidden height, not a wider table inside it", async () => {
    const { context, page } = await openPage(fixture("grow-wide-table.html"), VIEW);
    try {
      const result = await captureOnPage(page, { engine: "grow" });
      assert.deepEqual([result.width, result.height], [1280, 1800], "1000px taller than the window");
      assert.equal(result.scroller.kind, "pane");
      assert.equal(result.scroller.element, "main#pane");
      assert.ok(near(pixel(decodePng(result.buffer), 640, 1785), GREEN_END), "the end of the pane is captured");
      // The table itself is still cut off at the side, and the result says so.
      assert.equal(result.warnings.length, 1, JSON.stringify(result.warnings));
      assert.match(result.warnings[0], /keeps the viewport width; 4000px of content to the side is not captured/);
      assert.deepEqual(page.viewportSize(), VIEW);
    } finally {
      await context.close();
    }
  });

  it("keeps scoring sideways overflow for the tiled engine", async () => {
    const { context, page } = await openPage(fixture("grow-wide-table.html"), VIEW);
    try {
      const result = await captureOnPage(page, { engine: "tiled" });
      assert.equal(result.scroller.element, "div#wide", "the default policy is unchanged");
    } finally {
      await context.close();
    }
  });

  it("grows until a second page-sized scroller shows its last item too", async () => {
    const { context, page } = await openPage(fixture("grow-sidebar.html"), VIEW);
    try {
      const result = await captureOnPage(page, { engine: "grow" });
      assert.deepEqual([result.width, result.height], [1280, 1950], "the sidebar hides 1150px, the most");
      assert.equal(result.scroller.element, "main#pane");
      const png = decodePng(result.buffer);
      assert.ok(near(pixel(png, 120, 1930), NAV_FOOT), `the sidebar's last item is captured ${pixel(png, 120, 1930)}`);
      assert.ok(near(pixel(png, 760, 1885), GREEN_END), "the end of the pane is captured");
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(page.viewportSize(), VIEW);
    } finally {
      await context.close();
    }
  });

  it("stops following a second scroller that does not follow the window, and warns", async () => {
    const { context, page } = await openPage(fixture("grow-sidebar.html", "?sidebar=fixed"), VIEW);
    try {
      const result = await captureOnPage(page, { engine: "grow" });
      // Sized for the pane, not padded for the sidebar that never showed more.
      assert.deepEqual([result.width, result.height], [1280, 1900]);
      assert.ok(near(pixel(decodePng(result.buffer), 760, 1885), GREEN_END), "the end of the pane is captured");
      assert.equal(result.warnings.length, 1, JSON.stringify(result.warnings));
      assert.match(result.warnings[0], /left 1150px hidden in nav#sidebar: it did not follow the window/);
      assert.deepEqual(page.viewportSize(), VIEW);
    } finally {
      await context.close();
    }
  });

  it("stops at the original size when the pane is fixed, though a sidebar follows the window", async () => {
    const { context, page } = await openPage(fixture("grow-sidebar.html", "?pane=fixed"), VIEW);
    try {
      // The sidebar (1150px) sets the first step and then hides nothing; the
      // pane (1100px) gained nothing, so grow stops as for a fixed pane alone.
      const result = await captureOnPage(page, { engine: "grow" });
      assert.deepEqual([result.width, result.height], [1280, 800]);
      assert.equal(result.warnings.length, 1, JSON.stringify(result.warnings));
      assert.match(result.warnings[0], /scrolling pane did not follow the window \(1100px still hidden at 1950px, 1100px before\)/);
      assert.deepEqual(page.viewportSize(), VIEW);
    } finally {
      await context.close();
    }
  });

  it("follows a dropped scroller again when the hook makes it follow the window", async () => {
    const { context, page } = await openPage(fixture("grow-sidebar.html", "?sidebar=fixed"), VIEW);
    try {
      const result = await captureOnPage(page, {
        engine: "grow",
        beforeScreenshot: async (p) => {
          await p.evaluate(() => {
            const sidebar = document.getElementById("sidebar");
            sidebar.style.height = "";
            sidebar.classList.remove("fixed");
            document.getElementById("links").style.height = "3000px";
          });
        },
      });
      assert.deepEqual([result.width, result.height], [1280, 3000]);
      assert.ok(near(pixel(decodePng(result.buffer), 120, 2980), NAV_FOOT), "the sidebar's last item is captured");
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(page.viewportSize(), VIEW);
    } finally {
      await context.close();
    }
  });

  it("drops a fixed second scroller hiding less than the pane before the step runs on to the cap", async () => {
    const { context, page } = await openPage(fixture("grow-sidebar.html", "?sidebar=fixed&side=1000"), VIEW);
    try {
      // The first step to 1900 shows the whole pane while the sidebar gains
      // nothing; the next step is sized at part speed and would reach the cap.
      const result = await captureOnPage(page, { engine: "grow" });
      assert.deepEqual([result.width, result.height], [1280, 1900]);
      assert.equal(result.warnings.length, 1, JSON.stringify(result.warnings));
      assert.match(result.warnings[0], /left 1000px hidden in nav#sidebar/);
      assert.deepEqual(page.viewportSize(), VIEW);
    } finally {
      await context.close();
    }
  });
});
