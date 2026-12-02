import { normalizeAllowHost } from "./host-guard.mjs";

export const EXIT = {
  OK: 0,
  CAPTURE: 1,
  ARGS: 2,
  TARGET: 3,
  BROWSER: 4,
  DIFF: 5,
  WAIT: 6,
  HOST: 7,
};

export const GROW_MAX_DEFAULT = 8192;
export const WAIT_TIMEOUT_DEFAULT = 30000;
// Node timers overflow above 2^31-1 ms, and the wait keeps a 5 s backstop past the limit.
export const WAIT_TIMEOUT_MAX = 2147483647 - 5000;

// A hide selector goes into a stylesheet as `<selector> { display: none }`.
// Characters that could close the rule or open a comment are refused.
export function validHideSelector(value) {
  const text = String(value ?? "").trim();
  if (!text) return "--hide selector is empty";
  if (/[{};]|\/\*|\*\/|</.test(text)) return `--hide selector may not contain { } ; < or comments: ${JSON.stringify(text)}`;
  return null;
}

const DEVICES = {
  mobile: { width: 390, height: 844, scale: 2 },
  tablet: { width: 768, height: 1024, scale: 2 },
  desktop: { width: 1280, height: 800, scale: 1 },
};

const FORMATS = new Set(["png", "jpeg", "webp", "avif", "pdf"]);
const ENGINES = new Set(["tiled", "native", "grow"]);
const SCHEMES = new Set(["light", "dark"]);
const CHANNELS = new Set(["chrome", "msedge", "chromium"]);

function fail(error) {
  return { ok: false, error, code: EXIT.ARGS };
}

export function parseArgs(argv) {
  const raw = [...argv];
  const options = {
    url: null,
    fullPage: false,
    selector: null,
    region: null,
    engine: "tiled",
    device: "desktop",
    width: null,
    height: null,
    scale: null,
    wait: null,
    format: "png",
    maxBytes: 0,
    out: null,
    cdp: null,
    channel: "chrome",
    headed: false,
    overflow: true,
    baseline: null,
    help: false,
    storageState: null,
    colorScheme: null,
    reducedMotion: false,
    hide: [],
    waitStable: 0,
    waitTimeout: WAIT_TIMEOUT_DEFAULT,
    allowHosts: [],
    wholeShell: false,
    growMax: GROW_MAX_DEFAULT,
  };
  const waits = [];
  let growMaxSet = false;

  while (raw.length) {
    const arg = raw.shift();
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--full-page") {
      options.fullPage = true;
      continue;
    }
    if (arg === "--headed") {
      options.headed = true;
      continue;
    }
    if (arg === "--overflow") {
      options.overflow = true;
      continue;
    }
    if (arg === "--no-overflow") {
      options.overflow = false;
      continue;
    }
    if (arg === "--reduced-motion") {
      options.reducedMotion = true;
      continue;
    }
    if (arg === "--whole-shell") {
      options.wholeShell = true;
      continue;
    }
    if (!arg.startsWith("--")) return fail(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = raw.shift();
    if (value === undefined || value.startsWith("--")) return fail(`Missing value for --${key}`);
    switch (key) {
      case "url":
        options.url = value;
        break;
      case "selector":
        options.selector = value;
        break;
      case "region": {
        const parts = value.split(",").map(Number);
        if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
          return fail("--region must be x,y,w,h");
        }
        const [x, y, w, h] = parts;
        if (w <= 0 || h <= 0) return fail("--region width and height must be positive");
        options.region = { x, y, w, h };
        break;
      }
      case "engine":
        if (!ENGINES.has(value)) return fail("--engine must be tiled, native, or grow");
        options.engine = value;
        break;
      case "device":
        if (!DEVICES[value]) return fail("--device must be mobile, tablet, or desktop");
        options.device = value;
        break;
      case "width":
      case "height":
      case "scale":
      case "max-bytes": {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) return fail(`--${key} must be a positive number`);
        if (key === "max-bytes") options.maxBytes = n;
        else options[key] = n;
        break;
      }
      case "wait":
        waits.push(value);
        break;
      case "wait-stable":
      case "wait-timeout":
      case "grow-max": {
        const n = Number(value);
        if (!Number.isInteger(n) || n <= 0) return fail(`--${key} must be a positive whole number`);
        if (key === "wait-stable") options.waitStable = n;
        else if (key === "wait-timeout") {
          if (n > WAIT_TIMEOUT_MAX) return fail(`--wait-timeout must be at most ${WAIT_TIMEOUT_MAX}`);
          options.waitTimeout = n;
        }
        else {
          options.growMax = n;
          growMaxSet = true;
        }
        break;
      }
      case "storage-state":
        if (typeof value !== "string" || !value.trim()) return fail("--storage-state needs a file path");
        options.storageState = value;
        break;
      case "color-scheme":
        if (!SCHEMES.has(value)) return fail("--color-scheme must be light or dark");
        options.colorScheme = value;
        break;
      case "hide": {
        const problem = validHideSelector(value);
        if (problem) return fail(problem);
        options.hide.push(value.trim());
        break;
      }
      case "allow-host":
        try {
          normalizeAllowHost(value);
        } catch (error) {
          return fail(`--${error.message}`);
        }
        options.allowHosts.push(value);
        break;
      case "format":
        if (!FORMATS.has(value)) return fail("--format must be png, jpeg, webp, avif, or pdf");
        options.format = value;
        break;
      case "out":
        options.out = value;
        break;
      case "cdp":
        options.cdp = value;
        break;
      case "baseline":
        options.baseline = value;
        break;
      case "channel":
        if (!CHANNELS.has(value)) return fail("--channel must be chrome, msedge, or chromium");
        options.channel = value;
        break;
      default:
        return fail(`Unknown option --${key}`);
    }
  }

  if (waits.length) options.wait = waits;

  if (options.help) return { ok: true, options };

  if (!options.url) return fail("--url is required");

  const modes = [options.fullPage, Boolean(options.selector), Boolean(options.region)].filter(Boolean);
  if (modes.length > 1) return fail("Use only one of --full-page, --selector, or --region");
  if (options.storageState != null && options.cdp) {
    return fail("--storage-state cannot be combined with --cdp");
  }
  if (options.wholeShell && !(options.fullPage && options.engine === "tiled")) {
    return fail("--whole-shell needs --full-page with the tiled engine");
  }
  if (options.engine === "grow" && !options.fullPage) return fail("--engine grow needs --full-page");
  if (growMaxSet && options.engine !== "grow") return fail("--grow-max applies only to --engine grow");

  const device = DEVICES[options.device];
  options.viewport = {
    width: options.width || device.width,
    height: options.height || device.height,
    scale: options.scale || device.scale,
  };

  return { ok: true, options };
}

