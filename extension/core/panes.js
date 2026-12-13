import { runTiledCapture } from "./capture.js";

// One follow-up pass, only for small panels which finished successfully
// before a sibling's capture revealed new rows. Never chase a live feed.
const MAX_REFRESH_TILES = 16;

// Preserve the user's viewport for ambiguous dashboards. Explicit requests can
// follow small lists too, but never paste two overlapping surfaces together.
function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function selectPanes(plan, mode) {
  const { panes, primary, selected, modal } = plan;
  if (mode === "preserve" || plan.fits) return [];
  if (mode === "selected") {
    const item = panes[selected];
    if (!item || item.obscured) throw new Error("Select a visible scrolling panel.");
    return [item];
  }
  if (modal) return primary < 0 ? [] : [panes[primary]];
  const candidates = panes.filter((pane) => !pane.nested && !pane.obscured);
  if (mode === "auto") {
    const significant = candidates.filter((p) => p.scrollHeight - p.clientHeight >= 50 || p.scrollWidth - p.clientWidth >= 50);
    return primary < 0 || significant.length > 1 ? [] : [panes[primary]];
  }
  const targets = [];
  for (const candidate of candidates) {
    if (!targets.some((p) => intersects(p, candidate))) targets.push(candidate);
  }
  return targets;
}

// Results always use original CSS pixels, independently of export scale or DPR.
export function paneCoverage(pane, width, height, reason) {
  const { element, x, y, clientWidth, clientHeight, scrollWidth, scrollHeight } = pane;
  const capturedWidth = Math.max(0, Math.min(scrollWidth, width));
  const capturedHeight = Math.max(0, Math.min(scrollHeight, height));
  const hiddenX = scrollWidth - capturedWidth;
  const hiddenY = scrollHeight - capturedHeight;
  const complete = !reason && !hiddenX && !hiddenY;
  return {
    element, x, y, clientWidth, clientHeight, scrollWidth, scrollHeight,
    capturedWidth, capturedHeight, hiddenX, hiddenY, complete,
    reason: reason || (complete ? "complete" : "clipped"),
  };
}

export function visibleCoverage(pane) {
  return pane.connected === false
    ? paneCoverage(pane, 0, 0, "removed")
    : paneCoverage(pane, pane.w, pane.h);
}

function footerRects(reply, crop) {
  if (!crop) return reply;
  const bottomRects = (reply?.bottomRects || []).map((r) => {
    const x = Math.max(0, r.x - crop.x);
    const y = Math.max(0, r.y - crop.y);
    return { x, y, w: Math.min(crop.w, r.x + r.w - crop.x) - x,
      h: Math.min(crop.h, r.y + r.h - crop.y) - y };
  }).filter((r) => r.w > 0 && r.h > 0);
  return { bottomRects };
}

