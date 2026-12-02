import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXIT, GROW_MAX_DEFAULT, WAIT_TIMEOUT_DEFAULT, helpText, parseArgs } from "../../cli/args.mjs";

const URL_ARGS = ["--url", "https://app.test/"];
const parse = (...args) => parseArgs([...URL_ARGS, ...args]);

function rejects(args, pattern) {
  const parsed = parse(...args);
  assert.equal(parsed.ok, false, args.join(" "));
  assert.equal(parsed.code, EXIT.ARGS);
  if (pattern) assert.match(parsed.error, pattern);
}

describe("parseArgs (1.6 flags)", () => {
  it("adds distinct exit codes for wait and host failures", () => {
    assert.equal(EXIT.WAIT, 6);
    assert.equal(EXIT.HOST, 7);
    assert.equal(new Set(Object.values(EXIT)).size, Object.keys(EXIT).length);
  });

  it("keeps defaults inert", () => {
    const { options } = parse();
    assert.equal(options.wait, null);
    assert.equal(options.storageState, null);
    assert.equal(options.colorScheme, null);
    assert.equal(options.reducedMotion, false);
    assert.deepEqual(options.hide, []);
    assert.equal(options.waitStable, 0);
    assert.equal(options.waitTimeout, WAIT_TIMEOUT_DEFAULT);
    assert.deepEqual(options.allowHosts, []);
    assert.equal(options.wholeShell, false);
    assert.equal(options.growMax, GROW_MAX_DEFAULT);
  });

  it("collects repeated --wait values in order", () => {
    const { options } = parse("--wait", "300", "--wait", "#chart[data-ready]", "--wait", "50");
    assert.deepEqual(options.wait, ["300", "#chart[data-ready]", "50"]);
  });

  it("parses --wait-stable and --wait-timeout", () => {
    const { options } = parse("--wait-stable", "750", "--wait-timeout", "5000");
    assert.equal(options.waitStable, 750);
    assert.equal(options.waitTimeout, 5000);
    rejects(["--wait-stable", "0"]);
    rejects(["--wait-stable", "1.5"]);
    rejects(["--wait-timeout", "soon"]);
    rejects(["--wait-timeout", "2147483647"], /at most/);
    assert.equal(parse("--wait-timeout", "2147478647").options.waitTimeout, 2147478647);
  });

  it("parses color scheme and reduced motion", () => {
    const { options } = parse("--color-scheme", "dark", "--reduced-motion");
    assert.equal(options.colorScheme, "dark");
    assert.equal(options.reducedMotion, true);
    rejects(["--color-scheme", "sepia"], /light or dark/);
  });

  it("collects --hide selectors and refuses ones that could escape the rule", () => {
    const { options } = parse("--hide", "dev-overlay", "--hide", " .toast, #banner ");
    assert.deepEqual(options.hide, ["dev-overlay", ".toast, #banner"]);
    for (const bad of ["x{}", "x} body{display:none", "a;b", "a /* c */", "</style>", "  "]) {
      rejects(["--hide", bad]);
    }
  });

  it("collects --allow-host entries and validates them", () => {
    const { options } = parse("--allow-host", "app.test", "--allow-host", "[::1]:8080");
    assert.deepEqual(options.allowHosts, ["app.test", "[::1]:8080"]);
    rejects(["--allow-host", "https://app.test"], /allow-host/);
    rejects(["--allow-host", "*.app.test"], /allow-host/);
  });

  it("refuses --storage-state with --cdp", () => {
    const { options } = parse("--storage-state", "state.json");
    assert.equal(options.storageState, "state.json");
    rejects(["--storage-state", "state.json", "--cdp", "ws://127.0.0.1:9222"], /storage-state.*cdp/);
  });

  it("refuses an empty --storage-state path instead of running signed out", () => {
    rejects(["--storage-state", ""], /storage-state needs a file path/);
    rejects(["--storage-state", "  "], /storage-state needs a file path/);
    rejects(["--storage-state", "", "--cdp", "ws://127.0.0.1:9222"], /storage-state/);
  });

  it("names every engine when refusing one", () => {
    rejects(["--full-page", "--engine", "fast"], /tiled, native, or grow/);
  });

  it("accepts --engine grow only for full-page captures", () => {
    const { options } = parse("--full-page", "--engine", "grow", "--grow-max", "4000");
    assert.equal(options.engine, "grow");
    assert.equal(options.growMax, 4000);
    rejects(["--engine", "grow"], /full-page/);
    rejects(["--full-page", "--grow-max", "4000"], /grow/);
  });

  it("accepts --whole-shell only for tiled full-page captures", () => {
    assert.equal(parse("--full-page", "--whole-shell").options.wholeShell, true);
    rejects(["--whole-shell"], /whole-shell/);
    rejects(["--full-page", "--engine", "native", "--whole-shell"], /whole-shell/);
  });

  it("documents every new flag and exit code", () => {
    const help = helpText();
    for (const flag of ["--storage-state", "--color-scheme", "--reduced-motion", "--hide", "--wait-stable", "--wait-timeout", "--allow-host", "--whole-shell", "--grow-max", "grow"]) {
      assert.ok(help.includes(flag), flag);
    }
    assert.match(help, /6 page did not settle/);
    assert.match(help, /7 host not allowed/);
  });
});
