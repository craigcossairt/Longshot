import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { chromium } from "playwright";
import { captureOnPage } from "../../cli/api.mjs";
import { parseArgs } from "../../cli/args.mjs";
import { watchForQuiet } from "../../cli/page-capture.mjs";

const channel = process.env.LONGSHOT_CHANNEL || "chrome";
let browser;
before(async () => { browser = await chromium.launch({ channel }); });
after(() => browser?.close());

it("accepts --fast only for tiled full pages, and leaves it off by default", async () => {
  const base = ["--url", "https://example.com"];
  assert.equal(parseArgs([...base, "--full-page"]).options.fast, false);
  assert.equal(parseArgs([...base, "--full-page", "--fast"]).options.fast, true);
  for (const extra of [[], ["--full-page", "--engine", "native"], ["--selector", "h1"]]) {
    assert.match(parseArgs([...base, ...extra, "--fast"]).error, /--fast needs --full-page with the tiled engine/);
  }
  const page = await browser.newPage();
  await assert.rejects(captureOnPage(page, { fast: true, engine: "grow" }), /fast needs a full-page tiled capture/);
  await page.close();
});

it("ends a pause early only once the page and its network are quiet", async () => {
  const page = await browser.newPage();
  const timed = async (quiet, ms) => {
    const started = performance.now();
    await quiet.wait(ms);
    return performance.now() - started;
  };
  let release;
  let held;
  const hold = () => { held = new Promise((done) => { release = done; }); };
  hold();
  try {
    await page.route("http://fast.test/**", async (route) => {
      if (route.request().url().endsWith("/held")) await held;
      return route.fulfill({ contentType: "text/html", body: "<p>Quiet</p>" });
    });
    await page.goto("http://fast.test/");
    // Asked for before the watch starts, and still open.
    await page.evaluate(() => { fetch("/held"); });
    const quiet = watchForQuiet(page);
    assert.ok(await timed(quiet, 150) >= 140);
    assert.ok(await timed(quiet, 150) >= 140);
    release();
    await page.waitForLoadState("networkidle");
    assert.ok(await timed(quiet, 5000) < 2500);

    // Opened on a page that had already gone idle, before a new watch.
    quiet.stop();
    hold();
    await Promise.all([page.waitForRequest("**/held"), page.evaluate(() => { fetch("/held"); })]);
    const later = watchForQuiet(page);
    for (let i = 0; i < 3; i++) assert.ok(await timed(later, 150) >= 140);
    release();
    assert.ok(await timed(later, 5000) < 2500);

    // Playwright before 1.56 cannot list requests, so nothing is shortened.
    const older = watchForQuiet({ evaluate: page.evaluate.bind(page), on() {}, off() {}, waitForLoadState: async () => {} });
    for (let i = 0; i < 3; i++) assert.ok(await timed(older, 150) >= 140);

    // An image that never loads uses the whole pause, then leaves nothing running.
    await page.route("http://fast.test/stuck.png", () => {});
    await page.evaluate(() => {
      const img = new Image(50, 50);
      img.src = "/stuck.png";
      document.body.append(img);
      const real = window.requestAnimationFrame.bind(window);
      window.asked = 0;
      window.requestAnimationFrame = (callback) => { window.asked += 1; return real(callback); };
    });
    assert.ok(await timed(later, 200) >= 190);
    const asked = await page.evaluate(() => window.asked);
    assert.ok(asked > 0);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.asked), asked);
    later.stop();
  } finally {
    release();
    await page.close();
  }
});

it("still waits for content that loads on scroll with --fast", async () => {
  const page = await browser.newPage({ viewport: { width: 400, height: 400 } });
  try {
    // Each block asks for its colour when it nears the screen, 110ms away.
    await page.route("http://fast.test/**", async (route) => {
      if (route.request().url().endsWith("/colour")) {
        await new Promise((done) => setTimeout(done, 110));
        return route.fulfill({ body: "rgb(20, 140, 60)" });
      }
      return route.fulfill({ contentType: "text/html", body: `<style>body{margin:0}div{height:400px}</style>
        <div></div><div></div><div></div><div></div><script>
        const io = new IntersectionObserver((es) => es.forEach(async (e) => {
          if (!e.isIntersecting || e.target.style.background) return;
          io.unobserve(e.target);
          e.target.style.background = await (await fetch("/colour")).text();
        }));
        document.querySelectorAll("div").forEach((d) => io.observe(d));</script>` });
    });
    await page.goto("http://fast.test/");
    const shot = await captureOnPage(page, { fast: true });
    assert.equal(shot.height, 1600);
    const rows = await page.evaluate(async (data) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      return [200, 600, 1000, 1400].map((y) => [...ctx.getImageData(200, y, 1, 1).data].slice(0, 3));
    }, Buffer.from(shot.buffer).toString("base64"));
    assert.deepEqual(rows, Array(4).fill([20, 140, 60]));
  } finally {
    await page.close();
  }
});
