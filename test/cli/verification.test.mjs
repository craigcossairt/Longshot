import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { captureOnPage, compareImages, EXIT } from "@craigcossairt/longshot";
import { decodePng, pixel } from "../helpers/png.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const channel = process.env.LONGSHOT_CHANNEL || "chrome";
const scratch = join(root, "screenshots");
mkdirSync(scratch, { recursive: true });
const tmp = mkdtempSync(join(scratch, "verify-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const fixture = (name) => pathToFileURL(join(root, "test/fixtures", name)).href;
const documentWith = (color) => '<!doctype html><style>body{margin:0}div{position:absolute;left:25px;top:20px;width:8px;height:6px;background:' + color + '}</style><div></div>';

function run(args, status = EXIT.OK) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [join(root, "longshot.js"), "--channel", channel, ...args],
      { timeout: 120000, cwd: tmp }, (error, stdout, stderr) => {
        try {
          assert.equal(error?.code || 0, status, stderr + stdout);
          const result = JSON.parse(stdout);
          assert.equal(result.ok, status === EXIT.OK);
          if (status !== EXIT.OK) assert.equal(result.code, status);
          resolve({ result, stderr });
        } catch (e) { reject(e); }
      });
  });
}

describe("CLI pixel checks and batch verification", { timeout: 300000 }, () => {
  it("checks exact pixels inside a grid cell, keeps the default tolerance, and highlights changes", async () => {
    const path = join(tmp, "dashboard.html");
    const base = ["--url", pathToFileURL(path).href, "--width", "320", "--height", "240"];
    writeFileSync(path, documentWith("green"));
    const { result: first } = await run([...base, "--out", "original.png"]);
    writeFileSync(path, documentWith("red"));
    const compare = [...base, "--baseline", first.verdict, "--out", "new.png"];
    const { result: normal } = await run(compare);
    assert.deepEqual(normal.changedRegions, [0]);
    const { result: strict } = await run([...compare, "--strict"], EXIT.DIFF);
    assert.ok(strict.reasons.some((s) => s.includes("SHA-256")));
    const { result: nearby } = await run([...compare, "--check-region", "0,0,24,26"]);
    assert.equal(nearby.regionChecks[0].changedPixels, 0);
    writeFileSync(join(tmp, "changes.png"), "existing file");
    const { result: changed } = await run([...compare, "--check-region", "25,20,8,6", "--diff", "changes.png"], EXIT.DIFF);
    assert.equal(changed.changedPixels, 48);
    assert.equal(changed.regionChecks[0].changedPixels, 48);
    assert.equal(readFileSync(join(tmp, "changes.png"), "utf8"), "existing file");
    const png = decodePng(readFileSync(changed.diff));
    assert.deepEqual(pixel(png, 25, 20), [240, 32, 96, 255]);
    const [r, g, b] = pixel(png, 24, 20);
    assert.ok(r === g && g === b, "unmodified pixels are desaturated");
    writeFileSync(first.path, "image replaced");
    const { result: stale } = await run([...compare, "--out", "stale.png", "--diff", "unused.png"], EXIT.DIFF);
    assert.match(stale.error, /baseline image.*SHA-256/);
    assert.equal(existsSync(join(tmp, "stale.png")), false);
  });

  it("launches once per batch, preserves previous artifacts and compares a complete matrix", async () => {
    const args = ["--batch", "--url", fixture("csp.html"), "--url", fixture("cli-budget.html"),
      "--viewport", "320x240", "--viewport", "270x200@2", "--out", "screen.png", "--manifest", "batch.json"];
    const { result: first, stderr } = await run(args);
    assert.equal(stderr.match(/Launching /g)?.length, 1);
    assert.deepEqual(first.results.map((r) => [r.urlIndex, r.width, r.height]),
      [[0,320,240], [0,540,400], [1,320,240], [1,540,400]]);
    assert.equal(new Set(first.results.map((row) => row.verdict)).size, 4);
    const manifest = JSON.parse(readFileSync(first.manifest));
    assert.deepEqual(manifest.results, first.results);
    for (const row of first.results) {
      const verdict = JSON.parse(readFileSync(row.verdict));
      assert.equal(verdict.path, row.path);
      assert.equal(row.url, row.finalUrl);
      assert.deepEqual(verdict.panes, row.panes);
    }
    const { result: next } = await run([...args, "--baseline", first.manifest, "--diff", "compare.png"]);
    assert.notEqual(next.manifest, first.manifest);
    assert.deepEqual(JSON.parse(readFileSync(first.manifest)), manifest);
    next.results.forEach((row, i) => {
      assert.notEqual(row.path, first.results[i].path);
      assert.equal(row.changedPixels, 0);
      assert.ok(existsSync(row.diff));
    });
    const { result: invalid } = await run(["--manifest", "incompatible.json", "--url", fixture("csp.html"),
      "--baseline", first.manifest], EXIT.DIFF);
    assert.match(invalid.error, /batch size/);
    assert.equal(existsSync(join(tmp, "incompatible.json")), false);
  });

  it("records an unsuccessful job without losing other captures", async () => {
    const { result } = await run(["--manifest", "mixed.json", "--url", fixture("missing-fixture.html"),
      "--url", fixture("csp.html"), "--viewport", "320x240"], EXIT.CAPTURE);
    assert.equal(result.failed, 1);
    assert.equal(result.results[0].ok, false);
    assert.equal(result.results[1].ok, true);
    assert.ok(existsSync(result.results[1].path));
    assert.deepEqual(JSON.parse(readFileSync(result.manifest)).results, result.results);
  });

  it("records a refused batch without launching a browser", async () => {
    const { result, stderr } = await run(["--manifest", "refused.json", "--allow-host", "example.com",
      "--url", fixture("csp.html"), "--url", fixture("dashboard.html")], EXIT.HOST);
    assert.doesNotMatch(stderr, /Launching /);
    assert.deepEqual(result.results.map((job) => job.code), [EXIT.HOST, EXIT.HOST]);
    assert.deepEqual(JSON.parse(readFileSync(result.manifest)).results, result.results);
  });

  it("saves all four dashboard pane measurements and reuses the verdict with --whole-shell", async () => {
    const args = ["--url", fixture("dashboard.html"), "--full-page", "--viewport", "1280x800",
      "--out", "panes.png", "--require-complete"];
    const { result: all } = await run([...args, "--panes", "all"]);
    assert.equal(all.complete, true);
    assert.ok(all.height > 800);
    assert.equal(all.panes.length, 4);
    assert.ok(all.panes.every((p) => p.complete && !p.hiddenX && !p.hiddenY));
    assert.deepEqual(all.panes, JSON.parse(readFileSync(all.verdict)).panes);
    const { result: second } = await run([...args, "--baseline", all.verdict, "--whole-shell"]);
    assert.deepEqual(second.panes, all.panes);
    assert.notEqual(second.verdict, all.verdict);
  });

  it("returns code 8, preserves the partial result and saves its warnings", async () => {
    const { result } = await run(["--url", fixture("app-shell.html"), "--full-page", "--engine", "grow",
      "--viewport", "800x600", "--grow-max", "900", "--out", "partial.png", "--require-complete"], EXIT.INCOMPLETE);
    const verdict = JSON.parse(readFileSync(result.verdict));
    assert.equal(verdict.complete, false);
    assert.equal(result.complete, false);
    assert.match(verdict.warnings[0], /cap 900/);
    assert.deepEqual(result.warnings, verdict.warnings);
    assert.ok(existsSync(result.path));
  });

  it("applies the same completeness gate to the public API and compares Longshot PDFs in isolation", async () => {
    const browser = await chromium.launch(channel === "chromium" ? {} : { channel });
    try {
      const page = await browser.newPage({viewport: {width: 800, height: 600}});
      for (const options of [{paneSelector: ""}, {panes: "side"}, {requireComplete: 1}, {engine: "native", panes: "all"}]) {
        await assert.rejects(captureOnPage(page, options), (e) => e.code === EXIT.ARGS);
      }
      await page.goto(fixture("app-shell.html"));
      await assert.rejects(captureOnPage(page, {engine: "grow", growMax: 900, requireComplete: true}), (error) => {
        assert.equal(error.code, EXIT.INCOMPLETE);
        assert.equal(error.result.verdict.complete, false);
        assert.ok(error.result.buffer.byteLength > 0);
        return true;
      });
      await page.setContent(documentWith("green"));
      const before = await captureOnPage(page, {fullPage: false, format: "pdf"});
      await page.setContent(documentWith("red"));
      const after = await captureOnPage(page, {fullPage: false, format: "pdf"});
      const cmp = await compareImages(browser, after, before, {checkRegions: [{x: 25, y: 20, w: 8, h: 6}], diff: true});
      assert.equal(cmp.divergesFromBaseline, true);
      assert.ok(cmp.changedPixels > 0);
      assert.equal(decodePng(cmp.diff).width, 800);
      assert.equal(browser.contexts().length, 1);
    } finally {
      await browser.close();
    }
  });
});
