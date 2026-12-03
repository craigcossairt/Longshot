(() => {
  const restores = [];
  const chromeRestores = [];
  const hiddenEls = new WeakSet();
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
        const prev = {
          height: frame.style.height,
          overflow: frame.style.overflow,
        };
        const next = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight || 0);
        frame.style.height = `${next}px`;
        frame.style.overflow = "hidden";
        pushRestore(() => {
          frame.style.height = prev.height;
          frame.style.overflow = prev.overflow;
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
      * { scroll-behavior: auto !important; }
      html::-webkit-scrollbar, body::-webkit-scrollbar, *::-webkit-scrollbar {
        width: 0 !important;
        height: 0 !important;
        display: none !important;
      }
    `;
    document.documentElement.appendChild(style);
    pushRestore(() => style.remove());
  }

  function hideElement(el) {
    if (hiddenEls.has(el)) return;
    hiddenEls.add(el);
    const prev = el.style.getPropertyValue("visibility");
    const pri = el.style.getPropertyPriority("visibility");
    el.style.setProperty("visibility", "hidden", "important");
    chromeRestores.push(() => {
      hiddenEls.delete(el);
      if (prev) el.style.setProperty("visibility", prev, pri);
      else el.style.removeProperty("visibility");
    });
  }

  function resetChrome() {
    while (chromeRestores.length) chromeRestores.pop()();
  }

  function hideFrames(anchor, vw, vh) {
    const frames = [{ left: 0, top: 0, width: vw, height: vh, right: vw, bottom: vh }];
    if (!anchor) return frames;
    const left = anchor.left ?? anchor.x ?? 0;
    const top = anchor.top ?? anchor.y ?? 0;
    const width = anchor.width ?? anchor.w ?? 0;
    const height = anchor.height ?? anchor.h ?? 0;
    if (width < 8 || height < 8) return frames;
    frames.push({
      left,
      top,
      width,
      height,
      right: anchor.right == null ? left + width : anchor.right,
      bottom: anchor.bottom == null ? top + height : anchor.bottom,
    });
    return frames;
  }

  function barMatch(box, frames, where) {
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      const wide = box.width > frame.width * 0.55 && box.height > 24 && box.height < 180;
      if (!wide) continue;
      if (where === "bottom" && box.top > frame.top + frame.height * 0.5 && box.bottom >= frame.bottom - 24) return true;
      if (where === "top" && box.top >= frame.top - 8 && box.top < frame.top + 96) return true;
    }
    return false;
  }

  function absolutePinned(el, view) {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = view.getComputedStyle(parent);
      const scrolls = (parent.scrollHeight > parent.clientHeight + 1 && /(auto|scroll|overlay|hidden)/.test(style.overflowY)) ||
        (parent.scrollWidth > parent.clientWidth + 1 && /(auto|scroll|overlay|hidden)/.test(style.overflowX));
      if (scrolls) return false;
      if (style.position === "fixed" || style.position === "sticky") return true;
    }
    return false;
  }

  function hideFloating(root = document, opts) {
    const view = root.defaultView || window;
    const vw = view.innerWidth || window.innerWidth;
    const vh = view.innerHeight || window.innerHeight || vw;
    const hideTop = !opts || opts.top !== false;
    const hideBottom = !opts || opts.bottom !== false;
    const barsOnly = Boolean(opts && opts.barsOnly);
    const frames = hideFrames(opts && opts.anchor, vw, vh);
    let nodes;
    try {
      nodes = root.querySelectorAll("*");
    } catch {
      return;
    }
    nodes.forEach((el) => {
      if (el === document.documentElement || el === document.body) return;
      if (el.id === "longshot-capture-style") return;
      let style;
      try {
        style = view.getComputedStyle(el);
      } catch {
        return;
      }
      const pos = style.position;
      const rect = el.getBoundingClientRect();
      const width = rect.width || 0;
      const height = rect.height || 0;
      const left = rect.left || 0;
      const top = rect.top || 0;
      const box = {
        left,
        top,
        width,
        height,
        right: rect.right == null ? left + width : rect.right,
        bottom: rect.bottom == null ? top + height : rect.bottom,
      };
      if (pos === "fixed" || pos === "sticky") {
        const sidebar = height >= vh * 0.7 && width > 0 && width <= vw * 0.45 && (left <= 8 || box.right >= vw - 8);
        if (sidebar) return;
        const overlay = pos === "fixed" && width >= vw * 0.7 && height >= vh * 0.7 && width * height >= vw * vh * 0.6;
        if (overlay) return;
        if (barMatch(box, frames, "bottom")) {
          if (hideBottom) hideElement(el);
          return;
        }
        if (barMatch(box, frames, "top")) {
          if (hideTop) hideElement(el);
          return;
        }
        if (!barsOnly && hideTop) hideElement(el);
        return;
      }
      if (pos !== "absolute" || !absolutePinned(el, view)) return;
      if (barMatch(box, frames, "bottom")) {
        if (hideBottom) hideElement(el);
        return;
      }
      const z = Number(style.zIndex);
      if (hideTop && barMatch(box, frames, "top") && Number.isFinite(z) && z > 1) hideElement(el);
    });
    root.querySelectorAll("iframe, frame").forEach((frame) => {
      try {
        if (frame.contentDocument) {
          hideFloating(frame.contentDocument, {
            top: opts && opts.top,
            bottom: opts && opts.bottom,
            barsOnly: opts && opts.barsOnly,
          });
        }
      } catch {
        /* cross-origin */
      }
    });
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
    for (let i = 0; i < 6; i++) {
      scrollInstant(tx, ty);
      await waitFrames(2);
      if (generation !== scrollGeneration) break;
      if (Math.abs(window.scrollX - tx) < 1 && Math.abs(window.scrollY - ty) < 1) break;
    }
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

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "LONGSHOT_PING") {
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "LONGSHOT_CANCEL_REGION") {
      cancelSelection?.();
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === "LONGSHOT_SELECT_REGION") {
      selectRegion().then(sendResponse);
      return true;
    }
    if (msg.type === "LONGSHOT_MEASURE") {
      injectCaptureCss();
      if (msg.expandFrames) expandFrames();
      const dim = measure();
      if (msg.findOverflow && globalThis.__longshotOverflow) {
        const overflow = globalThis.__longshotOverflow.find({ anyWidth: Boolean(msg.paneInPlace) });
        if (overflow) dim.overflow = overflow;
      }
      sendResponse(dim);
      return;
    }
    if (msg.type === "LONGSHOT_HIDE_CHROME") {
      resetChrome();
      const preserved = globalThis.__longshotHide?.hide(msg);
      if (!globalThis.__longshotHide) hideFloating(document, msg);
      sendResponse({ ok: true, ...preserved });
      return;
    }
    if (msg.type === "LONGSHOT_SCROLL") {
      if (globalThis.__longshotOverflow?.active()) {
        globalThis.__longshotOverflow.scroll(msg.x, msg.y).then(sendResponse);
        return true;
      }
      scrollToPos(msg.x, msg.y).then(sendResponse);
      return true;
    }
    if (msg.type === "LONGSHOT_RESET") {
      scrollGeneration += 1;
      cancelSelection?.();
      if (globalThis.__longshotOverflow?.active()) globalThis.__longshotOverflow.reset();
      else if (Number.isFinite(msg.x) && Number.isFinite(msg.y)) scrollInstant(msg.x, msg.y);
      if (globalThis.__longshotHide) globalThis.__longshotHide.reset();
      resetChrome();
      while (restores.length) restores.pop()();
      sendResponse({ ok: true });
    }
  });
})();
