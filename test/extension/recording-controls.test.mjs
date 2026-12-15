import assert from "node:assert/strict";
import { it } from "node:test";
import { launchExtension } from "./harness.mjs";

// A local canvas and two different tones exercise Chrome's actual encoder and
// audio mixer without touching a user's desktop, speakers or microphone.
function syntheticSources() {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  let x = 0;
  setInterval(() => {
    context.fillStyle = "teal";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "coral";
    context.fillRect(x++ % 300, 10, 50, 90);
  }, 50);
  function tone(hz) {
    const audio = new AudioContext();
    const src = audio.createOscillator();
    src.frequency.value = hz;
    const dst = audio.createMediaStreamDestination();
    src.connect(dst);
    src.start();
    return dst.stream.getAudioTracks()[0];
  }
  window.tracks = [];
  window.requests = [];
  navigator.mediaDevices.getDisplayMedia = async (opts) => {
    window.requests.push(opts);
    if (window.denyScreen) throw new DOMException("denied", "NotAllowedError");
    const stream = canvas.captureStream(20);
    if (opts.audio && !window.noSharedAudio) stream.addTrack(tone(440));
    window.tracks.push(...stream.getTracks());
    return stream;
  };
  navigator.mediaDevices.getUserMedia = async (opts) => {
    window.requests.push(opts);
    if (window.denyMic) throw new DOMException("denied", "NotAllowedError");
    const mic = tone(880);
    window.tracks.push(mic);
    return new MediaStream([mic]);
  };
}

async function withRecorder(run) {
  const ext = await launchExtension();
  try {
    const page = await ext.context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(syntheticSources);
    await page.goto(ext.extUrl("recorder.html"));
    await run(page, ext);
    assert.deepEqual(errors, []);
  } finally { await ext.context.close(); }
}

const state = (page, expected) => page.waitForFunction((s) => document.body.dataset.state === s, expected);
const released = (page) => page.evaluate(() => window.tracks.every((track) => track.readyState === "ended"));

it("requests no audio by default, handles a canceled picker and releases the display after a mic denial", async () => {
  await withRecorder(async (page) => {
    assert.deepEqual(await page.evaluate(() => window.requests), []);
    await page.evaluate(() => { window.denyScreen = true; });
    await page.click("#start");
    await state(page, "ready");
    assert.match(await page.locator("#status").textContent(), /Nothing was recorded/);
    const [options] = await page.evaluate(() => window.requests);
    assert.equal(options.audio, false);
    assert.equal(options.systemAudio, "exclude");
    assert.equal(options.selfBrowserSurface, "exclude");
    await page.evaluate(() => { window.denyScreen = false; window.denyMic = true; });
    await page.check("#microphone");
    await page.click("#start");
    await state(page, "ready");
    assert.match(await page.locator("#status").textContent(), /Microphone unavailable/);
    assert.equal(await released(page), true);
    assert.equal(await page.isChecked("#microphone"), false);
    assert.equal(await page.locator("#clips button").count(), 0);
  });
});

it("mixes source and mic audio, stops when sharing ends, and releases every track", async () => {
  await withRecorder(async (page) => {
    await page.check("#sharedAudio");
    await page.check("#microphone");
    await page.click("#start");
    await state(page, "recording");
    const [display, mic] = await page.evaluate(() => window.requests);
    assert.equal(display.audio, true);
    assert.equal(display.systemAudio, "include");
    assert.deepEqual(mic, { audio: true, video: false });
    await page.waitForFunction(() => document.querySelector("#elapsed").textContent !== "00:00");
    await page.evaluate(() => {
      const video = window.tracks.find((track) => track.kind === "video");
      video.stop();
      video.dispatchEvent(new Event("ended"));
    });
    await state(page, "review");
    assert.equal(await released(page), true);
    assert.match(await page.locator("#details").innerText(), /Shared audio and microphone/);
    const audio = await page.evaluate(async () => {
      const video = document.getElementById("playback");
      const data = await (await fetch(video.src)).arrayBuffer();
      const ctx = new AudioContext();
      const decoded = await ctx.decodeAudioData(data);
      const samples = decoded.getChannelData(0);
      const power = (hz) => {
        let sin = 0, cos = 0;
        for (let i = 0; i < samples.length; i++) {
          const a = 2 * Math.PI * i * hz / decoded.sampleRate;
          sin += samples[i] * Math.sin(a);
          cos += samples[i] * Math.cos(a);
        }
        return Math.hypot(sin, cos) / samples.length;
      };
      return [power(440), power(880), power(1700)];
    });
    assert.ok(audio[0] > 0.01 && audio[1] > 0.01 && audio[2] < Math.min(audio[0], audio[1]), JSON.stringify(audio));
    await page.click("#new");
    assert.equal(await page.isChecked("#microphone"), false);
    assert.equal(await page.isChecked("#sharedAudio"), false);
  });
});

