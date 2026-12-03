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

  function cropRect(target) {
    const r = target.getBoundingClientRect();
    const x = Math.max(0, r.left + target.clientLeft);
    const y = Math.max(0, r.top + target.clientTop);
    const right = Math.min(globalThis.innerWidth, r.left + target.clientLeft + target.clientWidth);
    const bottom = Math.min(globalThis.innerHeight, r.top + target.clientTop + target.clientHeight);
    return {
      x: Math.round(x),
      y: Math.round(y),
      w: Math.max(1, Math.round(right - x)),
      h: Math.max(1, Math.round(bottom - y)),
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
    for (let current = node; current; current = current.parentElement) {
      const style = globalThis.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0) return false;
    }
    return true;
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
      await waitFrames(2);
      if (generation !== scrollGeneration || !el) return { x: 0, y: 0 };
      if (Math.abs(el.scrollLeft - tx) < 1 && Math.abs(el.scrollTop - ty) < 1) break;
    }
    return { x: el.scrollLeft, y: el.scrollTop, crop: cropRect(el) };
  }

  function reset() {
    scrollGeneration += 1;
    if (el && orig) {
      el.scrollLeft = orig.x;
      el.scrollTop = orig.y;
    }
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

  // Page-sized scrollers besides the chosen one: visible, scrolling vertically,
  // at least half the window tall and hiding p.minExtra or more. Engine grow
  // grows until none of them hides anything. trackTall() adds any not yet
  // listed and keeps earlier ones, so each keeps its index.
  const tall = [];
  function trackTall() {
    const doc = globalThis.document;
    const vh = globalThis.innerHeight;
    let nodes;
    try {
      nodes = doc.querySelectorAll("*");
    } catch {
      return tall.length;
    }
    nodes.forEach((node) => {
      if (node === doc.documentElement || node === doc.body || node.id === "longshot-capture-style" || tall.includes(node)) return;
      let style;
      try {
        style = globalThis.getComputedStyle(node);
      } catch {
        return;
      }
      if (!/(auto|scroll|overlay)/.test(style.overflowY)) return;
      if (node.clientWidth < 8 || node.clientHeight < vh * 0.5 || !visible(node)) return;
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

  globalThis.__longshotOverflow = { find, scroll, reset, active, describe, metrics, trackTall, tallHidden, tallLabel, wideHidden };
}
