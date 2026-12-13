// vertical: score hidden height only, so content that runs off to the side
// (a wide table in its own scroller) cannot outscore the pane that holds it.
// Engine grow sets it, since it only ever adds height. Off by default.
// minWidthRatio: a pane narrower than this share of the window (one column of
// three, say) is part of the page, not the page's main content, so a full-page
// capture shows the page as it is instead of that pane alone. Modes that
// lengthen a pane in place (whole shell, grow) accept any width.
export const OVERFLOW_POLICY = {
  minExtra: 50,
  minViewportAreaRatio: 0.25,
  minWidthRatio: 0.5,
  vertical: false,
};

export function overflowScore(candidate, viewport, policy = OVERFLOW_POLICY) {
  const vis = candidate.clientWidth * candidate.clientHeight;
  if (vis < viewport.width * viewport.height * policy.minViewportAreaRatio) return 0;
  if (candidate.clientWidth < viewport.width * (policy.minWidthRatio || 0)) return 0;
  const extraH = Math.max(0, candidate.scrollHeight - candidate.clientHeight);
  const extraW = policy.vertical ? 0 : Math.max(0, candidate.scrollWidth - candidate.clientWidth);
  if (extraH < policy.minExtra && extraW < policy.minExtra) return 0;
  return extraH * candidate.clientWidth + extraW * candidate.clientHeight;
}

export function pageScrollScore(page, viewport, policy = OVERFLOW_POLICY) {
  return (
    Math.max(0, page.scrollHeight - viewport.height) * viewport.width +
    (policy.vertical ? 0 : Math.max(0, page.scrollWidth - viewport.width) * viewport.height)
  );
}

