export const EFFECTS_POLICY = {
  // Bars up to this height are repeating chrome; suppress.js handles them.
  barMaxHeight: 180,
  sidebarHeightRatio: 0.7,
  sidebarWidthRatio: 0.45,
  edgePx: 8,
  // Scroll positions sampled per viewport while looking ahead of a tile:
  // enough to notice an effect, then enough to follow one.
  idleSteps: 2,
  steps: 4,
  // Stop looking ahead on a page that paints slowly. The next tile resumes.
  maxLookaheadMs: 1500,
  maxElements: 12000,
};

/**
 * Scroll-linked pages draw differently at every scroll position, so two tiles
 * can disagree about the same heading and a pinned picture can land twice.
 * This settles the page before tiles are taken:
 *
 * - prepare() puts large sticky content back in the flow, so it appears once,
 *   and closes the blank distance that only existed to hold it in place.
 * - lookahead(x, y) scrolls one viewport past a tile, recording the look of
 *   each element where it sits nearest the middle of the screen.
 * - settle() runs once the page is back at y. It freezes elements in that
 *   look, but only those which depend on scroll position alone: they must look
 *   the same on both visits to y, and on both visits to the position that
 *   look came from. Reveals, carousels and transitions do not.
 *
 * Serializable page installer. Must not close over module bindings — Chrome
 * executeScript and Playwright page.evaluate drop closures.
 */
