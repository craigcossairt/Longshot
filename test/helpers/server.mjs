import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../fixtures");

// Loopback-only fixture server. Records every request so tests can prove a
// guard refused before the browser asked for a page.
//   /fixtures/<file>      a test fixture
//   /redirect?to=<url>    302 to <url>
//   /whoami               green page if a `session` cookie arrived, red if not
export async function startFixtureServer() {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://placeholder");
    requests.push({ host: req.headers.host, path: url.pathname, hasSession: /(?:^|;\s*)session=/.test(req.headers.cookie || "") });
    if (url.pathname === "/redirect") {
      res.writeHead(302, { location: url.searchParams.get("to") || "/" });
      res.end();
      return;
    }
    if (url.pathname === "/whoami") {
      const signedIn = /(?:^|;\s*)session=/.test(req.headers.cookie || "");
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><title>whoami</title><body style="margin:0;height:100vh;background:${signedIn ? "rgb(0,160,0)" : "rgb(200,0,0)"}">`);
      return;
    }
    if (url.pathname.startsWith("/fixtures/")) {
      const file = normalize(join(fixtures, url.pathname.slice("/fixtures/".length)));
      if (file.startsWith(fixtures + sep) && existsSync(file)) {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(readFileSync(file));
        return;
      }
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    requests,
    url: (host, path) => `http://${host}:${port}${path}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Maps *.test hostnames to loopback inside Chromium, so host-guard tests use
// distinct hostnames without DNS or network access.
export const HOST_RULES_ARG = "--host-resolver-rules=MAP *.test 127.0.0.1, MAP *.test. 127.0.0.1, EXCLUDE localhost";