// Adapters supply only browser operations. All layers are captured before
// sizing the result, because feeds may grow while scrolling.
export async function captureLayout({ dim, plan, mode, keepFrame, expandHint, activate, measure, scroll, hideChrome,
  restore, captureTile, delay, onProgress, inventory }) {
  const targets = selectPanes(plan, mode);
  const main = targets.find((p) => p.index === plan.primary) || targets[0];
  const cropOnly = main && !keepFrame && mode === "auto" && !plan.modal;
  const warnings = [];
  const captures = new Map();
  const render = async (pane, index, maxAttempts) => {
    const initial = pane ? await activate(pane.index, plan.modal) : dim;
    if (!initial || initial.detached) throw new Error("A scrolling panel was removed during capture. Try again after the page settles.");
    let anchor = initial.crop ?? null;
    const result = await runTiledCapture({
      mode: !pane && plan.modal ? "visible" : "full",
      dim: initial,
      delay,
      maxAttempts,
      scroll,
      measure: async () => {
        const current = await measure();
        if (!current || current.detached) throw new Error("The capture area was removed while scrolling.");
        anchor = current.crop ?? null;
        return current;
      },
      hideChrome: async (opts) => footerRects(await hideChrome({ ...opts, anchor, barsOnly: Boolean(plan.modal) }), anchor),
      reset: restore,
      captureTile: () => captureTile(anchor),
      onProgress: (step) => {
        if (maxAttempts != null) {
          onProgress?.({ ...step, text: `Updating panel ${index + 1} · ${step.text}` });
        } else if (pane && targets.length > 1) {
          onProgress?.({ ...step, text: `Panel ${index + 1} of ${targets.length} · ${step.text}` });
        } else onProgress?.(step);
      },
    });
    for (const message of result.warnings) warnings.push(pane ? pane.element + " — " + message : message);
    if (pane) {
      captures.set(pane.index, result);
      if (!cropOnly) {
        result.crop = plan.modal ? { x: pane.x, y: pane.y, w: pane.w, h: pane.h } : pane.frame;
      }
    }
    return result;
  };
  const base = cropOnly ? null : await render(null, 0);
  for (let i = 0; i < targets.length; i++) await render(targets[i], i);

  let finalPanes = await inventory();
  let budget = MAX_REFRESH_TILES;
  if (targets.length > 1) {
    for (const [i, pane] of targets.entries()) {
      const current = finalPanes[pane.index];
      const previous = captures.get(pane.index);
      if (!previous.complete || !current?.connected || !current.w || !current.h) continue;
      if (current.scrollHeight <= previous.dim.scrollHeight && current.scrollWidth <= previous.dim.scrollWidth) continue;
      const count = Math.ceil(current.scrollHeight / current.h) * Math.ceil(current.scrollWidth / current.w);
      if (count > budget) continue;
      // Replace the entire panel. An update may have prepended new rows.
      const replacement = await render(pane, i, budget);
      budget -= replacement.attempts;
    }
    if (budget < MAX_REFRESH_TILES) finalPanes = await inventory();
  }
  const layers = [...captures.values()];
  if (base) layers.unshift(base);
  const tiles = layers.reduce((sum, layer) => sum + layer.tiles, 0);
  const panes = plan.panes.map((pane, index) => {
    const result = captures.get(index);
    const final = finalPanes[index];
    const current = { ...pane,
      scrollHeight: Math.max(result?.dim.scrollHeight ?? 0, final?.scrollHeight ?? pane.scrollHeight),
      scrollWidth: Math.max(result?.dim.scrollWidth ?? 0, final?.scrollWidth ?? pane.scrollWidth) };
    if (final?.connected === false) return paneCoverage(current, 0, 0, "removed");
    if (result) {
      const coverage = paneCoverage(current, result.capturedWidth, result.capturedHeight, result.complete ? null : "incomplete");
      if (result.gap) coverage.firstGap = result.gap;
      return coverage;
    }
    const reason = pane.obscured ? "obscured" : mode === "preserve" ? "preserved"
      : mode === "selected" ? "not-selected" : pane.nested ? "nested" : mode === "all" ? "overlapping" : "preserved";
    return paneCoverage(current, cropOnly ? 0 : pane.w, cropOnly ? 0 : pane.h, reason);
  });
  // New scrollports may appear while another list is loading. They were
  // absent from the original frame, so their pixels cannot be verified.
  for (const pane of finalPanes.slice(plan.panes.length)) {
    panes.push(paneCoverage(pane, 0, 0, "appeared"));
  }
  const missed = panes.filter((p, i) => !p.complete && (captures.has(i) ||
    (!plan.modal && (mode === "all" || mode === "auto"))));
  if (missed.length && !warnings.length) {
    if (!main && mode === "auto") {
      warnings.push("Some scrolling panels have hidden content. " + (expandHint || "Choose Expand all panes to include it."));
    } else {
      for (const p of missed) {
        warnings.push(p.reason === "appeared"
          ? `${p.element} started scrolling during capture. Try again once the page settles.`
          : `${p.element} (${p.reason}) left ${p.hiddenY}px vertically and ${p.hiddenX}px horizontally uncaptured.`);
      }
    }
  }
  const captured = main && captures.get(main.index);
  const scroller = main
    ? { kind: plan.modal ? "modal" : "pane", element: main.element, scrollHeight: captured.dim.scrollHeight, clientHeight: main.clientHeight }
    : plan.modal ? { kind: "modal", element: "dialog", scrollHeight: dim.viewportHeight, clientHeight: dim.viewportHeight }
    : { kind: "document", element: "html", scrollHeight: layers[0].dim.scrollHeight, clientHeight: dim.viewportHeight };
  return { layers, modal: plan.modal, tiles, panes, scroller, warnings, complete: warnings.length === 0 };
}
