# Longshot CLI

Headless captures that reuse the extension's tiling, sticky-header suppression, and byte-budget logic.

Package: `@craigcossairt/longshot`. Published from the repo root so the CLI and
`extension/core/` ship in one tarball.

```
npm install -g @craigcossairt/longshot
longshot --url https://example.com --full-page --out capture.png
```

From a clone:

```
npm install
npx longshot --url https://example.com --full-page --out capture.png
```

Playwright is a runtime dependency. The default `--channel chrome` uses the Chrome already on the machine. It does not download a browser. Use `--channel chromium` only if you have installed Playwright's Chromium.

Progress goes to stderr. One JSON object goes to stdout. Exit 5 means the baseline
is missing or invalid, or the completed capture differs from it. Exit 6 means
`--wait-stable` timed out; exit 7 means `--allow-host` refused the page.

```
node longshot.mjs --url https://example.com --full-page --out capture.png | jq -r .path
```

## Engines

- `tiled` (default): same algorithm as the extension: scroll, hide sticky/fixed chrome from tile 2 on, stitch overlapping tiles. Slower. Applies `hideFloating()` (fixed, sticky, high-z top bars, same-origin iframes).
- `native`: Playwright `fullPage` screenshot. Faster. Pages taller than the browser's canvas limit are shot in slices and stitched. Fewer scroll-triggered layout shifts. Playwright's compositor often already paints a sticky header once; it does **not** run `hideFloating()`, so `position: fixed` overlays and high-z top bars can still repeat or linger.

Do not expect a CLI PNG to hash-equal an extension capture of the same page. The cameras differ (`captureVisibleTab` vs `page.screenshot`). Same tiling math, same hide-from-tile-2 policy.

## Sticky-header check

```
node longshot.mjs --url file://$PWD/../test/fixtures/sticky.html --full-page --out artifacts/sticky-tiled.png
node longshot.mjs --url file://$PWD/../test/fixtures/sticky.html --full-page --engine native --out artifacts/sticky-native.png
```

The tiled image should show the red header once. Native may also show it once on this simple fixture; tiled is still the extension-parity path.

## Overflow panes

Tiled captures (default `--overflow`) look for a main `overflow: auto` scroller when the document itself does not scroll. `--no-overflow` always scrolls the page, matching the extension toggle off.

```
node longshot.mjs --url file://$PWD/../test/fixtures/overflow.html --full-page --out artifacts/overflow-tiled.png
```

## API: capture a page you already hold

From 1.6.0 the package exports a function for Playwright scripts that drive
their own browser, for example one that has just signed in:

```js
import { chromium } from "playwright";
import { captureOnPage } from "@craigcossairt/longshot";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await signIn(page); // your own steps: password, TOTP, whatever the app needs
for (const colorScheme of ["light", "dark"]) {
  const shot = await captureOnPage(page, { url: "https://app.example.com/reports", colorScheme, waitStable: 800, hide: ["dev-overlay"], allowHosts: ["app.example.com"], out: `reports-${colorScheme}.png` });
  if (shot.scroller.kind !== "pane") throw new Error(`followed the ${shot.scroller.kind}, not the content pane`);
}
await browser.close();
```

`captureFullPage` is the same function under another name.

What `captureOnPage(page, options)` promises:

- It uses the Page you pass, from your own Playwright install. It does not
  check `instanceof`, and nothing on this path imports `playwright`. The page
  must be Chromium (Longshot uses a CDP session for its capture stylesheet).
- It never launches a browser, never closes the page, context or browser, and
  never navigates unless you pass `url`.
- It never changes the viewport unless you pass `viewport` or
  `engine: "grow"`; either way the original size is restored. Playwright
  resets an emulated `screen` size whenever the viewport changes, so on a
  page whose screen differs from its viewport those options are refused
  (code 2) rather than leaving the screen changed.
