import { saveRecording } from "./recording-store.js";

function stopStream(stream) {
  for (const track of stream.getTracks()) track.stop();
}

function recorderFor(stream) {
  const audio = stream.getAudioTracks().length ? ",opus" : "";
  const mimeType = ["vp8", "vp9"].map((codec) => "video/webm;codecs=" + codec + audio)
    .find((type) => MediaRecorder.isTypeSupported(type));
  return new MediaRecorder(stream, { mimeType: mimeType || "video/webm" });
}

// One user gesture, one Chrome picker, one lifetime for all media tracks.
// The recorder lives in a visible extension tab so closing the popup is safe.
export function recordingSession({ sharedAudio, microphone, onState }) {
  const streams = [];
  let mixer, recorder, clip;
  let closed = false;
  let interrupted = false;
  let elapsed = 0;
  let since = null;
  const duration = () => Math.round(elapsed + (since == null ? 0 : performance.now() - since));

  function own(stream) {
    if (closed) {
      stopStream(stream);
      throw new Error("Sharing ended before recording began.");
    }
    streams.push(stream);
    return stream;
  }

  function release() {
    if (closed) return;
    closed = true;
    streams.forEach(stopStream);
    if (mixer) void mixer.close().catch(() => {});
  }

  function stop() {
    if (closed) return;
    elapsed = duration();
    since = null;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    release();
    onState("saving", clip);
  }

  function togglePause() {
    if (recorder?.state === "recording") {
      recorder.pause();
      elapsed = duration();
      since = null;
      onState("paused", clip);
    } else if (recorder?.state === "paused") {
      recorder.resume();
      since = performance.now();
      onState("recording", clip);
    }
  }

  async function start() {
    try {
      let display;
      try {
        display = own(await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 30, max: 30 } },
          audio: sharedAudio,
          systemAudio: sharedAudio ? "include" : "exclude",
          selfBrowserSurface: "exclude",
          surfaceSwitching: "exclude",
        }));
      } catch (error) {
        if (error.name === "NotAllowedError" || error.name === "AbortError") {
          throw new Error("Nothing was recorded. Choose a source and allow sharing to start.");
        }
        throw new Error("Chrome couldn’t share that source. Check screen recording permissions or try a different tab.");
      }
      const [video] = display.getVideoTracks();
      if (!video || video.readyState !== "live") throw new Error("The selected screen is no longer available.");
      const audio = sharedAudio ? display.getAudioTracks().filter((track) => track.readyState === "live") : [];
      const hasSharedAudio = audio.length > 0;
      if (microphone) {
        onState("microphone");
        // Stop a late microphone grant immediately if sharing ended during the prompt.
        const ended = new Promise((_, reject) => {
          video.addEventListener("ended", () => reject(new Error("Sharing stopped before recording began.")), { once: true });
        });
        const request = navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(own, () => {
          throw new Error("Microphone unavailable. Allow microphone access or turn it off and try again.");
        });
        const mic = await Promise.race([request, ended]);
        const [track] = mic.getAudioTracks();
        if (!track) throw new Error("No microphone was found. Turn off Microphone and try again.");
        audio.push(track);
      }
      // MediaRecorder needs a single audio track. Never connect the mix to
      // the device speakers (which would also play the microphone back).
      let output = audio;
      if (audio.length > 1) {
        mixer = new AudioContext();
        const destination = mixer.createMediaStreamDestination();
        for (const track of audio) {
          mixer.createMediaStreamSource(new MediaStream([track])).connect(destination);
        }
        output = own(destination.stream).getAudioTracks();
        await mixer.resume();
      }
      if (video.readyState !== "live" || closed) throw new Error("Sharing stopped before recording began.");
      const { displaySurface, width, height } = video.getSettings();
      const surface = { browser: "Tab", window: "Window", monitor: "Screen" }[displaySurface] || "Screen";
      clip = {
        id: crypto.randomUUID(), createdAt: Date.now(), title: surface + " recording", format: "webm",
        width, height, microphone, sharedAudio: hasSharedAudio, count: 0, byteSize: 0, duration: 0, partial: true,
      };
      recorder = recorderFor(new MediaStream([video, ...output]));
      video.addEventListener("ended", stop, { once: true });
      for (const track of audio) {
        track.addEventListener("ended", () => {
          if (closed || recorder.state === "inactive" || video.readyState === "ended") return;
          clip.audioEnded = true;
          onState(recorder.state, clip);
        }, { once: true });
      }
      const parts = [];
      let writes = Promise.resolve();
      let storageFailed = false;
      const finished = new Promise((resolve) => {
        recorder.ondataavailable = ({ data }) => {
          if (!data.size) return;
          parts.push(data);
          clip.count++;
          clip.byteSize += data.size;
          clip.duration = duration();
          const checkpoint = { ...clip };
          writes = writes.then(() => {
            if (!storageFailed) return saveRecording(checkpoint, data);
          }).catch(() => {
            // Keep Blob references alive so the user can still download the
            // complete recording from this tab when local storage is full.
            storageFailed = true;
            stop();
          });
        };
        recorder.onerror = () => { interrupted = true; stop(); };
        recorder.onstop = resolve;
      });
      recorder.start(2000);
      since = performance.now();
      onState("recording", clip);
      await finished;
      stop();
      await writes;
      if (!parts.length) throw new Error("No video frames were recorded. Try again and wait a moment before stopping.");
      clip.duration = Math.max(1, duration());
      clip.partial = interrupted;
      if (!storageFailed) {
        try { await saveRecording(clip); } catch { storageFailed = true; }
      }
      return { clip, parts, storageFailed };
    } finally {
      release();
    }
  }

  function abandon() {
    // Some browsers still deliver a stop event as the tab is torn down.
    // A forced close must not turn a recovered checkpoint into a complete clip.
    interrupted = true;
    release();
  }

  return { start, duration, stop, togglePause, abandon, get id() { return clip?.id; } };
}
