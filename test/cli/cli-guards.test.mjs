import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXIT } from "../../cli/args.mjs";
import { countNear, decodePng, near, pixel } from "../helpers/png.mjs";
import { startFixtureServer } from "../helpers/server.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const bin = join(root, "longshot.js");
const channel = process.env.LONGSHOT_CHANNEL || "chrome";
const fixture = (name, query = "") => `${pathToFileURL(join(root, "test/fixtures", name)).href}${query}`;
const tmp = mkdtempSync(join(tmpdir(), "longshot-cli-guards-"));
const SECRET = "s3cr3t-cookie-value-do-not-print";
let server;

before(async () => {
  server = await startFixtureServer();
});
after(async () => {
  await server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

// Async spawn: the fixture server runs in this process and must keep serving.
function longshot(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, "--channel", channel, "--width", "800", "--height", "600", "--scale", "1", ...args], { cwd: tmp });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (status) => {
      let json = null;
      try { json = JSON.parse(stdout.trim().split("\n").pop()); } catch { /* no JSON */ }
      resolve({ status, stdout, stderr, json });
    });
  });
}

describe("CLI --allow-host", { timeout: 180000 }, () => {
  it("refuses a file: URL before launching a browser", async () => {
    const out = join(tmp, "file.png");
    const run = await longshot(["--url", fixture("sticky.html"), "--allow-host", "127.0.0.1", "--out", out]);
    assert.equal(run.status, EXIT.HOST, run.stderr);
    assert.equal(run.json.code, EXIT.HOST);
    assert.match(run.json.error, /before navigation/);
    assert.doesNotMatch(run.stderr, /Launching/);
    assert.equal(existsSync(out), false);
  });

  it("refuses when a redirect lands on another host, and writes nothing", async () => {
    const out = join(tmp, "redirect.png");
    const to = server.url("localhost", "/fixtures/sticky.html");
    const run = await longshot(["--url", server.url("127.0.0.1", `/redirect?to=${encodeURIComponent(to)}`), "--allow-host", "127.0.0.1", "--out", out]);
    assert.equal(run.status, EXIT.HOST, run.stdout + run.stderr);
    assert.match(run.json.error, /redirect|after navigation/);
    assert.equal(existsSync(out), false);
  });

  it("captures an allowed host and reports finalUrl and scroller", async () => {
    const out = join(tmp, "allowed.png");
    const run = await longshot(["--url", server.url("127.0.0.1", "/fixtures/app-shell.html"), "--allow-host", `127.0.0.1:${server.port}`, "--full-page", "--out", out]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(run.json.finalUrl, server.url("127.0.0.1", "/fixtures/app-shell.html"));
    assert.deepEqual(run.json.scroller, { kind: "pane", element: "main#pane", scrollHeight: 2100, clientHeight: 552 });
    const verdict = JSON.parse(readFileSync(run.json.verdict, "utf8"));
    assert.deepEqual(verdict.scroller, run.json.scroller);
  });
});

describe("CLI --wait-stable", { timeout: 180000 }, () => {
  it("exits 6 and writes nothing when the page never settles", async () => {
    const out = join(tmp, "ticker.png");
    const run = await longshot(["--url", fixture("chart-late.html", "?ticker=1"), "--wait-stable", "300", "--wait-timeout", "1500", "--out", out]);
    assert.equal(run.status, EXIT.WAIT, run.stdout + run.stderr);
    assert.match(run.json.error, /did not settle/);
    assert.equal(existsSync(out), false);
  });

  it("captures the drawn chart after repeated --wait and --wait-stable", async () => {
    const out = join(tmp, "chart.png");
    const run = await longshot(["--url", fixture("chart-late.html"), "--wait", "100", "--wait", "#chart", "--wait-stable", "1000", "--out", out]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(near(pixel(decodePng(readFileSync(out)), 330, 155), [30, 120, 220]));
  });
});

describe("CLI --storage-state", { timeout: 180000 }, () => {
  function stateFile(name, body) {
    const path = join(tmp, name);
    writeFileSync(path, body);
    return path;
  }

  it("signs in from the file without printing its contents", async () => {
    const state = stateFile("state.json", JSON.stringify({
      cookies: [{ name: "session", value: SECRET, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }],
      origins: [],
    }));
    const out = join(tmp, "whoami.png");
    const before = server.requests.length;
    const run = await longshot(["--url", server.url("127.0.0.1", "/whoami"), "--storage-state", state, "--out", out]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(server.requests.slice(before).some((r) => r.path === "/whoami" && r.hasSession), "cookie reached the server");
    assert.ok(near(pixel(decodePng(readFileSync(out)), 400, 300), [0, 160, 0]), "signed-in page captured");
    assert.equal((run.stdout + run.stderr).includes(SECRET), false);
    assert.equal(readFileSync(run.json.verdict, "utf8").includes(SECRET), false);
  });

  it("fails closed, without echoing contents, on unreadable files", async () => {
    const cases = [
      ["missing", join(tmp, "nope.json")],
      ["invalid JSON", stateFile("bad.json", `{"cookies":[{"value":"${SECRET}"`)],
      ["wrong shape", stateFile("shape.json", JSON.stringify({ token: SECRET }))],
      ["bad cookie", stateFile("cookie.json", JSON.stringify({ cookies: [{ name: "session", value: SECRET, sameSite: SECRET }] }))],
    ];
    for (const [label, path] of cases) {
      const out = join(tmp, `${label}.png`);
      const run = await longshot(["--url", server.url("127.0.0.1", "/whoami"), "--storage-state", path, "--out", out]);
      assert.equal(run.status, EXIT.ARGS, `${label}: ${run.stdout}${run.stderr}`);
      assert.match(run.json.error, /storage-state/, label);
      assert.equal((run.stdout + run.stderr).includes(SECRET), false, `${label} leaked contents`);
      assert.equal(existsSync(out), false, label);
    }
  });

  it("refuses --storage-state with --cdp", async () => {
    const run = await longshot(["--url", "https://app.test/", "--storage-state", "x.json", "--cdp", "ws://127.0.0.1:1"]);
    assert.equal(run.status, EXIT.ARGS);
  });
});

describe("CLI capture options", { timeout: 180000 }, () => {
  it("--hide removes a dev overlay", async () => {
    const out = join(tmp, "overlay.png");
    const run = await longshot(["--url", fixture("dev-overlay.html"), "--full-page", "--hide", "dev-overlay", "--out", out]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(countNear(decodePng(readFileSync(out)), [255, 0, 255], 4), 0);
  });

  it("--color-scheme dark and --reduced-motion", async () => {
    const out = join(tmp, "dark.png");
    const run = await longshot(["--url", fixture("scheme.html"), "--color-scheme", "dark", "--reduced-motion", "--out", out]);
    assert.equal(run.status, 0, run.stderr);
    const png = decodePng(readFileSync(out));
    assert.ok(near(pixel(png, 400, 300), [17, 17, 17]));
    assert.ok(near(pixel(png, 50, 50), [0, 200, 0]));
  });

  it("--whole-shell keeps the nav rail", async () => {
    const out = join(tmp, "shell.png");
    const run = await longshot(["--url", fixture("app-shell.html"), "--full-page", "--whole-shell", "--out", out]);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual([run.json.width, run.json.height], [800, 2148]);
    assert.ok(near(pixel(decodePng(readFileSync(out)), 100, 2116), [120, 200, 140]));
  });

  it("--engine grow warns at its cap", async () => {
    const out = join(tmp, "grow.png");
    const run = await longshot(["--url", fixture("app-shell.html"), "--full-page", "--engine", "grow", "--grow-max", "900", "--out", out]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.json.engine, "grow");
    assert.equal(run.json.height, 900);
    assert.match(run.json.warnings[0], /cap 900/);
    assert.match(run.stderr, /Warning: engine grow stopped/);
  });

  it("compares against a 1.5.0 baseline and reports what it could not check", async () => {
    const out = join(tmp, "sticky-now.png");
    const first = await longshot(["--url", fixture("sticky.html"), "--full-page", "--out", join(tmp, "sticky-old.png")]);
    const old = JSON.parse(readFileSync(first.json.verdict, "utf8"));
    delete old.finalUrl;
    delete old.scroller;
    const baseline = join(tmp, "sticky-1.5.0.verdict.json");
    writeFileSync(baseline, JSON.stringify(old));
    const run = await longshot(["--url", fixture("sticky.html"), "--full-page", "--baseline", baseline, "--out", out]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(run.json.notes.some((n) => /scroller not compared/.test(n)));
    assert.match(run.stderr, /Note: baseline has no scroller/);
  });
});
