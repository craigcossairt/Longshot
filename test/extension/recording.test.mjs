import { it } from "node:test";
import assert from "node:assert/strict";
import { launchExtension } from "./harness.mjs";

it("records a real tab with the native picker, pauses, saves, replays, downloads and deletes", { timeout: 120000 }, async () => {
  const recordTabTitle = "Longshot recording fixture " + crypto.randomUUID();
  const ext = await launchExtension({ recordTabTitle });
  try {
    const source = await ext.context.newPage();
    await source.route("https://example.test/**", (route) => route.fulfill({ contentType: "text/html",
      body: `<!doctype html><title>${recordTabTitle}</title>
        <style>body{background:#27a7bd}div{font-size:64px;animation:go 2s infinite alternate}
          @keyframes go{to{transform:translateX(130px)}}</style><div>Recording test</div>` }));
    await source.goto("https://example.test/");
    const menu = await ext.context.newPage();
    await menu.goto(ext.extUrl("popup.html"));
    const [page] = await Promise.all([
      ext.context.waitForEvent("page", (p) => p.url() === ext.extUrl("recorder.html")),
      menu.getByRole("button", { name: "Record screen" }).click(),
    ]);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(30000);
    assert.equal(await page.locator("#sharedAudio").isChecked(), false);
    assert.equal(await page.locator("#microphone").isChecked(), false);
    await page.bringToFront();
    await page.locator("#start").click();
    await page.waitForFunction(() => document.body.dataset.state === "recording");
    await page.waitForFunction(() => document.querySelector("#elapsed").textContent !== "00:00");
    await page.locator("#pause").click();
    await page.waitForFunction(() => document.body.dataset.state === "paused");
    const paused = await page.locator("#elapsed").textContent();
    await page.waitForTimeout(1200);
    assert.equal(await page.locator("#elapsed").textContent(), paused);
    await page.locator("#pause").click();
    await page.waitForFunction((value) => document.querySelector("#elapsed").textContent !== value, paused);
    await page.locator("#stop").click();
    await page.waitForFunction(() => document.body.dataset.state === "review");
    await page.waitForFunction(() => document.querySelector("#playback").readyState >= 2);
    const data = await page.locator("#playback").evaluate(async (video) => {
      await video.play();
      await new Promise((done) => video.requestVideoFrameCallback(done));
      video.pause();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return { pixel: [...ctx.getImageData(100, 100, 1, 1).data], duration: video.duration, width: video.videoWidth };
    });
    assert.ok(data.width > 0 && data.duration >= 1.5 && Number.isFinite(data.duration), JSON.stringify(data));
    assert.ok(data.pixel[1] > 140 && data.pixel[2] > 160 && data.pixel[0] < 70, JSON.stringify(data));
    await page.locator("#playback").evaluate((video) => { video.currentTime = 1; });
    await page.waitForFunction(() => {
      const video = document.querySelector("#playback");
      return !video.seeking && Math.abs(video.currentTime - 1) < 0.1;
    });
    await page.reload();
    await page.locator("#clips button").first().click();
    await page.waitForFunction(() => document.querySelector("#playback").readyState >= 2);
    const downloaded = await page.evaluate(async () => {
      const exported = Promise.withResolvers();
      chrome.downloads.download = async ({ filename, url }) => {
        const blob = await (await fetch(url)).blob();
        exported.resolve({ filename, type: blob.type, size: blob.size, signature: [...new Uint8Array(await blob.slice(0, 4).arrayBuffer())] });
        return 123;
      };
      document.getElementById("download").click();
      return exported.promise;
    });
    assert.match(downloaded.filename, /\.webm$/);
    assert.match(downloaded.type, /^video\/webm/);
    assert.ok(downloaded.size > 1000);
    assert.deepEqual(downloaded.signature, [0x1a, 0x45, 0xdf, 0xa3]);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#delete").click();
    await page.waitForFunction(() => document.body.dataset.state === "ready");
    await page.reload();
    await page.locator("#noClips").waitFor();
    assert.equal(await page.locator("#clips button").count(), 0);
    assert.deepEqual(errors, []);
  } finally { await ext.context.close(); }
});

it("finishes a native recording with tab audio when the shared fixture tab closes", { timeout: 120000 }, async () => {
  const recordTabTitle = "Longshot audio fixture " + crypto.randomUUID();
  const ext = await launchExtension({ recordTabTitle, recordTabAudio: true });
  try {
    const source = await ext.context.newPage();
    await source.route("https://example.test/**", (route) => route.fulfill({ contentType: "text/html",
      body: `<!doctype html><title>${recordTabTitle}</title><button>Play tone</button>` }));
    await source.goto("https://example.test/");
    await source.evaluate(() => {
      document.querySelector("button").addEventListener("click", () => {
        const ctx = new AudioContext();
        const tone = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0;
        window.testGain = gain;
        tone.connect(gain).connect(ctx.destination);
        tone.start();
      });
    });
    await source.click("button");
    const recorder = await ext.context.newPage();
    const errors = [];
    recorder.on("pageerror", (error) => errors.push(error.message));
    recorder.setDefaultTimeout(30000);
    await recorder.goto(ext.extUrl("recorder.html"));
    await recorder.evaluate(() => {
      const request = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia = async (options) => {
        if (!options.audio) throw new Error("Expected audio to be requested");
        const stream = await request({ ...options, audio: { suppressLocalAudioPlayback: true } });
        window.suppressed = stream.getAudioTracks()[0]?.getSettings().suppressLocalAudioPlayback;
        return stream;
      };
    });
    await recorder.check("#sharedAudio");
    await recorder.bringToFront();
    await recorder.click("#start");
    await recorder.waitForFunction(() => document.body.dataset.state === "recording");
    assert.equal(await recorder.evaluate(() => window.suppressed), true);
    await source.evaluate(() => {
      const gain = window.testGain;
      gain.gain.value = 0.025;
      gain.gain.setValueAtTime(0, gain.context.currentTime + 0.8);
    });
    await recorder.waitForFunction(() => document.querySelector("#elapsed").textContent !== "00:00");
    await source.close();
    await recorder.waitForFunction(() => document.body.dataset.state === "review");
    const peak = await recorder.evaluate(async () => {
      const data = await (await fetch(document.querySelector("#playback").src)).arrayBuffer();
      const ctx = new AudioContext();
      const buffer = await ctx.decodeAudioData(data);
      return buffer.getChannelData(0).reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    });
    assert.ok(peak > 0.005, "the shared tab's test tone should be audible in the WebM");
    assert.match(await recorder.locator("#details").innerText(), /Shared audio/);
    assert.deepEqual(errors, []);
  } finally { await ext.context.close(); }
});
