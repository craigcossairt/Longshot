import { tileOffsets } from "./measure.js";

export const CAPTURE_DELAYS = {
  pre: 120,
  afterScroll: 180,
  afterHide: 80,
  atEnd: 180,
};

// Bound follow-up work on infinite feeds, repeatedly changing layouts and
// unreachable scroll positions. Only optional panel refreshes give the
// original grid an explicit limit.
const MAX_REPLANS = 16;
const MAX_EXTRA_TILES = 64;
const MAX_REPAIRS = 12;

// Coverage can only decrease at a tile's bottom edge. At each such row, merge
// the visible horizontal intervals. Independent x/y maxima miss internal holes.
function firstGap(frames, width, height) {
  const rows = new Set([0, ...frames.map((f) => f.y + f.height)]);
  const byX = [...frames].sort((a, b) => a.x - b.x);
  for (const y of [...rows].sort((a, b) => a - b)) {
    if (y >= height) break;
    let x = 0;
    for (const f of byX) {
      if (f.y > y || f.y + f.height <= y) continue;
      if (f.x > x) break;
      x = Math.max(x, f.x + f.width);
      if (x >= width) break;
    }
    if (x < width) return { x, y };
  }
  return null;
}

function tileCount(size) {
  return Math.ceil(size.scrollWidth / size.viewportWidth) * Math.ceil(size.scrollHeight / size.viewportHeight);
}

// For a partial capture, the image extent includes any unreachable bands.
// Count each covered coordinate once even when the last two tiles overlap.
function coveredSpan(frames, origin, length, extent) {
  let covered = 0, end = 0;
  for (const frame of [...frames].sort((a, b) => a[origin] - b[origin])) {
    const next = Math.min(extent, frame[origin] + frame[length]);
    covered += Math.max(0, next - Math.max(end, frame[origin]));
    end = Math.max(end, next);
  }
  return covered;
}

