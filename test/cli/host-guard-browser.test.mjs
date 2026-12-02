import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chromium } from "playwright";
import { captureOnPage, EXIT } from "@craigcossairt/longshot";
import { HOST_RULES_ARG, startFixtureServer } from "../helpers/server.mjs";

const channel = process.env.LONGSHOT_CHANNEL || "chrome";
let browser;
let server;

before(async () => {
  server = await startFixtureServer();
  const launch = { headless: true, args: [HOST_RULES_ARG] };
  if (channel !== "chromium") launch.channel = channel;
  browser = await chromium.launch(launch);
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const refused = (stage) => (error) =>
  error.code === EXIT.HOST && error.reason === "host-not-allowed" && error.message.includes(stage);

async function withPage(fn) {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  try {
    return await fn(await context.newPage());
  } finally {
    await context.close();
  }
}

function requestsTo(host) {
  return server.requests.filter((r) => r.host.startsWith(`${host}:`)).length;
}

describe("allowHosts on a real page", { timeout: 120000 }, () => {
  it("captures an allowed host, including its trailing-dot form", async () => {
    await withPage(async (page) => {
      const result = await captureOnPage(page, { url: server.url("app.test", "/fixtures/sticky.html"), allowHosts: ["app.test"], fullPage: false });
      assert.equal(new URL(result.finalUrl).hostname, "app.test");
      const dotted = await captureOnPage(page, { url: server.url("app.test.", "/fixtures/sticky.html"), allowHosts: ["app.test"], fullPage: false });
      assert.ok(dotted.bytes > 0);
    });
  });

  it("refuses an off-list URL before any request is made", async () => {
    const before = requestsTo("evil.test");
    await withPage(async (page) => {
      await assert.rejects(
        captureOnPage(page, { url: server.url("evil.test", "/fixtures/sticky.html"), allowHosts: ["app.test"] }),
        refused("before navigation"),
      );
      assert.equal(page.url(), "about:blank");
    });
    assert.equal(requestsTo("evil.test"), before);
  });

  it("refuses a lookalike subdomain and a userinfo trick before navigation", async () => {
    await withPage(async (page) => {
      for (const url of [server.url("app.test.evil.test", "/"), `http://app.test@evil.test:${server.port}/`, server.url("sub.app.test", "/")]) {
        await assert.rejects(captureOnPage(page, { url, allowHosts: ["app.test"] }), refused("before navigation"), url);
      }
      assert.equal(page.url(), "about:blank");
    });
  });

  it("refuses when a server redirect lands off-host", async () => {
    await withPage(async (page) => {
      const url = server.url("app.test", `/redirect?to=${encodeURIComponent(server.url("evil.test", "/fixtures/sticky.html"))}`);
      await assert.rejects(captureOnPage(page, { url, allowHosts: ["app.test"] }), refused("during a redirect"));
    });
  });

  it("refuses a redirect chain that passes through another host and comes back", async () => {
    await withPage(async (page) => {
      const back = server.url("app.test", "/fixtures/sticky.html");
      const via = server.url("evil.test", `/redirect?to=${encodeURIComponent(back)}`);
      const url = server.url("app.test", `/redirect?to=${encodeURIComponent(via)}`);
      await assert.rejects(captureOnPage(page, { url, allowHosts: ["app.test"] }), refused("during a redirect"));
      assert.equal(new URL(page.url()).hostname, "app.test", "fixture really did come back on-host");
    });
  });

  it("refuses, rather than reporting a load error, when a redirect goes off-host and the load fails", async () => {
    await withPage(async (page) => {
      // Port 1 refuses connections, so goto itself rejects after the off-list hop.
      const url = server.url("app.test", `/redirect?to=${encodeURIComponent("http://evil.test:1/")}`);
      await assert.rejects(captureOnPage(page, { url, allowHosts: ["app.test"] }), refused("during a redirect"));
    });
  });

  it("refuses, rather than reporting the wait error, when a wait fails after the page left the list", async () => {
    await withPage(async (page) => {
      // A wait that fails because the page went elsewhere, made deterministic.
      const wrapped = new Proxy(page, {
        get(target, key) {
          if (key === "waitForSelector") {
            return async () => {
              await target.goto(server.url("evil.test", "/fixtures/sticky.html"));
              throw new Error("Timeout waiting for selector");
            };
          }
          const value = target[key];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const url = server.url("app.test", "/fixtures/sticky.html");
      await assert.rejects(captureOnPage(wrapped, { url, allowHosts: ["app.test"], wait: ["#never"] }), refused("while waiting"));
    });
  });

  it("refuses, rather than reporting the capture error, when a capture fails after the page left the list", async () => {
    await withPage(async (page) => {
      const wrapped = new Proxy(page, {
        get(target, key) {
          if (key === "screenshot") {
            return async () => {
              await target.goto(server.url("evil.test", "/fixtures/sticky.html"));
              throw new Error("Target page navigated during screenshot");
            };
          }
          const value = target[key];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const url = server.url("app.test", "/fixtures/sticky.html");
      await assert.rejects(captureOnPage(wrapped, { url, allowHosts: ["app.test"], fullPage: false }), refused("during capture"));
    });
  });

  it("refuses when the page navigates off-host while waiting", async () => {
    await withPage(async (page) => {
      const target = server.url("evil.test", "/fixtures/sticky.html");
      const url = server.url("app.test", `/fixtures/redirect-js.html?to=${encodeURIComponent(target)}`);
      await assert.rejects(captureOnPage(page, { url, allowHosts: ["app.test"], wait: [1000] }), refused("waiting"));
    });
  });

  it("refuses a page that leaves the list and comes back while waiting", async () => {
    await withPage(async (page) => {
      const home = server.url("app.test", "/fixtures/sticky.html");
      const away = server.url("evil.test", `/fixtures/redirect-js.html?to=${encodeURIComponent(home)}`);
      const url = server.url("app.test", `/fixtures/redirect-js.html?to=${encodeURIComponent(away)}`);
      await assert.rejects(captureOnPage(page, { url, allowHosts: ["app.test"], wait: [2000] }), refused("while waiting"));
      assert.equal(new URL(page.url()).hostname, "app.test", "fixture really did come back on-host");
    });
  });

  it("refuses a later navigation whose redirects pass through another host and come back", async () => {
    await withPage(async (page) => {
      const back = server.url("app.test", "/fixtures/sticky.html");
      const via = server.url("evil.test", `/redirect?to=${encodeURIComponent(back)}`);
      const hop = server.url("app.test", `/redirect?to=${encodeURIComponent(via)}`);
      const url = server.url("app.test", `/fixtures/redirect-js.html?to=${encodeURIComponent(hop)}`);
      await assert.rejects(captureOnPage(page, { url, allowHosts: ["app.test"], wait: [2000] }), refused("while waiting"));
      assert.equal(new URL(page.url()).hostname, "app.test", "fixture really did come back on-host");
    });
  });

  it("stops listening for navigations once it returns", async () => {
    await withPage(async (page) => {
      const before = [page.listenerCount("framenavigated"), page.listenerCount("request")];
      await captureOnPage(page, { url: server.url("app.test", "/fixtures/sticky.html"), allowHosts: ["app.test"], fullPage: false });
      await assert.rejects(captureOnPage(page, { url: server.url("evil.test", "/"), allowHosts: ["app.test"] }));
      assert.deepEqual([page.listenerCount("framenavigated"), page.listenerCount("request")], before);
    });
  });

  it("refuses a page the caller already left on an off-list host", async () => {
    await withPage(async (page) => {
      await page.goto(server.url("evil.test", "/fixtures/sticky.html"));
      await assert.rejects(captureOnPage(page, { allowHosts: ["app.test"] }), refused("before capture"));
      const state = await page.evaluate(() => Object.keys(globalThis).filter((k) => k.startsWith("__longshot")));
      assert.deepEqual(state, []);
    });
  });

  it("refuses file: and about: pages when a list is set", async () => {
    await withPage(async (page) => {
      await assert.rejects(captureOnPage(page, { allowHosts: ["app.test"] }), refused("before capture"));
    });
  });
});