export function helpText() {
  return `Longshot CLI — full-page screenshots with sticky-header suppression.

Usage:
  longshot --url <url> [options]

Options:
  --url <url>                 Required.
  --full-page                 Scroll-and-stitch the whole page (default: current viewport).
  --selector <css>            Capture one element's bounding box.
  --region x,y,w,h            Capture a CSS-pixel rectangle of the viewport.
  --engine tiled|native|grow  tiled (default) matches the extension and hides stickies after tile 1.
                              native uses Playwright fullPage: faster, repeats sticky chrome.
                              grow enlarges the viewport until the page or pane hides nothing,
                              then takes one screenshot (for pages that redraw on scroll).
  --grow-max <px>             Height cap for --engine grow (default ${GROW_MAX_DEFAULT}). Warns when reached.
  --whole-shell               With an overflow pane, keep the frame around it (sidebar, nav rail)
                              once and the pane at full height. Default crops to the pane.
  --device mobile|tablet|desktop
  --width <n> --height <n> --scale <n>
  --wait <ms|selector>        Delay or wait for a selector before capturing. Repeatable; runs in order.
  --wait-stable <ms>          After --wait, require fonts ready and no DOM or scroller size change
                              for this long. Exit 6 if that does not happen within --wait-timeout.
  --wait-timeout <ms>         Limit for --wait-stable (default ${WAIT_TIMEOUT_DEFAULT}).
  --color-scheme light|dark   Emulate prefers-color-scheme.
  --reduced-motion            Emulate prefers-reduced-motion: reduce.
  --hide <css>                Hide matching elements (display: none) while capturing. Repeatable.
  --allow-host <host[:port]>  Refuse to capture unless the URL, every redirect, and the final URL
                              are on this host. Repeatable. A guard against mistakes, not a sandbox.
  --format png|jpeg|webp|avif|pdf
  --max-bytes <n>             Re-encode / downscale to a byte budget.
  --out <path>                Output file. Defaults to a slug in the current directory.
  --cdp <wsUrl>               Attach to an already-running Chrome (logged-in pages).
  --storage-state <file>      Start signed in from a Playwright storageState JSON file.
                              Not combinable with --cdp. Contents are never printed.
  --baseline <path.json>      Compare this capture to a prior verdict. Exit 5 on change.
  --channel chrome|msedge|chromium   Default chrome (installed browser, not a download).
  --headed                    Show the browser.
  --overflow / --no-overflow  Scroll a main overflow pane when the page itself does not
                              (default on, same as the extension setting).

Exit codes: 0 ok, 1 capture failed, 2 bad arguments, 3 selector not found, 4 browser launch failed, 5 differs from baseline,
            6 page did not settle (--wait-stable), 7 host not allowed (--allow-host).

JSON goes to stdout. Progress goes to stderr.
`;
}
