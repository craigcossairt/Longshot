// Keep the engine's diagnostic strings for CLI users and saved captures.
// Translate at display time so older entries in Files get the same treatment.
const missing = "Part of the page is missing. Wait for the page to finish loading and try again.";
const changed = "The page changed during capture. Wait for it to finish loading and try again.";
const expand = "Some scrolling panels have hidden content. Choose Expand all panes to include it.";

function explain(message) {
  if (message.includes("Tiled capture stopped")) {
    return "The page kept changing or was too long to capture in full. Try capturing a smaller area.";
  }
  if (message.includes("Tiled capture could not reach")) return missing;
  if (message.endsWith("started scrolling during capture. Try again once the page settles.")) return changed;
  const panel = message.match(/\(([\w-]+)\) left [\d.]+px vertically and [\d.]+px horizontally uncaptured\.$/);
  if (panel) {
    switch (panel[1]) {
      case "appeared":
      case "removed": return changed;
      case "obscured": return "Something covered part of the page. Close any overlays and try again.";
      case "nested":
      case "overlapping": return "Some scrolling sections overlap. Choose Expand selected pane to capture one at a time.";
      case "preserved":
      case "not-selected": return expand;
      default: return missing;
    }
  }
  // Do not display a raw element path, even for an unfamiliar engine message.
  if (/Tiled capture| — | > |:nth-|\\|\b\d+(?:\.\d+)?px\b|^[a-z][\w-]*[.#][\w-]/.test(message)) return missing;
  return message;
}

export function captureMessages(record) {
  const messages = new Set();
  const edges = new Map();
  for (const warning of record.warnings || []) {
    if (typeof warning !== "string" || !warning.trim()) continue;
    const edge = warning.match(/Tiled capture left ([\d.]+)px hidden (to the right|below)\.$/);
    if (edge) {
      const side = edge[2] === "below" ? "bottom" : "right";
      edges.set(side, Math.max(edges.get(side) || 0, Number(edge[1])));
    } else {
      messages.add(explain(warning));
    }
  }
  for (const [side, amount] of edges) {
    messages.add(amount <= 2
      ? `A thin strip is missing along the ${side} edge.`
      : `Some content is missing at the ${side} edge. Try zooming out before capturing again.`);
  }
  if (!messages.size && record.complete === false) messages.add(missing);
  return [...messages];
}
