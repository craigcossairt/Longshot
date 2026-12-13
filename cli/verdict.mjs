import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

export const REGION_GRID = 8;
export const REGION_TOLERANCE = 0.05;

export function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function verdictPath(imagePath) {
  const dot = imagePath.lastIndexOf(".");
  const slash = Math.max(imagePath.lastIndexOf("/"), imagePath.lastIndexOf("\\"));
  if (dot > slash + 1) return `${imagePath.slice(0, dot)}.verdict.json`;
  return `${imagePath}.verdict.json`;
}

export function buildVerdict({
  path,
  width,
  height,
  format,
  bytes,
  engine,
  tiles,
  url,
  finalUrl,
  scroller,
  complete = true,
  panes = [],
  warnings = [],
  sha256: hash,
  regions,
}) {
  return {
    path,
    width,
    height,
    format,
    bytes,
    engine,
    tiles,
    url,
    finalUrl: finalUrl ?? url,
    scroller: scroller ?? null,
    complete,
    panes,
    warnings,
    sha256: hash,
    grid: REGION_GRID,
    regions: regions || [],
  };
}

export const SCROLLER_KINDS = new Set(["document", "pane", "modal"]);

function validScroller(value) {
  if (value === null) return true;
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    SCROLLER_KINDS.has(value.kind) && typeof value.element === "string" &&
    Number.isFinite(value.scrollHeight) && Number.isFinite(value.clientHeight);
}

function describeScroller(value) {
  return value ? `${value.kind} ${value.element}` : "none";
}

const PANE_COVERAGE = ["element", "complete", "capturedWidth", "capturedHeight", "hiddenX", "hiddenY"];

function validPane(pane) {
  return pane && typeof pane.element === "string" && typeof pane.complete === "boolean" &&
    (pane.reason == null || typeof pane.reason === "string") &&
    Number.isFinite(pane.x) && Number.isFinite(pane.y) &&
    ["clientWidth", "clientHeight", "scrollWidth", "scrollHeight", "capturedWidth", "capturedHeight", "hiddenX", "hiddenY"]
      .every((key) => Number.isFinite(pane[key]) && pane[key] >= 0);
}

export function compareVerdict(current, baseline, options = {}) {
  const { strict = false, threshold = REGION_TOLERANCE } = options;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new RangeError("threshold must be between 0 and 1");
  if (typeof strict !== "boolean") throw new TypeError("strict must be a boolean");
  if (strict && options.threshold !== undefined) throw new TypeError("Use only one of strict or threshold");
  const reasons = [];
  const notes = [];
  // Baselines written before 1.6.0 have neither field. Compare what they do
  // have, and say plainly what could not be checked rather than pass silently.
  if (Object.hasOwn(baseline, "finalUrl")) {
    if (current.finalUrl !== baseline.finalUrl) {
      reasons.push(`finalUrl changed ("${baseline.finalUrl}" -> "${current.finalUrl}")`);
    }
  } else {
    notes.push("baseline has no finalUrl (written before 1.6.0); finalUrl not compared");
  }
  if (Object.hasOwn(baseline, "scroller")) {
    const a = current.scroller ?? null;
    const b = baseline.scroller ?? null;
    if ((a === null) !== (b === null) || (a && (a.kind !== b.kind || a.element !== b.element))) {
      reasons.push(`scroller changed (${describeScroller(b)} -> ${describeScroller(a)})`);
    }
  } else {
    notes.push("baseline has no scroller (written before 1.6.0); scroller not compared");
  }
  if (Object.hasOwn(baseline, "complete") && current.complete !== baseline.complete) {
    reasons.push(`capture completeness changed (${baseline.complete} -> ${current.complete})`);
  }
  if (baseline.panes) {
    const panes = current.panes || [];
    if (panes.length !== baseline.panes.length) {
      reasons.push(`pane count changed (${baseline.panes.length} -> ${panes.length})`);
    }
    baseline.panes.forEach((before, index) => {
      const after = panes[index];
      if (!after) return;
      const fields = PANE_COVERAGE.filter((key) => before[key] !== after[key]);
      if (fields.length) reasons.push(`pane ${index + 1} (${before.element}) changed: ${fields.join(", ")}`);
    });
  }
  for (const key of ["width", "height", "format", "engine"]) {
    if (current[key] !== baseline[key]) {
      reasons.push(`${key} changed (${baseline[key]} -> ${current[key]})`);
    }
  }
  if (current.tiles !== baseline.tiles) {
    reasons.push(`tiles changed (${baseline.tiles} -> ${current.tiles})`);
  }
  if (current.url && baseline.url && current.url !== baseline.url) {
    reasons.push(`url changed ("${baseline.url}" -> "${current.url}")`);
  }
  const a = current.regions || [];
  const b = baseline.regions || [];
  const changed = [];
  if (a.length && b.length && a.length === b.length) {
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) changed.push(i);
    }
    const ratio = changed.length / a.length;
    if (ratio > (strict ? 0 : threshold)) {
      const cols = Math.round(Math.sqrt(a.length)) || REGION_GRID;
      const where = changed
        .slice(0, 8)
        .map((i) => `r${Math.floor(i / cols)}c${i % cols}`)
        .join(", ");
      reasons.push(`${changed.length}/${a.length} regions changed (${where})`);
    }
  } else if (a.length !== b.length) {
    reasons.push(`region grid changed (${b.length} -> ${a.length})`);
  }
  if (strict) {
    if (!baseline.sha256 || !current.sha256) reasons.push("strict comparison needs both SHA-256 hashes");
    else if (baseline.sha256 !== current.sha256) reasons.push("file SHA-256 changed");
  }
  return { divergesFromBaseline: reasons.length > 0, reasons, notes, changedRegions: changed };
}

