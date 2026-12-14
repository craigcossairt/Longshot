import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("the deployed feedback function retires old clients without reading or sending drafts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "longshot-feedback-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, ".vercel", "output");
  mkdirSync(output, { recursive: true });
  for (const file of ["scripts/stamp-feedback-fn.mjs", "server/feedback.mjs"]) {
    mkdirSync(join(dir, file.split("/")[0]), { recursive: true });
    copyFileSync(new URL("../" + file, import.meta.url), join(dir, file));
  }
  const config = join(output, "config.json");
  const stamp = () =>
    execFileSync(process.execPath, ["scripts/stamp-feedback-fn.mjs"], {
      cwd: dir,
      windowsHide: true,
      stdio: "pipe",
    });
  assert.throws(stamp, /Missing Vercel routing manifest/);
  const fallback = { src: "/(.*)", dest: "/__server" };
  writeFileSync(config, JSON.stringify({ version: 3, routes: [fallback] }));
  stamp();
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")).routes, [
    { src: "^/api/feedback$", dest: "/api/feedback" },
    fallback,
  ]);

  const handler = createRequire(import.meta.url)(join(output, "functions/api/feedback.func/index.js"));
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected delivery"));
  for (const method of ["GET", "POST", "OPTIONS"]) {
    const req = {
      method,
      get body() {
        assert.fail("A retired route must ignore the message");
      },
    };
    let payload;
    const res = {
      setHeader() {},
      end(value) {
        payload = value;
      },
    };
    await handler(req, res);
    if (method === "OPTIONS") {
      assert.equal(res.statusCode, 204);
      assert.equal(payload, undefined);
      continue;
    }
    assert.equal(res.statusCode, 410);
    const result = JSON.parse(payload);
    assert.equal(result.ok, false);
    assert.equal(result.delivered, false);
    assert.match(result.error, /GitHub/);
    assert.equal(result.url, "https://github.com/craigcossairt/Longshot/issues/new");
  }
  assert.equal(network.mock.callCount(), 0);

  // On Vercel, Nitro links this route to the studio's shared function.
  const server = join(output, "functions/__server.func");
  const feedback = join(output, "functions/api/feedback.func");
  mkdirSync(server, { recursive: true });
  const manifest = join(server, ".vc-config.json");
  const runtime = JSON.stringify({ handler: "index.mjs", runtime: "nodejs24.x" });
  writeFileSync(manifest, runtime);
  rmSync(feedback, { recursive: true });
  symlinkSync(server, feedback, "junction");
  const original = JSON.stringify({ version: 3, routes: [fallback] });
  writeFileSync(config, original);
  stamp();
  assert.equal(readFileSync(manifest, "utf8"), runtime);
  assert.equal(readFileSync(config, "utf8"), original);
  assert.throws(() => readFileSync(join(server, "index.js")), { code: "ENOENT" });
});