export function pickOverflowScroller({ page, candidates, viewport }, policy = OVERFLOW_POLICY) {
  let best = null;
  let bestScore = pageScrollScore(page, viewport, policy);
  for (const candidate of candidates) {
    const score = overflowScore(candidate, viewport, policy);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Serializable page installer. Must not close over module bindings.
 * Finds the largest overflow pane that out-scrolls the document.
 */
export function bindOverflowCapture(policy) {
  const p = policy || { minExtra: 50, minViewportAreaRatio: 0.25, minWidthRatio: 0.5 };
  let el = null;
  let orig = null;
  let windowOrig = null;
  let scrollGeneration = 0;
  let kind = null;
  let panes = [];
  let ancestors = [];
  let restoreStyle;
  let restoreSnap;

  function parentOf(node) {
    return node.parentElement || node.getRootNode?.().host;
  }

  function disableSnap(node) {
    if (!node) return () => {};
    const name = "scroll-snap-type";
    const [value, priority] = [node.style.getPropertyValue(name), node.style.getPropertyPriority(name)];
    const inline = node.hasAttribute("style");
    node.style.setProperty(name, "none", "important");
    return () => {
      node.style.setProperty(name, value, priority);
      if (!inline && !node.style.length) node.removeAttribute("style");
    };
  }

  function cropRect(target, viewport = true) {
    const r = target.getBoundingClientRect();
    let x = r.left + target.clientLeft, y = r.top + target.clientTop;
    let right = x + target.clientWidth, bottom = y + target.clientHeight;
    if (viewport) {
      x = Math.max(0, x);
      y = Math.max(0, y);
      right = Math.min(globalThis.innerWidth, right);
      bottom = Math.min(globalThis.innerHeight, bottom);
    }
    for (let parent = parentOf(target); parent && parent !== globalThis.document.body; parent = parentOf(parent)) {
      const style = globalThis.getComputedStyle(parent);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const box = parent.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        x = Math.max(x, box.left + parent.clientLeft);
        right = Math.min(right, box.left + parent.clientLeft + parent.clientWidth);
      }
      if (style.overflowY !== "visible") {
        y = Math.max(y, box.top + parent.clientTop);
        bottom = Math.min(bottom, box.top + parent.clientTop + parent.clientHeight);
      }
    }
    return {
      x: Math.round(x),
      y: Math.round(y),
      w: Math.max(0, Math.round(right) - Math.round(x)),
      h: Math.max(0, Math.round(bottom) - Math.round(y)),
    };
  }

  function scoreOf(c, vw, vh, minWidthRatio) {
    const vis = c.clientWidth * c.clientHeight;
    if (vis < vw * vh * p.minViewportAreaRatio) return 0;
    if (c.clientWidth < vw * minWidthRatio) return 0;
    const extraH = Math.max(0, c.scrollHeight - c.clientHeight);
    const extraW = p.vertical ? 0 : Math.max(0, c.scrollWidth - c.clientWidth);
    if (extraH < p.minExtra && extraW < p.minExtra) return 0;
    return extraH * c.clientWidth + extraW * c.clientHeight;
  }

  function visible(node) {
    for (let current = node; current; current = parentOf(current)) {
      const style = globalThis.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0) return false;
    }
    return true;
  }

  // Each entry keeps the actual node until reset. A repeated class name is
  // common on dashboards and is not a unique way to re-select a list.
  function discover(root = globalThis.document, output = []) {
    for (const node of root.querySelectorAll("*")) {
      if (node.shadowRoot) discover(node.shadowRoot, output);
      if (node === globalThis.document.body || node === globalThis.document.documentElement) continue;
      if (node.clientWidth < 8 || node.clientHeight < 8) continue;
      const dy = node.scrollHeight - node.clientHeight;
      const dx = node.scrollWidth - node.clientWidth;
      if (dx < 1 && dy < 1) continue;
      const style = globalThis.getComputedStyle(node);
      if (!(dy > 0 && /^(auto|scroll|overlay)$/.test(style.overflowY)) &&
          !(dx > 0 && /^(auto|scroll|overlay)$/.test(style.overflowX))) continue;
      if (!visible(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8 || rect.bottom <= 0 || rect.right <= 0 ||
          rect.left >= globalThis.innerWidth || rect.top >= globalThis.innerHeight) continue;
      const crop = cropRect(node);
      if (crop.w && crop.h) output.push(node);
    }
    return output;
  }

  function paneInfo(node, index) {
    const { x, y, w, h } = cropRect(node);
    const name = label(node);
    let element = name;
    if (!node.id && panes.some((other) => other !== node && label(other) === name)) {
      const path = [];
      for (let current = node; current && current !== globalThis.document.body; current = parentOf(current)) {
        const siblings = Array.from(current.parentElement?.children || []).filter((n) => n.tagName === current.tagName);
        const nth = siblings.length > 1 && !current.id ? ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")" : "";
        path.unshift(label(current) + nth);
        if (current.id) break;
      }
      element = path.join(" > ");
    }
    const fixed = (() => {
      for (let parent = node; parent; parent = parentOf(parent)) {
        if (globalThis.getComputedStyle(parent).position === "fixed") return true;
      }
      return false;
    })();
    const frame = cropRect(node, fixed);
    if (!fixed) {
      frame.x += Math.round(globalThis.scrollX);
      frame.y += Math.round(globalThis.scrollY);
    }
    return {
      index, element, x, y, w, h, frame,
      scrollWidth: node.scrollWidth, scrollHeight: node.scrollHeight,
      clientWidth: node.clientWidth, clientHeight: node.clientHeight,
      scrollLeft: node.scrollLeft, scrollTop: node.scrollTop,
      connected: node.isConnected,
    };
  }

  function inventory(refresh = false) {
    if (refresh) {
      for (const node of discover()) if (!panes.includes(node)) panes.push(node);
    }
    return panes.map(paneInfo);
  }

  // A panel operates on a retained reference. Never substitute another list
  // after a redraw, or a visually plausible shot can contain the wrong rows.
  function activate(index, modal = false) {
    reset();
    const node = panes[index];
    if (!node?.isConnected) return null;
    windowOrig = { x: globalThis.scrollX, y: globalThis.scrollY };
    el = node;
    kind = modal ? "modal" : "pane";
    orig = { x: el.scrollLeft, y: el.scrollTop };
    const props = ["scroll-snap-type", "scroll-behavior", "overflow-anchor"];
    const frame = cropRect(el, false);
    // A clipped wrapper can hide the end of the scrollport even at the
    // maximum scroll offset. Only constrain a clipped axis, leaving the
    // surrounding frame and the width of normal text columns untouched.
    const limits = [];
    for (const [axis, visible, client, outer, overflow] of [
      ["height", frame.h, node.clientHeight, node.offsetHeight, node.scrollHeight],
      ["width", frame.w, node.clientWidth, node.offsetWidth, node.scrollWidth],
    ]) {
      if (!visible || visible >= client || overflow <= client) continue;
      props.push("min-" + axis, "max-" + axis);
      const cssSize = parseFloat(globalThis.getComputedStyle(node)[axis]) || outer;
      limits.push([axis, Math.max(1, cssSize - (client - visible))]);
    }
    const prior = props.map((name) => [name, node.style.getPropertyValue(name), node.style.getPropertyPriority(name)]);
    const hadInlineStyle = node.hasAttribute("style");
    node.style.setProperty("scroll-snap-type", "none", "important");
    node.style.setProperty("scroll-behavior", "auto", "important");
    node.style.setProperty("overflow-anchor", "none", "important");
    for (const [axis, limit] of limits) {
      node.style.setProperty("min-" + axis, "0", "important");
      node.style.setProperty("max-" + axis, limit + "px", "important");
    }
    restoreStyle = () => {
      for (const [name, value, priority] of prior) node.style.setProperty(name, value, priority);
      if (!hadInlineStyle && !node.style.length) node.removeAttribute("style");
    };
    for (let parent = parentOf(el); parent; parent = parentOf(parent)) {
      if (parent.scrollHeight > parent.clientHeight || parent.scrollWidth > parent.clientWidth) {
        ancestors.push([parent, parent.scrollLeft, parent.scrollTop]);
      }
    }
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > globalThis.innerHeight || r.left < 0 || r.right > globalThis.innerWidth) {
      el.scrollIntoView({ behavior: "instant", block: r.height > globalThis.innerHeight ? "start" : "nearest",
        inline: r.width > globalThis.innerWidth ? "start" : "nearest" });
    }
    el.scrollLeft = 0;
    el.scrollTop = 0;
    return measurePane();
  }

  function measurePane() {
    if (!el) return null;
    if (!el.isConnected) return { detached: true };
    const r = el.getBoundingClientRect();
    const crop = cropRect(el);
    return {
      crop,
      viewportWidth: crop.w, viewportHeight: crop.h,
      scrollX: Math.round(el.scrollLeft) + Math.max(0, crop.x - Math.round(r.left + el.clientLeft)),
      scrollY: Math.round(el.scrollTop) + Math.max(0, crop.y - Math.round(r.top + el.clientTop)),
      scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight,
    };
  }

  function plan({ mode = "auto", selector } = {}) {
    const doc = globalThis.document;
    restoreSnap?.();
    restoreSnap = disableSnap(doc.scrollingElement);
    const winner = mode === "preserve" ? null : find({ keepScroll: true, anyWidth: mode === "all" });
    const chosen = el;
    const isModal = winner?.kind === "modal";
    panes = discover();
    if (chosen && !panes.includes(chosen) && cropRect(chosen).w && cropRect(chosen).h) panes.push(chosen);
    const primary = panes.indexOf(chosen);
    let selected = -1;
    if (selector) {
      try {
        doc.querySelector(selector);
        const matches = panes.filter((node) => node.matches(selector));
        if (matches.length !== 1) return { error: matches.length ? "Pane selector matches multiple scrolling panels" : "No visible scrolling panel matches the selector" };
        selected = panes.indexOf(matches[0]);
      } catch {
        return { error: "Invalid CSS pane selector", invalid: true };
      }
    }
    const overlay = isModal ? findOverlay(doc, globalThis.innerWidth, globalThis.innerHeight) : null;
    // Some apps pin the entire dashboard. Its independent columns must not
    // be mistaken for the body of a single foreground dialog.
    const semantic = overlay?.matches('[aria-modal="true"], dialog:modal') ||
      overlay?.querySelector('[aria-modal="true"], dialog:modal');
    const panelNodes = new Set(panes);
    const independent = panes.filter((node) => {
      for (let parent = parentOf(node); parent; parent = parentOf(parent)) {
        if (panelNodes.has(parent)) return false;
      }
      return true;
    });
    const modal = isModal && (Boolean(semantic) || !overlay || independent.filter((n) => overlay.contains(n)).length < 2);
    const entries = inventory().map((item, index) => ({
      ...item, nested: !independent.includes(panes[index]),
      obscured: Boolean(modal && overlay && !overlay.contains(panes[index])),
    }));
    el = null;
    orig = null;
    kind = null;
    windowOrig = null;
    if (selected >= 0 && entries[selected].obscured) return { error: "The selected pane is behind a dialog" };
    return { panes: entries, primary, selected, modal, fits: Boolean(modal && winner?.fits) };
  }

  function findOverlay(doc, vw, vh) {
    let nodes;
    try {
      nodes = doc.querySelectorAll("*");
    } catch {
      return null;
    }
    let best = null;
    const minArea = vw * vh * 0.6;
    nodes.forEach((node) => {
      if (node.id === "longshot-capture-style") return;
      let style;
      try {
        style = globalThis.getComputedStyle(node);
      } catch {
        return;
      }
      // A dialog role alone also describes non-modal cookie banners. Only an
      // explicit modal or the native top-layer modal state can override geometry.
      const semantic = node.matches?.('[aria-modal="true"], dialog:modal');
      if (!semantic && style.position !== "fixed") return;
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0 || Number(style.zIndex) < 0) return;
      for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const parentStyle = globalThis.getComputedStyle(ancestor);
        if (parentStyle.display === "none" || parentStyle.visibility === "hidden" || Number(parentStyle.opacity) === 0) return;
      }
      const rect = node.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) return;
      if (!semantic && (rect.width < vw * 0.7 || rect.height < vh * 0.7 || rect.width * rect.height < minArea)) return;
      const hit = doc.elementFromPoint(Math.max(0, Math.min(vw - 1, rect.left + rect.width / 2)), Math.max(0, Math.min(vh - 1, rect.top + rect.height / 2)));
      if (!hit || (hit !== node && !node.contains(hit))) return;
      // Geometry alone also matches wallpapers and fixed app shells. A foreground
      // dialog or a real inner scroller is required before overriding page capture.
      const dialog = semantic || node.querySelector?.('[aria-modal="true"], dialog:modal');
      if (!dialog && !findScrollerWithin(node)) return;
      best = node;
    });
    return best;
  }

  function findScrollerWithin(root, minExtra = 24) {
    const nodes = [root];
    try {
      root.querySelectorAll("*").forEach((node) => nodes.push(node));
    } catch {
      /* ignore */
    }
    let best = null;
    let bestScore = 0;
    for (const node of nodes) {
      if (node.id === "longshot-capture-style") continue;
      let style;
      try {
        style = globalThis.getComputedStyle(node);
      } catch {
        continue;
      }
      if (style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0) continue;
      const oy = style.overflowY;
      const ox = style.overflowX;
      if (!/(auto|scroll|overlay)/.test(oy) && !/(auto|scroll|overlay)/.test(ox)) continue;
      if (node.clientWidth < 8 || node.clientHeight < 8 || !visible(node)) continue;
      const extraH = Math.max(0, node.scrollHeight - node.clientHeight);
      const extraW = p.vertical ? 0 : Math.max(0, node.scrollWidth - node.clientWidth);
      if (extraH < minExtra && extraW < minExtra) continue;
      const score = extraH * node.clientWidth + extraW * node.clientHeight;
      if (score > bestScore) {
        best = node;
        bestScore = score;
      }
    }
    return best;
  }

  // keepScroll picks the scroller without moving it (used by the CLI's grow engine).
  // anyWidth drops the policy's minWidthRatio, for a capture that lengthens
  // the pane in place and keeps the page around it.
  function find({ keepScroll = false, anyWidth = false } = {}) {
    const minWidthRatio = anyWidth ? 0 : p.minWidthRatio || 0;
    scrollGeneration += 1;
    el = null;
    orig = null;
    kind = null;
    const doc = globalThis.document;
    const vw = globalThis.innerWidth;
    const vh = globalThis.innerHeight;
    windowOrig = { x: globalThis.scrollX, y: globalThis.scrollY };
    const html = doc.documentElement;
    const body = doc.body;
    const overlay = findOverlay(doc, vw, vh);
    if (overlay) {
      const target = findScrollerWithin(overlay, 1);
      if (!target) return { kind: "modal", fits: true };
      el = target;
      kind = "modal";
      orig = { x: el.scrollLeft, y: el.scrollTop };
      if (!keepScroll) {
        el.scrollLeft = 0;
        el.scrollTop = 0;
      }
      const fits = el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth;
      return {
        kind: "modal",
        fits,
        scrollLeft: el.scrollLeft,
        scrollTop: el.scrollTop,
        scrollWidth: Math.max(el.scrollWidth, el.clientWidth),
        scrollHeight: Math.max(el.scrollHeight, el.clientHeight),
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        crop: cropRect(el),
      };
    }
    const pageScore =
      Math.max(0, Math.max(html.scrollHeight, body?.scrollHeight || 0) - vh) * vw +
      (p.vertical ? 0 : Math.max(0, Math.max(html.scrollWidth, body?.scrollWidth || 0) - vw) * vh);
    let best = null;
    let bestScore = pageScore;
    let nodes;
    try {
      nodes = doc.querySelectorAll("*");
    } catch {
      return null;
    }
    nodes.forEach((node) => {
      if (node === html || node === body) return;
      if (node.id === "longshot-capture-style") return;
      let style;
      try {
        style = globalThis.getComputedStyle(node);
      } catch {
        return;
      }
      const oy = style.overflowY;
      const ox = style.overflowX;
      if (!/(auto|scroll|overlay)/.test(oy) && !/(auto|scroll|overlay)/.test(ox)) return;
      if (node.clientWidth < 8 || node.clientHeight < 8 || !visible(node)) return;
      const score = scoreOf(
        {
          scrollWidth: node.scrollWidth,
          scrollHeight: node.scrollHeight,
          clientWidth: node.clientWidth,
          clientHeight: node.clientHeight,
        },
        vw,
        vh,
        minWidthRatio,
      );
      if (score > bestScore) {
        best = node;
        bestScore = score;
      }
    });
    if (!best) return null;
    el = best;
    kind = "pane";
    orig = { x: el.scrollLeft, y: el.scrollTop };
    if (!keepScroll) {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch {
        /* ignore */
      }
      el.scrollLeft = 0;
      el.scrollTop = 0;
    }
    return {
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
      crop: cropRect(el),
    };
  }

  function waitFrames(count) {
    return new Promise((resolve) => {
      const step = () => {
        if (count <= 0) resolve();
        else {
          count -= 1;
          globalThis.requestAnimationFrame(step);
        }
      };
      globalThis.requestAnimationFrame(step);
    });
  }

  async function scroll(x, y) {
    const generation = scrollGeneration;
    if (!el) return { x, y };
    const maxX = Math.max(0, el.scrollWidth - el.clientWidth);
    const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
    const tx = Math.min(Math.max(0, x), maxX);
    const ty = Math.min(Math.max(0, y), maxY);
    for (let i = 0; i < 6; i++) {
      el.scrollLeft = tx;
      el.scrollTop = ty;
      // When the scrollport itself is taller/wider than the browser, its
      // final strip is only reachable by scrolling the surrounding page.
      if (el.clientWidth > globalThis.innerWidth || el.clientHeight > globalThis.innerHeight) {
        const r = el.getBoundingClientRect();
        globalThis.scrollBy({
          left: el.clientWidth > globalThis.innerWidth ? r.left + el.clientLeft + Math.max(0, x - tx) : 0,
          top: el.clientHeight > globalThis.innerHeight ? r.top + el.clientTop + Math.max(0, y - ty) : 0,
          behavior: "instant",
        });
      }
      await waitFrames(2);
      if (generation !== scrollGeneration || !el) return { x: 0, y: 0 };
      if (Math.abs(el.scrollLeft - tx) < 1 && Math.abs(el.scrollTop - ty) < 1) break;
    }
    return { x: el.scrollLeft, y: el.scrollTop, crop: cropRect(el) };
  }

  function reset() {
    scrollGeneration += 1;
    restoreStyle?.();
    restoreStyle = null;
    if (el && orig) {
      el.scrollTo({ left: orig.x, top: orig.y, behavior: "instant" });
    }
    for (const [node, left, top] of ancestors) node.scrollTo({ left, top, behavior: "instant" });
    ancestors = [];
    if (windowOrig) {
      try {
        globalThis.scrollTo({ left: windowOrig.x, top: windowOrig.y, behavior: "instant" });
      } catch {
        globalThis.scrollTo(windowOrig.x, windowOrig.y);
      }
    }
    el = null;
    orig = null;
    windowOrig = null;
  }

  function active() {
    return Boolean(el);
  }

  // Pinned dashboard columns can resemble floating controls. The scrollport
  // and its ancestors must stay visible on every tile, even in a shadow tree.
  function containsActive(node) {
    for (let current = el; current; current = parentOf(current)) {
      if (current === node) return true;
    }
    return false;
  }

  function finish() {
    reset();
    restoreSnap?.();
    restoreSnap = null;
    panes = [];
  }

  function label(node) {
    const esc = globalThis.CSS?.escape || ((s) => String(s).replace(/[^\w-]/g, "\\$&"));
    let text = node.tagName.toLowerCase();
    // An id names the element on its own; classes are only a fallback.
    if (node.id) return `${text}#${esc(node.id)}`;
    const classes = typeof node.className === "string" ? node.className.trim().split(/\s+/).filter(Boolean) : [];
    for (const name of classes.slice(0, 2)) text += `.${esc(name)}`;
    return text;
  }

  // Describes the scroller chosen by the last find(), for result metadata.
  function describe() {
    if (!el) return null;
    return {
      kind: kind || "pane",
      element: label(el),
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
  }

  function metrics() {
    if (!el) return null;
    return {
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
    };
  }

  // Keep each list's index stable as it grows to fit. Two vertically stacked
  // panels can both be shorter than half the viewport.
  const tall = [];
  function trackTall() {
    inventory(true);
    panes.forEach((node) => {
      if (tall.includes(node) || !node.isConnected) return;
      if (!/(auto|scroll|overlay)/.test(globalThis.getComputedStyle(node).overflowY)) return;
      if (node.scrollHeight - node.clientHeight < p.minExtra) return;
      tall.push(node);
    });
    return tall.length;
  }

  // Hidden height of each tracked scroller, by index: 0 for the chosen pane
  // (measured on its own) and for one no longer in the page.
  function tallHidden() {
    return tall.map((node) => (node === el || !node.isConnected ? 0 : Math.max(0, node.scrollHeight - node.clientHeight)));
  }

  // Widest content cut off at the side by a visible sideways scroller at least
  // half the window wide (a wide table in a pane). Grow keeps the width, so it
  // warns about these as it does about the document and the pane.
  function wideHidden() {
    const doc = globalThis.document;
    const vw = globalThis.innerWidth;
    let most = 0;
    let nodes;
    try {
      nodes = doc.querySelectorAll("*");
    } catch {
      return 0;
    }
    nodes.forEach((node) => {
      if (node === doc.documentElement || node === doc.body || node.id === "longshot-capture-style") return;
      const extra = node.scrollWidth - node.clientWidth;
      if (extra < p.minExtra || extra <= most || node.clientWidth < vw * 0.5) return;
      let style;
      try {
        style = globalThis.getComputedStyle(node);
      } catch {
        return;
      }
      if (!/(auto|scroll|overlay)/.test(style.overflowX) || !visible(node)) return;
      most = extra;
    });
    return most;
  }

  function tallLabel(index) {
    return tall[index] ? label(tall[index]) : null;
  }

  globalThis.__longshotOverflow = { find, scroll, reset, active, describe, metrics, trackTall, tallHidden, tallLabel, wideHidden,
    plan, activate, inventory, measurePane, containsActive, finish };
}
