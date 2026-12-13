import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { EXIT, helpText, parseArgs } from "../../cli/args.mjs";
import { buildVerdict, compareVerdict, parseBaseline, verdictPath } from "../../cli/verdict.mjs";
import { writeCapture } from "../../cli/output.mjs";
import { captureOnPage } from "../../cli/api.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = join(root, "screenshots");
mkdirSync(scratch, { recursive: true });
const tmp = mkdtempSync(join(scratch, "reports-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const pane = {
  element: "section#events", x: 0, y: 40, clientWidth: 640, clientHeight: 440, scrollWidth: 640,
  scrollHeight: 1000, capturedWidth: 640, capturedHeight: 440, hiddenX: 0, hiddenY: 560,
  complete: false, reason: "cap",
};
function shot(overrides = {}) {
  return {
    buffer: Buffer.from("example"), format: "png", width: 640, height: 480, engine: "grow", tiles: 1,
    url: "https://dashboard.test/", sha256: "first", regions: Array(64).fill("c"),
    panes: [pane], complete: false, warnings: ["560px still hidden"], ...overrides,
  };
}

describe("exclusive paired image and report writes", () => {
  it("preserves both verdicts when extensions differ and when only a report exists", () => {
    const first = writeCapture(join(tmp, "report.png"), shot(), {}, true);
    const previous = readFileSync(verdictPath(first));
    const second = writeCapture(join(tmp, "report.pdf"), shot({ format: "pdf" }), {}, true);
    assert.equal(basename(second), "report (1).pdf");
    assert.deepEqual(readFileSync(verdictPath(first)), previous);
    const json = JSON.parse(readFileSync(verdictPath(second)));
    assert.equal(json.path, second);
    assert.equal(json.format, "pdf");
    const orphan = join(tmp, "orphan.verdict.json");
    writeFileSync(orphan, "preserve");
    const path = writeCapture(join(tmp, "orphan.png"), shot(), {}, true);
    assert.equal(basename(path), "orphan (1).png");
    assert.equal(readFileSync(orphan, "utf8"), "preserve");
    assert.equal(existsSync(join(tmp, "orphan.png")), false);
  });

  it("leaves no artifact on a write failure and preserves image-only API behavior", () => {
    const target = join(tmp, "invalid.png");
    assert.throws(() => writeCapture(target, shot({ buffer: {} }), {}, true));
    assert.equal(existsSync(target), false);
    assert.equal(existsSync(verdictPath(target)), false);
    assert.equal(writeCapture(target, shot(), {}, false), target);
    assert.equal(existsSync(verdictPath(target)), false);
  });

  it("keeps hidden filenames distinct and refuses a directory as the image target", () => {
    const target = join(tmp, ".shot");
    assert.equal(verdictPath(writeCapture(target, shot(), {}, true)), target + ".verdict.json");
    assert.equal(writeCapture(target, shot(), {}, true), target + " (1)");
    const dir = join(tmp, "folder");
    mkdirSync(dir);
    assert.throws(() => writeCapture(dir, shot(), {}, true), { code: EXIT.ARGS });
    assert.equal(existsSync(dir + " (1)"), false);
  });

  it("allocates matching pairs across concurrent child processes", {timeout: 90000}, async () => {
    const dir = join(tmp, "concurrent");
    const result = await Promise.all(Array.from({ length: 6 }, (_, i) => promisify(execFile)(process.execPath, [
      "--input-type=module", "-e",
      'import {writeCapture} from "./cli/output.mjs"; const [target,id]=process.argv.slice(1); ' +
      'console.log(writeCapture(target, {buffer: Buffer.from(id), sha256:id}, {}, true))',
      join(dir, i % 2 ? "sample.png" : "sample.pdf"), String(i),
    ], { cwd: root })));
    assert.equal(readdirSync(dir).length, 12);
    for (const [i, {stdout}] of result.entries()) {
      const path = stdout.trim();
      assert.equal(readFileSync(path, "utf8"), String(i));
      assert.equal(JSON.parse(readFileSync(verdictPath(path))).sha256, String(i));
    }
  });
});

describe("capture reports", () => {
  it("preserves warnings and pane coverage, comparing only fields available in older versions", () => {
    const report = buildVerdict(shot());
    assert.deepEqual(report.panes, [pane]);
    assert.equal(report.complete, false);
    assert.deepEqual(report.warnings, ["560px still hidden"]);
    assert.deepEqual(parseBaseline(JSON.stringify(report)).baseline.panes, [pane]);
    const { panes, warnings, complete, ...old } = report;
    assert.equal(compareVerdict(report, old).divergesFromBaseline, false);
    assert.equal(compareVerdict(report, { ...report, complete: true }).divergesFromBaseline, true);
    assert.equal(compareVerdict(report, { ...report, panes: [{ ...pane, element: "aside" }] }).divergesFromBaseline, true);
    for (const bad of [{panes: {}}, {panes: [{}]}, {complete: "false"}, {warnings: [2]}]) {
      assert.match(parseBaseline(JSON.stringify({ ...report, ...bad })).error, /baseline unreadable/);
    }
  });

  it("surfaces a single changed region without changing the default pass threshold", () => {
    const before = buildVerdict(shot());
    const after = buildVerdict(shot({ regions: ["changed", ...before.regions.slice(1)], sha256: "second" }));
    const defaults = compareVerdict(after, before);
    assert.equal(defaults.divergesFromBaseline, false);
    assert.deepEqual(defaults.changedRegions, [0]);
    assert.equal(compareVerdict(after, before, { threshold: 0 }).divergesFromBaseline, true);
    assert.equal(compareVerdict(after, before, { threshold: 1 / 64 }).divergesFromBaseline, false);
    assert.equal(compareVerdict({ ...before, sha256: "changed" }, before, { strict: true }).divergesFromBaseline, true);
    assert.throws(() => compareVerdict(after, before, { strict: true, threshold: 0 }), /only one/);
    for (const threshold of [-1, 2, NaN, "0.1"]) assert.throws(() => compareVerdict(after, before, { threshold }), /threshold/);
  });
});

describe("CLI capture and comparison options", () => {
  const parse = (...args) => parseArgs(["--url", "https://example.com", ...args]);
  it("accepts explicit pane choices, comparison settings and the batch matrix", () => {
    const {options} = parse("--full-page", "--panes", "all", "--engine", "grow", "--require-complete");
    assert.equal(options.panes, "all");
    assert.equal(options.requireComplete, true);
    assert.equal(EXIT.INCOMPLETE, 8);
    assert.equal(parse("--full-page", "--pane-selector", "#list").options.paneSelector, "#list");
    const compare = parse("--baseline", "base.json", "--check-region", "0,0,40,30", "--threshold", "0.12", "--diff", "changes.png").options;
    assert.equal(compare.threshold, 0.12);
    assert.deepEqual(compare.checkRegions, [{x: 0, y: 0, w: 40, h: 30}]);
    const batch = parse("--batch", "--url", "https://second.test", "--viewport", "400x800@2", "--viewport", "1280x750").options;
    assert.deepEqual(batch.urls, ["https://example.com", "https://second.test"]);
    assert.deepEqual(batch.viewports, [{width: 400, height: 800, scale: 2}, {width: 1280, height: 750, scale: 1}]);
    for (const name of ["--panes", "--pane-selector", "--strict", "--threshold", "--check-region", "--require-complete", "--diff", "--batch", "--viewport", "--manifest"]) {
      assert.ok(helpText().includes(name), name);
    }
  });
  it("rejects conflicting modes and malformed values before launching", () => {
    for (const args of [
      ["--panes", "all"], ["--pane-selector", "#foo"], ["--full-page", "--pane-selector", " "],
      ["--full-page", "--whole-shell", "--panes", "preserve"], ["--full-page", "--panes", "typo"],
      ["--full-page", "--panes", "all", "--no-overflow"], ["--full-page", "--panes", "all", "--pane-selector", "aside"],
      ["--full-page", "--engine", "native", "--panes", "all"], ["--full-page", "--engine", "grow", "--pane-selector", "main"],
      ["--diff", "diff.png"], ["--strict"], ["--threshold", "0.5"], ["--check-region", "0,0,1,2"],
      ["--baseline", "base.json", "--threshold", "4"], ["--baseline", "base.json", "--strict", "--threshold", "0.5"],
      ["--baseline", "base.json", "--check-region", "0,,4,2"], ["--baseline", "base.json", "--check-region", "0,0,0,1"],
      ["--viewport", "0x12"], ["--viewport", "10x12@0"], ["--viewport", "300x200", "--width", "10"],
      ["--out", "   "], ["--device", "constructor"], ["--width", "35.25"], ["--height", "0.4"],
      ["--full-page", "--no-overflow", "--whole-shell"],
      ["--manifest", " "], ["--batch", "--baseline", ""],
    ]) assert.equal(parse(...args).code, EXIT.ARGS, args.join(" "));
  });

  it("rejects invalid public API pane options before accessing the browser", async () => {
    const unused = () => assert.fail("invalid options reached the browser");
    const page = { evaluate: unused, screenshot: unused, context: unused, url: unused, viewportSize: unused };
    for (const [options, message] of [
      [{ out: tmp }, /file path/],
      [{ panes: "bad" }, /panes/],
      [{ panes: "all", fullPage: false }, /fullPage/],
      [{ paneSelector: " " }, /paneSelector/],
      [{ paneSelector: "main", panes: "all" }, /paneSelector/],
      [{ paneSelector: "#pane", wholeShell: true }, /wholeShell/],
      [{ requireComplete: "no" }, /requireComplete/],
    ]) await assert.rejects(captureOnPage(page, options), { code: EXIT.ARGS, message });
  });
});