- Scroll positions (the window and every scrollable element, including ones
  inside open shadow roots and ones the page adds while Longshot waits), its
  injected stylesheet, hidden elements and its page globals are restored on
  success and on failure. Elements inside closed shadow roots cannot be seen
  from the page, so their scroll is not restored.
- Calls with the same `Page` object run one at a time, in call order, so
  overlapping captures never undo each other's changes. The queue goes by
  object identity: reuse one `Page` object (or one wrapper around it) for
  overlapping captures of a tab. A queued call waits until the previous one
  has finished, cleanup included. `waitTimeout` bounds only the stability
  check, so a page whose renderer stays blocked holds later calls on it too.
- `colorScheme` and `reducedMotion` call `page.emulateMedia`; that emulation
  stays on the page afterwards, as it would if you had called it yourself.
- It writes a file only when you pass `out`. The result always has `buffer`.

Options (all optional): `fullPage` (default `true`), `selector`, `region`,
`engine` (`"tiled"`, `"native"`, `"grow"`), `wholeShell`, `growMax`,
`growMinHidden` and `beforeScreenshot` (both for `engine: "grow"`, see
below), `overflow`, `format`, `maxBytes`, `out`, `url`, `viewport`, `wait`
(a delay in ms, a selector, or an array of them, run in order), `waitStable`,
`waitTimeout`, `colorScheme`, `reducedMotion`, `hide` (array of selectors),
`allowHosts`, `onProgress` (receives the progress lines the CLI prints).

The result has `buffer`, `width`, `height`, `format`, `bytes`, `engine`,
`tiles`, `url`, `finalUrl`, `scroller`, `warnings`, `sha256`, `regions`,
`verdict` (the same object the CLI writes as `.verdict.json`), and `path` when
a file was written. Errors have a numeric `code` from the exported `EXIT`
table: `2` bad options, `6` the page did not settle, `7` host not allowed.
`compareVerdict` and `parseBaseline` are exported for baseline checks.

Playwright stays an ordinary dependency so the `longshot` command keeps
working with no extra install. The API path does not load it; your script's
own Playwright drives the page.

## Which scroller was captured

Results, the JSON line and the verdict include:

- `finalUrl`: the page URL when the capture finished, after any redirects.
- `scroller`: what the full-page capture scrolled.
  `{ "kind": "document", "element": "html", ... }` for the page itself,
  `{ "kind": "pane", "element": "main#content", "scrollHeight": 2100, "clientHeight": 552 }`
  for an inner overflow pane, `kind: "modal"` for a scrolling dialog, and
  `null` for viewport, `--selector` and `--region` captures.

Assert on `scroller.kind` to prove a capture followed the content and not an
empty document. A baseline that records a scroller fails when the capture
follows a different element. Baselines written by 1.5.0 and earlier have
neither field; they still compare on everything else, and the output carries
a `notes` entry (also printed to stderr) saying the new fields were not
compared.

## App shells: `--whole-shell` and `--engine grow`

When the document does not scroll and an inner pane does, tiled captures crop
to the pane, if it is at least half the window wide. A narrower scrolling box
(one column of three, say) is part of the page rather than its main content,
so tiled and native captures show the page as it is (since 1.10.0; until then
such a box took the whole capture). Two other choices, both for a pane or box
of any width:

- `--whole-shell` keeps everything around the pane (top bar, nav rail) once and
  stitches the pane at full height inside it. The frame is lengthened at its
  most uniform band beside the pane, so items pinned to the top and bottom of a
  nav rail stay at the top and bottom.
