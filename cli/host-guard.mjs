// Host allow-list. This is a guard against a caller's own mistakes (a typo in a
// URL, an unexpected redirect to another environment). It is not a sandbox: the
// browser may still have made requests to other hosts before Longshot refuses.

export class HostNotAllowedError extends Error {
  constructor(message) {
    super(message);
    this.name = "HostNotAllowedError";
    this.code = 7;
    this.reason = "host-not-allowed";
  }
}

function stripTrailingDot(host) {
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

// Returns { host, port } with host normalized the same way WHATWG URL does
// (lowercase, punycode, bracketed IPv6, canonical IPv4) or throws.
export function normalizeAllowHost(entry) {
  const raw = String(entry ?? "").trim();
  if (!raw) throw new Error("allow-host entry is empty");
  if (/[\s/?#@\\*]/.test(raw)) {
    throw new Error(`allow-host entry must be a bare host or host:port: ${JSON.stringify(raw)}`);
  }
  // Accept a bare IPv6 address without brackets.
  const candidate = raw.includes(":") && !raw.startsWith("[") && raw.split(":").length > 2 ? `[${raw}]` : raw;
  let parsed;
  try {
    parsed = new URL(`http://${candidate}/`);
  } catch {
    throw new Error(`allow-host entry is not a valid host: ${JSON.stringify(raw)}`);
  }
  const host = stripTrailingDot(parsed.hostname);
  if (!host) throw new Error(`allow-host entry is not a valid host: ${JSON.stringify(raw)}`);
  // URL drops :80 for http; remember an explicit port as written.
  const explicitPort = /\]:(\d+)$|^[^\]]*:(\d+)$/.exec(candidate);
  const port = explicitPort ? String(Number(explicitPort[1] || explicitPort[2])) : null;
  return { host, port };
}

export function normalizeAllowHosts(entries) {
  if (entries == null) return null;
  const list = Array.isArray(entries) ? entries : [entries];
  if (!list.length) return null;
  return list.map(normalizeAllowHost);
}

function defaultPort(protocol) {
  return protocol === "https:" ? "443" : "80";
}

// allow is the output of normalizeAllowHosts. Returns { ok, reason }.
export function checkUrlAllowed(url, allow) {
  if (!allow) return { ok: true };
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    return { ok: false, reason: "URL could not be parsed" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: `scheme ${parsed.protocol} is not allowed with an allow-host list` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URLs with credentials (user@host) are not allowed with an allow-host list" };
  }
  const host = stripTrailingDot(parsed.hostname);
  const port = parsed.port || defaultPort(parsed.protocol);
  const match = allow.some((entry) => entry.host === host && (entry.port === null || entry.port === port));
  return match ? { ok: true } : { ok: false, reason: `host ${host} is not on the allow-host list` };
}

export function assertUrlAllowed(url, allow, stage) {
  const verdict = checkUrlAllowed(url, allow);
  if (!verdict.ok) {
    throw new HostNotAllowedError(`Refused ${stage}: ${verdict.reason}`);
  }
}
