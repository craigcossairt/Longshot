import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { currentCapture, launchExtension, openPopup, requestCapture, serveFixtures, setSettings } from "./harness.mjs";
import { checkScrollResult, checkFrame } from "../helpers/adaptive.mjs";

let server;
before(async () => { server = await serveFixtures(); });
after(() => server?.close());

for (const [query, height] of [["snap", 1848], ["snap&document", 1848], ["delayed", 1648], ["delayed&document", 1648],
  ["tall", 1848], ["clipped", 2040], ["frame", 600]]) {
  it("captures " + query + " without moving or clipping content", { timeout: 120000 }, async () => {
    const ext = await launchExtension();
    try {
      const page = await ext.context.newPage();
      await page.goto(server.url("capture-adaptive.html?" + query));
      await setSettings(ext.worker, { captureIframes: true, captureOverflow: true, paneInPlace: true });
      const popup = await openPopup(ext);
      const getState = () => page.evaluate(() => [scrollY, document.querySelector("main")?.scrollTop, document.querySelector(".clipped main")?.clientHeight,
        document.querySelector("iframe")?.clientHeight, getComputedStyle(document.documentElement).scrollSnapType,
        document.querySelector("main")?.style.getPropertyPriority("scroll-snap-type")]);
      const state = await getState();
      assert.deepEqual(await requestCapture(popup, query === "frame" ? "visible" : "full"), { ok: true });
      const shot = await currentCapture(ext.worker);
      assert.deepEqual(shot.warnings, []);
      const bytes = Buffer.from(shot.dataUrl.split(",")[1], "base64");
      if (query === "frame") checkFrame(bytes);
      else checkScrollResult(bytes, height);
      assert.deepEqual(await getState(), state);
    } finally { await ext.context.close(); }
  });
}