- `--engine grow` makes the viewport taller until neither the document, the
  pane nor any other page-sized scroller hides anything, then takes one
  screenshot. Nothing scrolls, so charts
  that replay an entrance animation on scroll are captured drawn. Growth stops
  at `--grow-max` (default 8192 CSS px) with a warning in `warnings` and on
  stderr; the capture is then shorter than the content. Only the height
  grows: content wider than the viewport or pane is cut off, with a warning.
  Longshot picks the pane without scrolling it, but a pane that was scrolled
  down returns to its top as it grows to fit. Pages using `viewport: null`
  cannot be grown.

  If a step leaves as much hidden as before (a pane with a fixed height in
  px, which does not follow the window), grow stops, puts the viewport back
  to its original size, captures at that size, and warns that the pane did
  not follow the window. Until 1.7.0 it kept growing to `--grow-max`, which
  gave a tall image that was mostly empty and still cut the pane off.

  Grow picks its pane by hidden height alone, since it only adds height. A
  table that runs off to the side in a scroller of its own no longer outscores
  the pane around it (until 1.9.0 grow followed the table, which hides
  nothing below, so the page was captured one screen tall). The tiled and
  native engines still weigh both directions. The table is still cut off at
  the side, and the width warning counts it: any visible sideways scroller
  at least half the window wide that hides `growMinHidden` or more (50px by
  default).

  Other page-sized scrollers are followed too: any visible element that
  scrolls vertically, is at least half the window tall and hides at least
  `growMinHidden` (default 50px), such as a sidebar beside the pane. Grow
  continues until none of them hides anything, within `--grow-max`. One that
  does not follow the window is left as it is, with a warning naming it
  (`engine grow left 1150px hidden in nav#sidebar: it did not follow the
  window`), and the window is sized for the rest. `scroller` still reports
  the one chosen pane.

### Grow options in the API

- `growMinHidden` (whole CSS px, default 50): how much a pane (or another
  page-sized scroller) must hide before grow follows it. The default is the minimum every engine uses to choose a
  pane, so a pane that hides less (say, 30px) is not grown and its last rows
  are cut off. Set it as low as `1` to grow for any hidden height.
- `beforeScreenshot(page, info)`: an async function awaited once, after any
  grow steps (each followed by two animation frames), at the final window size, and right
  before the screenshot. `page` is the object you passed to `captureOnPage`;
  `info` is `{ width, height, original: { width, height }, hidden }`. Use it
  to wait for charts to finish drawing at the new size, or throw to refuse a
  capture when something unwanted is on screen. A thrown error reaches you as
  the same object, with the viewport, scroll and page state restored. If the
  page grew taller during the hook, Longshot measures once more and grows
  again within `growMax`; the hook is not called a second time.

```js
const shot = await captureOnPage(page, {
  engine: "grow",
  growMinHidden: 1,
  beforeScreenshot: async (p) => {
    await p.waitForSelector("[data-chart-ready]");
    if (await p.locator(".toast").isVisible()) throw new Error("toast on screen");
  },
});
```

The CLI has neither option.

## Waiting for client-drawn content

`--wait` is repeatable and runs in order: each value is a delay in ms or a
selector to wait for. `--wait-stable <ms>` then requires that fonts are ready
and that neither the DOM (including open shadow roots) nor any scroller's
size has changed for that long.
The whole quiet period must fit inside `--wait-timeout` (default 30000 ms,
at most 2147478647).
If it does not, the command exits 6 and writes nothing, rather than
capturing a half-drawn page.
Choose a window longer than the page's longest quiet gap before it starts
drawing, or wait for a selector the chart sets when done.

## Other capture options

- `--color-scheme light|dark` and `--reduced-motion` emulate the matching media
  features before the page loads.
- `--hide <css>` (repeatable) sets `display: none !important` on matching
  elements for the capture, through the same inspector stylesheet as the
  capture CSS, so pages with a strict CSP are fine. The rule is removed
  afterwards. Selectors containing `{`, `}`, `;`, `<` or comments are refused.

## Signed-in pages without a debug port

`--storage-state state.json` starts the capture's browser context from a
Playwright `storageState` file (cookies and local storage), for example one
your sign-in script saved with `context.storageState({ path })`. No debugging
port is opened, so no other local process can attach to the session.

