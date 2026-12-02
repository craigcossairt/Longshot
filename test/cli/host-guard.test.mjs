import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkUrlAllowed, normalizeAllowHost, normalizeAllowHosts } from "../../cli/host-guard.mjs";

const allow = (...hosts) => normalizeAllowHosts(hosts);
const ok = (url, list) => checkUrlAllowed(url, list).ok;

describe("allow-host normalization", () => {
  it("lowercases and strips a trailing dot", () => {
    assert.deepEqual(normalizeAllowHost("App.Example.TEST."), { host: "app.example.test", port: null });
  });

  it("keeps an explicit port", () => {
    assert.deepEqual(normalizeAllowHost("app.test:8443"), { host: "app.test", port: "8443" });
    assert.deepEqual(normalizeAllowHost("[::1]:9000"), { host: "[::1]", port: "9000" });
  });

  it("brackets a bare IPv6 address", () => {
    assert.deepEqual(normalizeAllowHost("::1"), { host: "[::1]", port: null });
    assert.deepEqual(normalizeAllowHost("[0:0::1]"), { host: "[::1]", port: null });
  });

  it("rejects entries that are not bare hosts", () => {
    for (const bad of ["", " ", "https://app.test", "app.test/path", "user@app.test", "*.app.test", "app .test"]) {
      assert.throws(() => normalizeAllowHost(bad), /allow-host/, bad);
    }
  });

  it("treats an empty list as no guard", () => {
    assert.equal(normalizeAllowHosts([]), null);
    assert.equal(normalizeAllowHosts(undefined), null);
  });
});

describe("allow-host matching", () => {
  const list = allow("app.test");

  it("allows the listed host on any port and scheme", () => {
    assert.equal(ok("https://app.test/route", list), true);
    assert.equal(ok("http://app.test:3000/route?x=1", list), true);
    assert.equal(ok("https://APP.test/", list), true);
  });

  it("treats a trailing-dot URL as the same host", () => {
    assert.equal(ok("https://app.test./route", list), true);
  });

  it("refuses subdomains and look-alike suffixes", () => {
    assert.equal(ok("https://sub.app.test/", list), false);
    assert.equal(ok("https://evilapp.test/", list), false);
    assert.equal(ok("https://app.test.evil.test/", list), false);
    assert.equal(ok("https://app.test..evil.test/", list), false);
  });

  it("refuses userinfo, including userinfo that names the allowed host", () => {
    assert.equal(ok("https://app.test@evil.test/", list), false);
    assert.equal(ok("https://user:pw@app.test/", list), false);
  });

  it("refuses non-http schemes", () => {
    for (const url of ["file:///etc/hosts", "file://app.test/x", "data:text/html,hi", "about:blank", "javascript:alert(1)", "chrome://version", "ftp://app.test/"]) {
      assert.equal(ok(url, list), false, url);
    }
  });

  it("refuses unparseable URLs", () => {
    assert.equal(ok("not a url", list), false);
  });

  it("enforces a listed port", () => {
    const ported = allow("app.test:8443");
    assert.equal(ok("https://app.test:8443/", ported), true);
    assert.equal(ok("https://app.test/", ported), false);
    assert.equal(ok("http://app.test:8080/", ported), false);
    assert.equal(ok("http://127.0.0.1/", allow("127.0.0.1:80")), true);
  });

  it("matches IPv6 and canonical IPv4 forms", () => {
    assert.equal(ok("http://[::1]:8080/", allow("::1")), true);
    assert.equal(ok("http://[0:0:0:0:0:0:0:1]/", allow("[::1]")), true);
    assert.equal(ok("http://[::2]/", allow("::1")), false);
    // WHATWG URL canonicalizes numeric IPv4 forms; the guard sees the same host.
    assert.equal(ok("http://2130706433/", allow("127.0.0.1")), true);
    assert.equal(ok("http://127.0.0.2/", allow("127.0.0.1")), false);
  });

  it("matches IDN hosts in punycode form either way", () => {
    assert.equal(ok("https://bücher.test/", allow("xn--bcher-kva.test")), true);
    assert.equal(ok("https://xn--bcher-kva.test/", allow("bücher.test")), true);
  });

  it("does not put the URL path or query in its reason", () => {
    const result = checkUrlAllowed("https://evil.test/p?token=secret-value", list);
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.reason, /secret-value|\/p/);
  });
});