it("explains missing shared sound, reuses the recording tab and supports stopping from the toolbar", async () => {
  await withRecorder(async (page, ext) => {
    await page.evaluate(() => { window.noSharedAudio = true; });
    await page.check("#sharedAudio");
    await page.click("#start");
    await state(page, "recording");
    assert.match(await page.locator("#status").textContent(), /didn’t share audio/);
    await page.waitForFunction(() => document.querySelector("#elapsed").textContent !== "00:00");
    const popup = await ext.context.newPage();
    await popup.goto(ext.extUrl("popup.html"));
    await popup.locator("#stopRecording").waitFor();
    assert.match(await popup.locator("#record").innerText(), /Return to recording/);
    await popup.locator("#stopRecording").click();
    await state(page, "review");
    assert.equal(await released(page), true);
    assert.equal(ext.context.pages().filter((p) => p.url().endsWith("/recorder.html")).length, 1);
    await page.waitForFunction(() => document.hasFocus());
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
});

it("recovers saved chunks from a closed recording tab and deletes the video bytes with their index", async () => {
  await withRecorder(async (page, ext) => {
    await page.click("#start");
    await state(page, "recording");
    const checkpoint = await page.evaluate(async () => {
      const { listRecordings, readRecording } = await import("./recording-store.js");
      for (let attempt = 0; attempt < 100; attempt++) {
        const [clip] = await listRecordings();
        if (clip?.partial && clip.count > 0) {
          const [part] = await readRecording(clip.id);
          return { id: clip.id, size: part.size };
        }
        await new Promise((done) => setTimeout(done, 100));
      }
    });
    assert.ok(checkpoint?.size > 0, "wait for a committed, non-empty video chunk before closing the tab");
    const duplicate = await ext.context.newPage();
    await duplicate.addInitScript(syntheticSources);
    await duplicate.goto(ext.extUrl("recorder.html"));
    await duplicate.locator("#noClips").waitFor();
    await duplicate.click("#start");
    await state(duplicate, "ready");
    assert.match(await duplicate.locator("#status").innerText(), /already open/);
    assert.deepEqual(await duplicate.evaluate(() => window.requests), []);
    await duplicate.close();
    await page.close();
    const files = await ext.context.newPage();
    await files.goto(ext.extUrl("files.html"));
    const [fresh] = await Promise.all([
      ext.context.waitForEvent("page", (p) => p.url() === ext.extUrl("recorder.html")),
      files.getByRole("link", { name: "Recordings", exact: true }).click(),
    ]);
    const row = fresh.locator("#clips button").first();
    fresh.setDefaultTimeout(20000);
    await row.click();
    await state(fresh, "review");
    const id = await row.getAttribute("data-id");
    assert.equal(id, checkpoint.id);
    assert.match(await fresh.locator("#status").innerText(), /interrupted/);
    await fresh.waitForFunction(() => document.querySelector("#playback").readyState >= 2);
    fresh.once("dialog", (d) => d.accept());
    await fresh.click("#delete");
    await state(fresh, "ready");
    assert.equal(await fresh.evaluate(async (id) => (await (await import("./recording-store.js")).readRecording(id)).length, id), 0);
  });
});

it("keeps a downloadable video and stops sharing if a checkpoint cannot be written", async () => {
  await withRecorder(async (page) => {
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "parts") throw new DOMException("Full", "QuotaExceededError");
        return put.apply(this, args);
      };
    });
    await page.click("#start");
    await state(page, "recording");
    await state(page, "review");
    assert.equal(await released(page), true);
    assert.match(await page.locator("#status").innerText(), /Download it before leaving/);
    assert.ok(await page.evaluate(async () => (await (await fetch(document.querySelector("#playback").src)).blob()).size > 0));
    assert.equal(await page.locator("#clips button").count(), 0);
  });
});
