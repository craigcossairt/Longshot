(() => {
  const restores = [];
  let cancelSelection;
  let scrollGeneration = 0;

  function pushRestore(fn) {
    restores.push(fn);
  }

  function expandFrames() {
    document.querySelectorAll("iframe, frame").forEach((frame) => {
      try {
        const doc = frame.contentDocument;
        if (!doc?.documentElement) return;
        const prev = ["height", "overflow-x", "overflow-y"].map((key) =>
          [key, frame.style.getPropertyValue(key), frame.style.getPropertyPriority(key)]);
        const next = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight || 0);
        frame.style.height = `${next}px`;
        frame.style.overflow = "hidden";
        pushRestore(() => {
          for (const [key, value, priority] of prev) frame.style.setProperty(key, value, priority);
        });
      } catch {
        /* cross-origin */
      }
    });
  }

  function injectCaptureCss() {
    if (document.getElementById("longshot-capture-style")) return;
    const style = document.createElement("style");
    style.id = "longshot-capture-style";
    style.textContent = `
      html { scroll-behavior: auto !important; scrollbar-width: none !important; overflow-anchor: none !important; }
      body { scroll-behavior: auto !important; overflow-anchor: none !important; }
      * { scroll-behavior: auto !important; scroll-snap-type: none !important; }
      html::-webkit-scrollbar, body::-webkit-scrollbar, *::-webkit-scrollbar {
        width: 0 !important;
        height: 0 !important;
        display: none !important;
      }
    `;
    document.documentElement.appendChild(style);
    pushRestore(() => style.remove());
  }

  function measure() {
    const el = document.documentElement;
    const body = document.body;
    return {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      scrollWidth: Math.max(el.scrollWidth, body?.scrollWidth || 0),
      scrollHeight: Math.max(el.scrollHeight, body?.scrollHeight || 0),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1,
      title: document.title || "Page",
      url: location.href,
    };
  }

  function waitFrames(count) {
    return new Promise((resolve) => {
      const step = () => {
        if (count <= 0) resolve();
        else {
          count -= 1;
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
    });
  }

  function scrollInstant(x, y) {
    try {
      window.scrollTo({ left: x, top: y, behavior: "instant" });
    } catch {
      window.scrollTo(x, y);
    }
  }

  async function scrollToPos(x, y) {
    const generation = scrollGeneration;
    const root = document.scrollingElement || document.documentElement;
    const maxX = Math.max(0, root.scrollWidth - window.innerWidth);
    const maxY = Math.max(0, root.scrollHeight - window.innerHeight);
    const tx = Math.min(Math.max(0, x), maxX);
    const ty = Math.min(Math.max(0, y), maxY);
    await globalThis.__longshotEffects?.lookahead(tx, ty);
    if (generation !== scrollGeneration) return { x: window.scrollX, y: window.scrollY };
    for (let i = 0; i < 6; i++) {
      scrollInstant(tx, ty);
      await waitFrames(2);
      if (generation !== scrollGeneration) break;
      if (Math.abs(window.scrollX - tx) < 1 && Math.abs(window.scrollY - ty) < 1) break;
    }
    if (generation === scrollGeneration) globalThis.__longshotEffects?.settle();
    return { x: window.scrollX, y: window.scrollY };
  }

  function selectRegion() {
    return new Promise((resolve) => {
      if (document.getElementById("longshot-region-root")) {
        resolve(null);
        return;
      }
      const host = document.createElement("div");
      host.id = "longshot-region-root";
      host.style.cssText = "all:initial;display:block;position:fixed;inset:0;z-index:2147483647;";
      const shadow = host.attachShadow({ mode: "closed" });
      shadow.innerHTML = `
        <style>
          :host, .shade { position: fixed; inset: 0; }
          .shade { cursor: crosshair; background: rgb(14 14 16 / 0.28); }
          .hint {
            position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
            padding: 8px 12px; border-radius: 8px; background: #0e0e10; color: #f1f0ec;
            font: 500 13px/1.3 Outfit, system-ui, sans-serif; pointer-events: none;
            border: 1px solid #2a2a2e; box-shadow: 0 8px 24px rgb(0 0 0 / 0.35);
          }
          .box {
            position: fixed; border: 2px solid #d2d6d0; background: rgb(210 214 208 / 0.12);
            box-shadow: 0 0 0 9999px rgb(14 14 16 / 0.45); pointer-events: none;
          }
        </style>
        <div class="shade">
          <div class="hint">Drag to select an area. Esc cancels.</div>
          <div class="box" hidden></div>
        </div>
      `;
      const shade = shadow.querySelector(".shade");
      const box = shadow.querySelector(".box");
      let start = null;
      let done = false;

      function cleanup(result) {
        if (done) return;
        done = true;
        cancelSelection = null;
        window.removeEventListener("keydown", onKey, true);
        host.remove();
        resolve(result);
      }

      function onKey(e) {
        if (e.key === "Escape") {
          e.preventDefault();
          cleanup(null);
        }
      }

      function rectFrom(a, b) {
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        return { x, y, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
      }

      shade.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        start = { x: e.clientX, y: e.clientY };
        box.hidden = false;
        box.style.left = `${start.x}px`;
        box.style.top = `${start.y}px`;
        box.style.width = "0px";
        box.style.height = "0px";
      });
      shade.addEventListener("mousemove", (e) => {
        if (!start) return;
        const r = rectFrom(start, { x: e.clientX, y: e.clientY });
        box.style.left = `${r.x}px`;
        box.style.top = `${r.y}px`;
        box.style.width = `${r.w}px`;
        box.style.height = `${r.h}px`;
      });
      shade.addEventListener("mouseup", (e) => {
        if (!start) return;
        const r = rectFrom(start, { x: e.clientX, y: e.clientY });
        start = null;
        if (r.w < 8 || r.h < 8) {
          cleanup(null);
          return;
        }
        cleanup({
          ...r,
          title: document.title || "Page",
          url: location.href,
          devicePixelRatio: window.devicePixelRatio || 1,
        });
      });
      cancelSelection = () => cleanup(null);
      window.addEventListener("keydown", onKey, true);
      document.documentElement.appendChild(host);
    });
  }

  function selectPane(panes) {
    const eligible = panes.filter((pane) => !pane.obscured);
    if (!eligible.length) return Promise.resolve(null);
    return new Promise((resolve) => {
      const host = document.createElement("div");
      host.id = "longshot-pane-picker";
      host.style.cssText = "all:initial;display:block;position:fixed;inset:0;z-index:2147483647;overscroll-behavior:contain";
      const shadow = host.attachShadow({ mode: "closed" });
      shadow.innerHTML = `
        <style>
          .shade { position:fixed; inset:0; background:rgb(8 8 10 / .46); }
          button { position:fixed; padding:0; appearance:none; background:rgb(255 255 255 / .08);
            border:2px solid #d2d6d0; cursor:pointer; border-radius:6px; }
          button:is(:hover,:focus-visible) { outline:3px solid #ffedc9; outline-offset:-4px;
            background:rgb(255 240 205 / .18); box-shadow:0 0 0 1px #171718; }
          span, .hint { position:absolute; background:#19191d; color:#f8f7f3; padding:7px 10px;
            font:500 13px/1.4 system-ui,sans-serif; border-radius:6px; box-shadow:0 2px 12px #0006; }
          span { left:6px; top:6px; white-space:nowrap; }
          button:is(:hover,:focus-visible) span { background:#ffedc9; color:#19191d; }
          .hint { position:fixed; top:12px; left:50%; transform:translateX(-50%); width:max-content;
            max-width:85vw; pointer-events:none; border:1px solid #45454b; }
        </style>
        <div class="shade" role="dialog" aria-label="Expand a scrolling pane" aria-modal="true"></div>
        <div class="hint">Choose a pane to expand. Tab to move, Enter to capture, Esc to cancel.</div>`;
      const shade = shadow.querySelector(".shade");
      const before = document.activeElement;
      const buttons = eligible.map((pane, i) => {
        const button = document.createElement("button");
        button.type = "button";
        button.style.cssText = `left:${pane.x}px;top:${pane.y}px;width:${pane.w}px;height:${pane.h}px`;
        const label = document.createElement("span");
        label.textContent = `Pane ${i + 1}`;
        button.setAttribute("aria-label", `Expand pane ${i + 1} of ${eligible.length}, ${pane.scrollHeight} pixels tall`);
        button.append(label);
        button.addEventListener("click", () => done(pane.index));
        shade.append(button);
        return button;
      });
      const abort = new AbortController();
      const options = { capture: true, signal: abort.signal };
      function done(index) {
        cancelSelection = null;
        abort.abort();
        host.remove();
        before?.focus?.({ preventScroll: true });
        resolve(index);
      }
      cancelSelection = () => done(null);
      window.addEventListener("keydown", (event) => {
        const step = { Tab: event.shiftKey ? -1 : 1, ArrowRight: 1, ArrowDown: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        event.stopImmediatePropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          done(null);
        } else if (step) {
          event.preventDefault();
          const next = (buttons.indexOf(shadow.activeElement) + step + buttons.length) % buttons.length;
          buttons[next].focus({ preventScroll: true });
        }
      }, options);
      window.addEventListener("resize", cancelSelection, options);
      host.addEventListener("wheel", (event) => event.preventDefault(), { passive: false });
      document.documentElement.append(host);
      buttons[0].focus({ preventScroll: true });
    });
  }

  function dispatch(msg, _sender, sendResponse) {
    const session = globalThis.__longshotOverflow;
    switch (msg.type) {
      case "LONGSHOT_PING":
        sendResponse({ ok: true });
        break;
      case "LONGSHOT_CANCEL_REGION":
        cancelSelection?.();
        sendResponse({ ok: true });
        break;
      case "LONGSHOT_SELECT_REGION":
        selectRegion().then(sendResponse);
        return true;
      case "LONGSHOT_SELECT_PANE":
        selectPane(msg.panes).then(sendResponse);
        return true;
      case "LONGSHOT_MEASURE": {
        const original = { x: scrollX, y: scrollY };
        injectCaptureCss();
        globalThis.__longshotEffects?.prepare();
        if (msg.expandFrames) expandFrames();
        sendResponse({ ...measure(), original, plan: session.plan({ mode: msg.mode }) });
        break;
      }
      case "LONGSHOT_PANE":
        sendResponse(session.activate(msg.index, msg.modal));
        break;
      case "LONGSHOT_METRICS":
        sendResponse(session.active() ? session.measurePane() : measure());
        break;
      case "LONGSHOT_PANES":
        sendResponse(session.inventory(true));
        break;
      case "LONGSHOT_HIDE_CHROME":
        if (!globalThis.__longshotHide) {
          // A standalone content script can arrive before the installer.
          // Request the same suppression rules as the normal capture path.
          chrome.runtime.sendMessage({ type: "LONGSHOT_PREPARE_HIDE" })
            .then(() => sendResponse(globalThis.__longshotHide?.hide(msg) ?? null), () => sendResponse(null));
          return true;
        }
        sendResponse(globalThis.__longshotHide.hide(msg));
        break;
      case "LONGSHOT_SCROLL":
        (session.active() ? session.scroll(msg.x, msg.y) : scrollToPos(msg.x, msg.y)).then(sendResponse);
        return true;
      case "LONGSHOT_RESTORE":
      case "LONGSHOT_RESET": {
        scrollGeneration += 1;
        cancelSelection?.();
        globalThis.__longshotHide?.reset();
        const active = session?.active();
        if (msg.type === "LONGSHOT_RESET") session?.finish();
        else session?.reset();
        if (msg.type === "LONGSHOT_RESET") {
          globalThis.__longshotEffects?.reset();
          while (restores.length) restores.pop()();
        }
        if ((!active || msg.type === "LONGSHOT_RESET") && Number.isFinite(msg.x) && Number.isFinite(msg.y)) {
          scrollInstant(msg.x, msg.y);
        }
        sendResponse({ ok: true });
        break;
      }
    }
    return false;
  }

  // Extension pages receive messages addressed to the tab via runtime.
  // Ordinary web pages receive them directly via tabs.sendMessage.
  if (location.protocol === "chrome-extension:") globalThis.__longshotDispatch = dispatch;
  else chrome.runtime.onMessage.addListener(dispatch);
})();