export async function runTiledCapture({
  mode,
  dim,
  scroll,
  measure,
  hideChrome,
  reset,
  captureTile,
  delay,
  delays = CAPTURE_DELAYS,
  maxAttempts = Infinity,
  onProgress,
}) {
  const orig = { x: dim.scrollX, y: dim.scrollY };
  const size = { ...dim };
  const frames = [];
  const warnings = [];
  const limit = Math.min(maxAttempts, tileCount(size) + MAX_EXTRA_TILES);
  let replans = 0;
  let index = 0;
  let stopped = false;

  // A panel's frame can overlap its content by a pixel or two. Spread
  // existing overlap over the joins without adding any screenshot calls.
  function inset(full, view) {
    if (!dim.crop || !measure || full <= view) return 0;
    const joins = Math.ceil(full / view) - 1;
    const spare = (joins + 1) * view - full;
    return Math.min(2, Math.floor(spare / (2 * joins)));
  }

  function progress(total) {
    index++;
    onProgress?.({
      index, total, phase: "capture",
      text: total > 1 ? `Capturing ${index} of ${total}` : "Capturing",
    });
  }

  function refresh(now, width, height) {
    if (measure && !now) throw new Error("Could not measure the active scroller");
    if (!(width > 0 && height > 0)) throw new Error("The capture area is no longer visible");
    const w = now?.scrollWidth ?? size.scrollWidth;
    const h = now?.scrollHeight ?? size.scrollHeight;
    // An ancestor can clip a pane. Use the smallest visible crop as the
    // step, keeping each frame's true dimensions for coverage.
    const vw = Math.min(size.viewportWidth, width);
    const vh = Math.min(size.viewportHeight, height);
    if (vw === size.viewportWidth && vh === size.viewportHeight &&
        w === size.scrollWidth && h === size.scrollHeight) return false;
    if (++replans > MAX_REPLANS) stopped = true;
    if (h !== size.scrollHeight && !stopped) {
      // A footer can cross multiple columns. Discard the entire old footer
      // row, including its pixels, so it can't stamp over newly loaded rows.
      for (let i = frames.length - 1; i >= 0; i--) {
        const f = frames[i];
        if (f.footer || f.y + f.height >= h) frames.splice(i, 1);
      }
    }
    Object.assign(size, { scrollWidth: w, scrollHeight: h, viewportWidth: vw, viewportHeight: vh });
    return true;
  }

  async function capture(x, y, plannedBottom) {
    const pos = await scroll(x, y);
    await delay(delays.afterScroll);
    const now = await measure?.();
    const width = now?.viewportWidth ?? pos?.crop?.w ?? size.viewportWidth;
    const height = now?.viewportHeight ?? pos?.crop?.h ?? size.viewportHeight;
    const changed = refresh(now, width, height);
    const ax = Math.round(now?.scrollX ?? pos?.x ?? x);
    const ay = Math.round(now?.scrollY ?? pos?.y ?? y);
    const measured = Boolean(now || pos?.crop);
    const footer = measured ? ay + height >= size.scrollHeight : plannedBottom;
    // With a measured viewport, an earlier scroll may already have landed
    // here. Without one, preserve the final planned frame even when clamped.
    if ((measured || !footer) && frames.some((f) => f.x === ax && f.y === ay &&
        f.width === width && f.height === height)) return changed;

    let preserved;
    if (tileCount(size) > 1 || index > 1) {
      preserved = await hideChrome({ top: (measured ? ay : y) !== 0, bottom: !footer });
      await delay(delays.afterHide);
    }
    const dataUrl = await captureTile();
    const shot = { x: ax, y: ay, dataUrl };
    if (measured) Object.assign(shot, { width, height });
    if (preserved?.bottomRects?.length) shot.bottomRects = preserved.bottomRects;
    frames.push({ x: ax, y: ay, width, height, footer, shot });

    // The browser may pace screenshot requests. A tile taken while its pane
    // moved has no reliable origin, so let the coverage pass retry that area.
    if (measure && !stopped) {
      if (footer && ax + width >= size.scrollWidth && delays.atEnd) await delay(delays.atEnd);
      const after = await measure();
      if (Math.round(after?.scrollX ?? ax) !== ax || Math.round(after?.scrollY ?? ay) !== ay ||
          after?.crop?.x !== now.crop?.x || after?.crop?.y !== now.crop?.y ||
          (after?.viewportWidth ?? width) !== width || (after?.viewportHeight ?? height) !== height) {
        frames.pop();
      }
      // This also catches a final lazy append on an initially one-screen page.
      if (refresh(after, after?.viewportWidth ?? width, after?.viewportHeight ?? height)) return true;
    }
    return changed;
  }

  try {
    await delay(delays.pre);
    if (mode === "visible") {
      progress(1);
      const dataUrl = await captureTile();
      return {
        shots: [{ x: 0, y: 0, dataUrl }], dim, fullW: dim.viewportWidth, fullH: dim.viewportHeight,
        tiles: 1, warnings, complete: true,
      };
    }

    let repairs = 0;
    let previousGap;
    plan: while (!stopped) {
      const total = tileCount(size);
      const dx = inset(size.scrollWidth, size.viewportWidth);
      const dy = inset(size.scrollHeight, size.viewportHeight);
      for (const y of tileOffsets(size.scrollHeight, size.viewportHeight, 2 * dy)) {
        for (const x of tileOffsets(size.scrollWidth, size.viewportWidth, 2 * dx)) {
          if (replans && frames.some((f) => f.x === x && f.y === y)) continue;
          if (index >= limit) {
            stopped = true;
            break plan;
          }
          progress(Math.max(index + 1, total));
          if (await capture(x, y, y + size.viewportHeight >= size.scrollHeight)) continue plan;
          if (stopped) break plan;
        }
      }
      // Retry once at the missing origin, then aim half a viewport earlier
      // in case the page keeps snapping or jumping past it.
      while (measure && repairs < MAX_REPAIRS) {
        const gap = firstGap(frames, size.scrollWidth, size.scrollHeight);
        if (!gap) break;
        if (index >= limit) {
          stopped = true;
          break;
        }
        const same = previousGap?.x === gap.x && previousGap?.y === gap.y;
        if (same && previousGap.retried) break;
        previousGap = { ...gap, retried: same };
        repairs++;
        const target = (v, full, view) => Math.max(0, Math.min(full - view, v - (same ? Math.floor(view / 2) : 0)));
        progress(index + 1);
        if (await capture(target(gap.x, size.scrollWidth, size.viewportWidth),
          target(gap.y, size.scrollHeight, size.viewportHeight), false)) continue plan;
        if (stopped) break;
      }
      break;
    }
  } finally {
    try {
      await reset(orig);
    } catch {
      /* tab closed */
    }
  }
  if (!frames.length) throw new Error("Capture produced no frames");

  // Clamp the canvas to the actual frames. A partial capture still records
  // the requested dimensions so the caller can explain any missing pixels.
  let fullW = 0;
  let fullH = 0;
  for (const frame of frames) {
    fullW = Math.max(fullW, frame.x + frame.width);
    fullH = Math.max(fullH, frame.y + frame.height);
  }
  fullW = Math.min(size.scrollWidth, fullW);
  fullH = Math.min(size.scrollHeight, fullH);
  if (stopped) warnings.push("Tiled capture stopped because the page kept changing or exceeded the additional tile limit.");
  if (fullW < size.scrollWidth) warnings.push(`Tiled capture left ${size.scrollWidth - fullW}px hidden to the right.`);
  if (fullH < size.scrollHeight) warnings.push(`Tiled capture left ${size.scrollHeight - fullH}px hidden below.`);
  const gap = firstGap(frames, fullW, fullH);
  if (gap) warnings.push(`Tiled capture could not reach content at x=${gap.x}, y=${gap.y}.`);
  const dx = inset(fullW, size.viewportWidth);
  const dy = inset(fullH, size.viewportHeight);
  if ((dx || dy) && !warnings.length) {
    // Verify actual landings before trimming. A snapped or resized tile can
    // need every pixel even when the planned grid had overlap to spare.
    const clipped = frames.map(({ x, y, width, height }) => ({
      x, y, width: x + width < fullW ? width - dx : width, height: y + height < fullH ? height - dy : height,
    }));
    if (!firstGap(clipped, fullW, fullH)) {
      frames.forEach((f, i) => {
        if (clipped[i].width !== f.width || clipped[i].height !== f.height) f.shot.clip = clipped[i];
      });
    }
  }
  const shots = frames.map((f) => f.shot);
  const capturedWidth = gap ? coveredSpan(frames, "x", "width", fullW) : fullW;
  const capturedHeight = gap ? coveredSpan(frames, "y", "height", fullH) : fullH;
  return { shots, dim: size, fullW, fullH, capturedWidth, capturedHeight, gap,
    tiles: shots.length, attempts: index, warnings, complete: warnings.length === 0 };
}
