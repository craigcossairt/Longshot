import { readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { EXIT } from "./args.mjs";
import { jsonFile, validateOutput, writeArtifact } from "./output.mjs";
import { compareImages } from "./pixel-diff.mjs";
import { buildVerdict, compareVerdict, readBaselineFile, sha256, verdictPath } from "./verdict.mjs";

function failure(error) {
  const message = String(error?.message || error);
  const code = Object.values(EXIT).includes(error?.code) && error.code !== EXIT.OK ? error.code :
    /Cannot find package ['"]playwright['"]/.test(message) ? EXIT.BROWSER : EXIT.CAPTURE;
  return { ok: false, error: message, code, ...(code === EXIT.DIFF ? { reasons: [message] } : {}) };
}

function invalidBaseline(message) {
  throw Object.assign(new Error(message), { code: EXIT.DIFF });
}

// Read the verdict(s) before any new capture can create a file. For a batch,
// the previous matrix must have the same order, count and viewport sizes.
function jobsFor(options) {
  if (options.out) validateOutput(options.out);
  if (options.manifest) validateOutput(options.manifest);
  if (options.diff) validateOutput(options.diff);
  const jobs = [];
  if (!options.batch) {
    jobs.push({ ...options });
  } else {
    let prior;
    if (options.baseline) {
      try {
        prior = JSON.parse(readFileSync(options.baseline, "utf8")).results;
      } catch {
        invalidBaseline("baseline unreadable: expected a batch manifest");
      }
      if (!Array.isArray(prior) || prior.length !== options.urls.length * options.viewports.length) {
        invalidBaseline("baseline batch size differs or results are missing");
      }
    }
    const ext = options.format === "jpeg" ? "jpg" : options.format;
    const target = options.out || join(dirname(options.manifest), "capture." + ext);
    for (const [i, url] of options.urls.entries()) {
      for (const viewport of options.viewports) {
        const { width, height, scale } = viewport;
        const suffix = `-${i + 1}-${width}x${height}@${scale}`;
        const name = (file) => {
          const ext = extname(file);
          return file.slice(0, file.length - ext.length) + suffix + ext;
        };
        let baseline = null;
        if (prior) {
          const entry = prior[jobs.length];
          if (entry?.urlIndex !== i || entry.viewport?.width !== width || entry.viewport.height !== height ||
              entry.viewport.scale !== scale || !entry.verdict || typeof entry.verdict !== "string") {
            invalidBaseline(`baseline batch entry ${jobs.length + 1} is missing or incompatible`);
          }
          baseline = resolve(dirname(options.baseline), entry.verdict);
        }
        jobs.push({ ...options, url, urlIndex: i, viewport, baseline, out: name(target), diff: options.diff && name(options.diff) });
      }
    }
  }
  for (const job of jobs) {
    if (!job.baseline) continue;
    const { baseline, error } = readBaselineFile(job.baseline);
    if (error) invalidBaseline(error);
    job.previous = baseline;
  }
  return jobs;
}

function previousImage(job) {
  const previous = job.previous;
  if (!previous.path || typeof previous.path !== "string" || !previous.sha256) {
    invalidBaseline("baseline lacks the image path or SHA-256 required for pixel comparison");
  }
  let buffer;
  try {
    buffer = readFileSync(resolve(dirname(job.baseline), previous.path));
  } catch {
    invalidBaseline("baseline image is missing or unreadable");
  }
  if (sha256(buffer) !== previous.sha256) invalidBaseline("baseline image does not match its recorded SHA-256");
  return { ...previous, buffer };
}

async function runJob(job, captureOne, browser) {
  const started = Date.now();
  const report = job.batch ? { urlIndex: job.urlIndex, viewport: job.viewport } : {};
  try {
    const needsPixels = job.diff || job.checkRegions.length;
    const previous = needsPixels ? previousImage(job) : job.previous;
    const result = await captureOne(job);
    if (job.batch) report.url = job.url;
    const { path, width, height, format, bytes, engine, tiles, finalUrl, scroller, panes, warnings, complete } = result;
    Object.assign(report, { path, width, height, format, bytes, engine, tiles, finalUrl, scroller, panes, warnings, complete,
      verdict: verdictPath(path) });
    if (previous) {
      const comparison = needsPixels
        ? await compareImages(browser, result, previous, job)
        : compareVerdict(buildVerdict(result), previous, job);
      report.changedRegions = comparison.changedRegions;
      if (comparison.diff) report.diff = writeArtifact(job.diff, comparison.diff);
      if (comparison.changedPixels != null) report.changedPixels = comparison.changedPixels;
      if (comparison.regionChecks?.length) report.regionChecks = comparison.regionChecks;
      if (comparison.notes.length) report.notes = comparison.notes;
      for (const note of comparison.notes) process.stderr.write(`Note: ${note}\n`);
      if (comparison.divergesFromBaseline) {
        Object.assign(report, { error: "differs from baseline", code: EXIT.DIFF, reasons: comparison.reasons });
      }
    }
    if (job.requireComplete && complete !== true) {
      report.code = EXIT.INCOMPLETE;
      report.error = "Capture is incomplete";
    }
    report.ok = !report.code;
  } catch (error) {
    Object.assign(report, failure(error));
  }
  report.elapsedMs = Date.now() - started;
  return report;
}

export async function run(options) {
  const started = Date.now();
  try {
    const jobs = jobsFor(options);
    const { withCaptureSession } = await import("./playwright-adapter.mjs");
    const results = await withCaptureSession(options, async (captureOne, browser) => {
      const reports = [];
      for (const job of jobs) {
        if (options.batch) process.stderr.write(`Capture ${reports.length + 1} of ${jobs.length}\n`);
        reports.push(await runJob(job, captureOne, browser));
      }
      return reports;
    });
    const elapsedMs = Date.now() - started;
    if (!options.batch) return { ...results[0], elapsedMs };
    const failed = results.filter((row) => !row.ok);
    const batch = { ok: !failed.length, total: results.length, failed: failed.length, results, elapsedMs };
    if (failed.length) {
      batch.code = failed[0].code;
      batch.error = `${failed.length} of ${results.length} captures failed`;
    }
    try {
      const manifest = writeArtifact(options.manifest, jsonFile(batch));
      return { ...batch, manifest };
    } catch (error) {
      // The manifest destination may have become unwritable during the run.
      // Keep every image path and per-job result on stdout.
      return { ...batch, ...failure(error) };
    }
  } catch (error) {
    return failure(error);
  }
}