- The file is read once by Longshot and handed to Playwright as an object. Its
  contents are never printed, logged, or written to the verdict. Errors name
  only the problem (missing, not JSON, wrong shape, rejected by the browser).
- A missing, unreadable or malformed file stops the command with exit 2
  before a browser starts. Cookies or origins the browser refuses are only
  found when the context is created, after launch; that also stops the
  command. Neither case falls back to a signed-out capture.
- It cannot be combined with `--cdp`.
- The file is a credential. Keep it out of version control, delete it when
  done, and restrict who can read it.

Callers with their own Playwright script should usually skip the file and use
`captureOnPage` on the page they signed in with.

## Host guard

`--allow-host <host[:port]>` (repeatable; API `allowHosts`) refuses a capture
unless the page stays on the listed hosts. The check runs:

1. on `--url` before any browser starts (CLI) or before navigation (API),
2. on every hop of the navigation's redirect chain, and the URL it lands on,
3. after the waits, in case the page navigated itself, and
4. after the capture, before anything is written.

Between those points, every main-frame navigation the page starts on its own
(each redirect hop included) is watched too, so a page that leaves the list
and comes back is still refused.

A refusal exits 7 (`reason: "host-not-allowed"` in the API) and writes
nothing. Matching is exact: `app.example.com` does not allow
`sub.app.example.com` or `app.example.com.evil.test`. Hostnames are
compared the way browsers parse them (case, punycode, IPv6 brackets,
numeric IPv4 forms), and a trailing dot is ignored. An entry with a port
matches only that port. `file:`, `data:`, `about:` and other non-HTTP(S)
URLs are refused when a list is set, as are URLs with `user@` credentials.

This is a guard against your own mistakes, such as a wrong environment in a
URL or an unexpected redirect. **It is not a sandbox.** The browser may already
have requested an off-list host (a redirect hop, a subresource, an iframe)
before Longshot refuses, and subframes and subresources are not checked.

## Logged-in pages over CDP

`--cdp ws://127.0.0.1:9222` attaches to a Chrome started with `--remote-debugging-port=9222`. The CLI opens a temporary tab in the existing browser context and closes that tab and its CDP connection when finished. Existing tabs and the browser remain open. There is no native-messaging host in this release. Image tiles are passed into the page as `Blob`s and capture styles use an inspector stylesheet, so strict CSP pages capture without overriding that browser's CSP.

## Baseline / diff

Every capture writes `<out>.verdict.json` next to the image (dimensions, format, engine, tiles, URL, sha256, 8×8 region hashes). Compare later with `--baseline prior.verdict.json`.

Comparison is structural (size, format, engine, tiles, URL) plus region hashes. Up to 5% of blocks may differ to absorb encoder/GPU noise. Full-file sha256 is recorded but is not the pass/fail gate. A missing, unreadable, or incomplete baseline is divergence (exit 5) before a capture starts. Baselines are read before any output is written; choose a different output basename so its verdict sidecar cannot overwrite the baseline.

Exit `5` means a baseline problem or a changed page. A missing or invalid baseline
stops before capturing; a changed page still writes the new image and verdict.
Exit `1` indicates capture or export failure.

## URLs

`--url` accepts `http:`, `https:`, and `file:`. Local files are supported on
purpose so maintainers and agents can capture fixtures without a network
(`file:///…/test/fixtures/sticky.html`). The CLI does not upload captures and
does not restrict URLs to loopback.

## Privacy

Longshot does not upload captures and has no telemetry; neither the CLI nor
the API sends anything anywhere on its own. The browser it drives still makes
the requests any page load makes: the `--url` you pass, its redirects and
subresources, and an optional CDP connection.

## Byte budget

`--max-bytes` limits the final file, including a PDF wrapper. Longshot lowers quality
and then scales down when possible. If the budget cannot be met, the command exits
1 with an explicit error and does not write an oversized image or PDF.