export function parseBaseline(rawText) {
  let baseline;
  try {
    baseline = JSON.parse(rawText);
  } catch {
    return { error: "baseline unreadable: invalid JSON" };
  }
  if (!baseline || typeof baseline !== "object" || Array.isArray(baseline) ||
      !Number.isInteger(baseline.width) || baseline.width <= 0 ||
      !Number.isInteger(baseline.height) || baseline.height <= 0 ||
      !Number.isInteger(baseline.tiles) || baseline.tiles <= 0 ||
      typeof baseline.format !== "string" || typeof baseline.engine !== "string" ||
      baseline.grid !== REGION_GRID || !Array.isArray(baseline.regions) ||
      baseline.regions.length !== REGION_GRID * REGION_GRID ||
      baseline.regions.some((region) => typeof region !== "string" || !region)) {
    return { error: "baseline unreadable: not a complete verdict object" };
  }
  if (Object.hasOwn(baseline, "scroller") && !validScroller(baseline.scroller)) {
    return { error: "baseline unreadable: scroller is malformed" };
  }
  if (Object.hasOwn(baseline, "finalUrl") && typeof baseline.finalUrl !== "string") {
    return { error: "baseline unreadable: finalUrl is malformed" };
  }
  if (Object.hasOwn(baseline, "complete") && typeof baseline.complete !== "boolean") {
    return { error: "baseline unreadable: complete is malformed" };
  }
  if (Object.hasOwn(baseline, "panes") && (!Array.isArray(baseline.panes) || !baseline.panes.every(validPane))) {
    return { error: "baseline unreadable: panes are malformed" };
  }
  if (Object.hasOwn(baseline, "warnings") &&
      (!Array.isArray(baseline.warnings) || baseline.warnings.some((warning) => typeof warning !== "string"))) {
    return { error: "baseline unreadable: warnings are malformed" };
  }
  return { baseline };
}

export function readBaselineFile(path) {
  if (!existsSync(path)) return { error: `baseline missing: ${path}` };
  try {
    return parseBaseline(readFileSync(path, "utf8"));
  } catch (error) {
    return { error: `baseline unreadable: ${error.message}` };
  }
}

export function compareToBaseline(current, rawText, options) {
  const parsed = parseBaseline(rawText);
  return parsed.error
    ? { divergesFromBaseline: true, reasons: [parsed.error] }
    : compareVerdict(current, parsed.baseline, options);
}

export function compareToBaselineFile(current, path, options) {
  const parsed = readBaselineFile(path);
  return parsed.error
    ? { divergesFromBaseline: true, reasons: [parsed.error] }
    : compareVerdict(current, parsed.baseline, options);
}

export function assertBaselineSafeOutput(imagePath, baselinePath) {
  if (!baselinePath) return;
  const canonical = (path) => {
    const resolved = existsSync(path) ? realpathSync(path) : resolve(path);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const baseline = canonical(baselinePath);
  const identity = (path) => {
    try { return statSync(path, { bigint: true }); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  };
  const baselineStat = identity(baselinePath);
  if ([imagePath, verdictPath(imagePath)].some((path) => {
    if (canonical(path) === baseline) return true;
    const target = identity(path);
    if (!baselineStat || !target) return false;
    // Some filesystems cannot identify hard links. An existing destination is
    // indeterminate there, so refuse it instead of risking baseline bytes.
    if (baselineStat.ino === 0n || target.ino === 0n) return true;
    return baselineStat.dev === target.dev && baselineStat.ino === target.ino;
  })) {
    const error = new Error("Output would overwrite --baseline; choose a different --out path");
    error.code = 2;
    throw error;
  }
}
