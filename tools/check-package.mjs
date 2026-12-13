#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run this check with npm run check:package");
const temp = mkdtempSync(join(tmpdir(), "longshot-package-"));
if (!resolve(temp).startsWith(resolve(tmpdir()) + sep)) throw new Error("Unexpected temporary package path");
function run(args, cwd = temp) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 120000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}
try {
  const packed = JSON.parse(run([npmCli, "pack", "--json", "--ignore-scripts", "--pack-destination", temp], root));
  const archive = join(temp, packed[0].filename);
  writeFileSync(join(temp, "package.json"), '{"private":true}');
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const playwrightVersion = lock.packages["node_modules/playwright"].version;
  // Use the release's tested dependency and installed browser revision rather
  // than whichever newer compatible version happens to be in the npm cache.
  run([npmCli, "install", "--prefer-offline", "--ignore-scripts", "--no-audit", "--no-fund", archive, `playwright@${playwrightVersion}`]);
  const installed = join(temp, "node_modules", "@craigcossairt", "longshot");
  const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  assert.ok(existsSync(join(temp, "node_modules", ".bin", process.platform === "win32" ? "longshot.cmd" : "longshot")), "npm installs the longshot command");
  const entry = join(installed, manifest.bin.longshot);
  run([entry, "--help"]);
  // Exercise the installed package, including its shipped core modules, away
  // from the source checkout and its dependencies.
  const fixture = join(temp, "fixture.html");
  writeFileSync(fixture, '<!doctype html><title>Package smoke</title><main style="height:900px;background:#345">Installed Longshot</main>');
  const output = JSON.parse(run([entry, "--url", pathToFileURL(fixture).href, "--channel", "chromium", "--full-page", "--out", join(temp, "capture.png")]));
  assert.equal(output.ok, true);
  assert.ok(output.height >= 900);
  assert.ok(output.bytes > 0);
  assert.equal(output.scroller?.kind, "document");
  const dashboard = pathToFileURL(join(root, "test", "fixtures", "dashboard.html")).href;
  const panels = JSON.parse(run([entry, "--url", dashboard, "--channel", "chromium", "--full-page",
    "--viewport", "800x600", "--panes", "all", "--require-complete", "--out", join(temp, "dashboard.png")]));
  assert.equal(panels.complete, true);
  assert.deepEqual([panels.width, panels.height], [800, 1350]);
  assert.deepEqual(panels.panes.map((pane) => pane.capturedHeight), [720, 990, 560, 640]);
  assert.deepEqual(JSON.parse(readFileSync(panels.verdict, "utf8")).panes, panels.panes);
  // The public API, imported by package name through the exports map, on a
  // page the calling script launched itself.
  const apiCheck = join(temp, "api-check.mjs");
  writeFileSync(apiCheck, `
    import { chromium } from "playwright";
    import { captureOnPage, captureFullPage, EXIT } from "@craigcossairt/longshot";
    if (captureFullPage !== captureOnPage || EXIT.HOST !== 7) throw new Error("unexpected API exports");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
      await page.goto(${JSON.stringify(pathToFileURL(fixture).href)});
      const shot = await captureOnPage(page);
      if (!(shot.height >= 900) || shot.scroller.kind !== "document" || page.isClosed()) throw new Error("API capture failed");
      console.log(JSON.stringify({ ok: true, height: shot.height }));
    } finally {
      await browser.close();
    }
  `);
  assert.equal(JSON.parse(run([apiCheck])).ok, true);
  console.log("Local tarball installs and captures successfully (command, dashboard and API).");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