export function installScrollEffects(policy) {
  if (globalThis.__longshotEffects) return;
  const p = policy;
  const ATTR = "data-longshot-settled";
  const PROPS = ["transform", "translate", "scale", "rotate", "opacity", "clip-path", "filter"];
  const restores = [];
  let records = new Map();
  let frozen = new Map();
  let sheet = null;
  let cursor = -1;
  let moving = false;
  let generation = 0;

  const frames = (count) => new Promise((resolve) => {
    const step = () => (count-- > 0 ? requestAnimationFrame(step) : resolve());
    step();
  });
  const root = () => document.scrollingElement || document.documentElement;
  const maxScroll = () => Math.max(0, root().scrollHeight - innerHeight);
  const jump = (x, y) => window.scrollTo({ left: x, top: y, behavior: "instant" });

  function override(el, values) {
    const styled = el.hasAttribute("style");
    const prev = Object.keys(values).map((key) => [key, el.style.getPropertyValue(key), el.style.getPropertyPriority(key)]);
    for (const [key, value] of Object.entries(values)) el.style.setProperty(key, value, "important");
    return () => {
      for (const [key, value, priority] of prev) {
        if (value) el.style.setProperty(key, value, priority);
        else el.style.removeProperty(key);
      }
      // Reading the attribute first makes Chrome write it out, so it can go.
      if (!styled && !el.getAttribute("style")) el.removeAttribute("style");
    };
  }

  function scrollsInside(el) {
    for (let at = el.parentElement; at && at !== document.body && at !== document.documentElement; at = at.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(at);
      if (/auto|scroll|hidden|overlay/.test(overflowX + overflowY)) return true;
    }
    return false;
  }

  // The distance left below a pinned element, when nothing else occupies it.
  function emptyRun(el, parent) {
    const bottom = el.getBoundingClientRect().bottom;
    let end = parent.getBoundingClientRect().bottom;
    for (let at = parent; at && at !== document.body; at = at.parentElement) {
      const next = at.nextElementSibling;
      const rect = next?.getBoundingClientRect();
      // A following section may be drawn over the pinned one on purpose.
      if (rect?.height) {
        end = Math.min(end, rect.top);
        break;
      }
    }
    for (const other of parent.querySelectorAll("*")) {
      if (el.contains(other)) continue;
      const rect = other.getBoundingClientRect();
      if (rect.height && rect.width && rect.bottom > bottom + 1 && !other.contains(el)) return 0;
    }
    for (const node of parent.childNodes) {
      if (node.nodeType === 3 && node.data.trim()) return 0;
    }
    return end - bottom;
  }

  function closeRun(el) {
    const parent = el.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement) return;
    const run = emptyRun(el, parent);
    // Longer runs usually tell a story that changes while it is pinned.
    if (run < 2 || run >= innerHeight) return;
    const before = root().scrollHeight;
    const top = el.getBoundingClientRect().top - parent.getBoundingClientRect().top;
    const undo = override(parent, {
      "box-sizing": "border-box",
      height: `${parent.getBoundingClientRect().height - run}px`,
      "min-height": "0",
    });
    const moved = el.getBoundingClientRect().top - parent.getBoundingClientRect().top;
    if (Math.abs(before - root().scrollHeight - run) > 2 || Math.abs(moved - top) > 1) undo();
    else restores.push(undo);
  }

  function prepare() {
    if (root().scrollHeight <= innerHeight + 1) return;
    const nodes = document.body?.querySelectorAll("*") ?? [];
    if (nodes.length > p.maxElements) return;
    const pinned = [];
    for (const el of nodes) {
      const style = getComputedStyle(el);
      if (style.position !== "sticky" || (style.top === "auto" && style.bottom === "auto") ||
          style.left !== "auto" || style.right !== "auto") continue;
      const rect = el.getBoundingClientRect();
      if (rect.height < p.barMaxHeight || !rect.width) continue;
      const sidebar = rect.height >= innerHeight * p.sidebarHeightRatio && rect.width <= innerWidth * p.sidebarWidthRatio &&
        (rect.left <= p.edgePx || rect.right >= innerWidth - p.edgePx);
      if (sidebar || scrollsInside(el)) continue;
      pinned.push(el);
    }
    for (const el of pinned) {
      restores.push(override(el, { position: "relative", top: "auto", bottom: "auto" }));
    }
    for (const el of pinned) closeRun(el);
  }

  function look(el, style) {
    const values = {};
    for (const key of PROPS) values[key] = style.getPropertyValue(key);
    for (const key of el.style) {
      if (key.startsWith("--")) values[key] = el.style.getPropertyValue(key);
    }
    return values;
  }

  // Compare numbers loosely: a repeat visit can differ by a rounding step.
  function alike(a, b) {
    if (a === b) return true;
    if (a == null || b == null) return false;
    const number = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;
    if (a.replace(number, "#") !== b.replace(number, "#")) return false;
    const other = b.match(number) ?? [];
    return (a.match(number) ?? []).every((n, i) => Math.abs(n - other[i]) <= 0.01 + Math.abs(n) * 0.001);
  }

  // Elements on or near the screen which something other than time may move.
  function visible(callback) {
    const nodes = document.body?.querySelectorAll("*") ?? [];
    if (nodes.length > p.maxElements) return;
    const busy = new Set();
    for (const animation of document.getAnimations()) {
      // A transition chases the value its scroll position asked for. Go
      // straight there, with the usual events, as Playwright does.
      if (animation instanceof CSSTransition) {
        try {
          animation.finish();
          continue;
        } catch {
          /* no finite end */
        }
      }
      if (animation.timeline === document.timeline && animation.playState === "running" && !animation.effect?.pseudoElement) {
        busy.add(animation.effect?.target);
      }
    }
    const skipped = new Set();
    for (const el of nodes) {
      if (skipped.has(el.parentElement)) {
        skipped.add(el);
        continue;
      }
      const rect = el.getBoundingClientRect();
      const near = rect.bottom > -innerHeight / 2 && rect.top < innerHeight * 1.5 && (rect.width || rect.height);
      if (!near || !el.style) continue;
      const style = getComputedStyle(el);
      if (style.position === "fixed" || style.position === "sticky") skipped.add(el);
      else if (!busy.has(el) && !frozen.has(el)) callback(el, rect, style);
    }
  }

  const same = (a, b) => Object.keys({ ...a, ...b }).every((key) => alike(a[key], b[key]));

  function sample(y) {
    visible((el, rect, style) => {
      const values = look(el, style);
      const tall = rect.height > innerHeight;
      // Anything taller than the screen is at its best once it fills it.
      const distance = tall ? Math.max(0, rect.top, innerHeight - rect.bottom)
        : Math.abs(rect.top + rect.height / 2 - innerHeight / 2);
      const record = records.get(el);
      const earlier = record?.at.get(y);
      // A different look at the same position was not the scroll's doing.
      // Forget what came before it.
      if (!record || (earlier && !same(earlier, values))) {
        records.set(el, { last: values, varied: new Set(), at: new Map([[y, values]]), best: values, bestY: y, confirmed: false, distance });
        return;
      }
      for (const key of new Set([...Object.keys(values), ...Object.keys(record.last)])) {
        if (values[key] === record.last[key]) continue;
        record.varied.add(key);
        moving = true;
      }
      record.last = values;
      record.at.set(y, values);
      if (distance < record.distance - 0.5) Object.assign(record, { best: values, bestY: y, confirmed: false, distance });
    });
  }

  async function lookahead(x, y) {
    if (maxScroll() < 1) return;
    const run = generation;
    await survey(x, y);
    if (run === generation) await confirm(x);
  }

  // On the way back, look again where each element was at its best. One that
  // was only waiting to be revealed looks different now, and is left alone.
  async function confirm(x) {
    const run = generation;
    const stops = new Set();
    for (const record of records.values()) if (record.varied.size && !record.confirmed) stops.add(record.bestY);
    for (const at of [...stops].sort((a, b) => b - a)) {
      jump(x, at);
      await frames(2);
      if (run !== generation) return;
      visible((el, rect, style) => {
        const record = records.get(el);
        if (!record?.varied.size || record.confirmed || record.bestY !== at) return;
        if (same(record.best, look(el, style))) record.confirmed = true;
        else records.delete(el);
      });
    }
  }

  async function survey(x, y) {
    const run = generation;
    const started = performance.now();
    const end = Math.min(maxScroll(), y + innerHeight);
    const wasMoving = moving;
    const step = Math.max(1, Math.round(innerHeight / (moving ? p.steps : p.idleSteps)));
    let at = cursor < 0 || cursor < y - innerHeight ? Math.min(y, end) : Math.min(end, cursor + step);
    if (cursor < 0) {
      // Pages repaint on scroll events. Make sure the first sample gets one,
      // since prepare() may have moved everything below a pinned section.
      jump(x, at > 0 ? at - 1 : 1);
      await frames(2);
      if (run !== generation) return;
    }
    while (at > cursor || cursor < 0) {
      jump(x, at);
      await frames(2);
      if (run !== generation) return;
      cursor = Math.round(scrollY);
      sample(cursor);
      if (at >= end || performance.now() - started > p.maxLookaheadMs) break;
      at = Math.min(end, at + step);
      // Land exactly on tile origins, so settle() can compare both visits.
      if (cursor < y && at > y) at = y;
    }
    // First sign of an effect: go over this stretch again in finer steps.
    if (moving && !wasMoving) {
      cursor = -1;
      await survey(x, y);
    }
  }

  function freeze(el, values) {
    if (!sheet) {
      // Page security policies do not apply to constructed stylesheets.
      sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    const id = String(frozen.size + 1);
    frozen.set(el, id);
    el.setAttribute(ATTR, id);
    const rule = sheet.cssRules[sheet.insertRule(`[${ATTR}="${id}"]${`[${ATTR}]`.repeat(6)} {}`, sheet.cssRules.length)];
    for (const [key, value] of values) rule.style.setProperty(key, value, "important");
    rule.style.setProperty("transition", "none", "important");
  }

  function settle() {
    const y = Math.round(scrollY);
    const ready = [];
    visible((el, rect, style) => {
      const record = records.get(el);
      const first = record?.at.get(y);
      if (!record?.varied.size || !first) return;
      if (!same(first, look(el, style))) {
        records.delete(el);
        return;
      }
      if (!record.confirmed || rect.bottom <= 0 || rect.top >= innerHeight) return;
      ready.push([el, [...record.varied].filter((key) => record.best[key] != null).map((key) => [key, record.best[key]])]);
    });
    for (const [el, values] of ready) {
      freeze(el, values);
      records.delete(el);
    }
    // Only positions at or past this tile are visited again.
    for (const [el, record] of records) {
      for (const at of record.at.keys()) if (at < y) record.at.delete(at);
      if (!el.isConnected) records.delete(el);
    }
  }

  function reset() {
    generation += 1;
    for (const [el, id] of frozen) if (el.getAttribute(ATTR) === id) el.removeAttribute(ATTR);
    if (sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    sheet = null;
    frozen = new Map();
    records = new Map();
    cursor = -1;
    moving = false;
    while (restores.length) restores.pop()();
  }

  globalThis.__longshotEffects = { prepare, lookahead, settle, reset };
}
