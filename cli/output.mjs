import { closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { EXIT } from "./args.mjs";
import { assertBaselineSafeOutput, buildVerdict, verdictPath } from "./verdict.mjs";

export function jsonFile(value) {
  return JSON.stringify(value, null, 2) + "\n";
}

// Refuse directory targets before a suffix can turn them into a sibling path.
export function validateOutput(target) {
  if (typeof target !== "string" || !target.trim() || /[\\/]$/.test(target) ||
      statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw Object.assign(new Error("Output must be a file path"), { code: EXIT.ARGS });
  }
}

// Reserve every filename before writing any payload. A different process may
// claim either name between the existence check and the exclusive opens.
function writeUnique(target, filesFor) {
  validateOutput(target);
  const absolute = resolve(target);
  const ext = extname(absolute);
  const stem = absolute.slice(0, absolute.length - ext.length);
  mkdirSync(dirname(absolute), { recursive: true });
  for (let n = 0; ; n++) {
    const path = n === 0 ? absolute : `${stem} (${n})${ext}`;
    // Existing captures always advance to the next suffix, including when
    // comparing a new capture to the old sidecar for this same output stem.
    if (existsSync(path)) continue;
    const files = filesFor(path);
    const opened = [];
    let committed = false;
    try {
      for (const [name] of files) opened.push(openSync(name, "wx"));
      files.forEach(([, data], i) => writeFileSync(opened[i], data));
      committed = true;
      return path;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      opened.forEach(closeSync);
      if (!committed) opened.forEach((_, i) => unlinkSync(files[i][0]));
    }
  }
}

export function writeCapture(target, result, options, paired) {
  return writeUnique(target, (path) => {
    // Check the chosen suffix, including a verdict left behind after its
    // image was deleted. A named baseline collision is an argument error.
    assertBaselineSafeOutput(path, options.baseline);
    const files = [[path, result.buffer]];
    if (paired) files.push([verdictPath(path), jsonFile(buildVerdict({ ...result, path }))]);
    return files;
  });
}

export function writeArtifact(target, data) {
  return writeUnique(target, (path) => [[path, data]]);
}
