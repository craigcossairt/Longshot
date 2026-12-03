# Longshot

<p>
  <img src="https://raw.githubusercontent.com/craigcossairt/Longshot/main/extension/icons/icon128.png" alt="Longshot icon" width="72" height="72" />
</p>

Full-page screenshots that come out right. Sticky headers are suppressed after
the first tile instead of repeating down the image, and overflow panes
(Gmail-style inner scrollers) are captured when the page itself does not
scroll. Nothing is uploaded.

Two ways to run it, one capture engine behind both:

- **Browser extension** for Chrome and Brave, driven by hand. Capture, crop,
  annotate, copy, download, or save as PDF. See [Install](#install-unpacked).
- **Headless CLI** (`@craigcossairt/longshot`) for scripts, CI, and coding
  agents. See [CLI](#cli-optional).

There is no website to run.

<p>
  <img src="https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/Longshot%20Editor%20Example.png" alt="Longshot editor example" width="1100" />
</p>

## What it does

- Full page, visible viewport, or drag to select an area
- Sticky headers hidden after the first tile so they are not repeated
- Overflow panes (Gmail-style inner scrollers) captured when the page itself does not scroll
- Editor: crop, pen, highlighter, shapes, text, stamps, redact, undo/redo, and zoom (fit to width, 15–200%)
- Redact draws an opaque box. Exports, copies and bundles contain only the box, never what it covers.
  The editable original stays in this browser's Files, so you can undo or move the box later.
  There is no blur or pixelate, because both can leave covered text readable.
- Export PNG, JPEG, WebP, or PDF (AVIF only where the browser can encode it; current Chrome cannot)
- Files page for recent captures: a note on each capture, and search by title, page address or note
- Copy in Files: one capture copies as itself; several copy as one image, each under a numbered
  caption with its title and note, ready to paste into a chat. The clipboard holds one image, so
  very tall selections are refused; use Export bundle for those.
- Export bundle: select captures in Files to save them as one folder of numbered images plus an
  `index.md` that lists each file with its page and note. Point a coding agent at the folder to work
  through all of them in one go. The bundle goes to your chosen folder or a Downloads subfolder.
- Optional one-click toolbar capture
- Optional skip-the-editor path that copies to the clipboard (or downloads)
- Keyboard shortcut: Alt+Shift+L captures the full page
- Optional CLI for unattended / agent captures (`cli/`)

## Install (unpacked)

Sideload is the supported install. A Chrome Web Store listing is not published.

1. Clone this repo.
2. Open `chrome://extensions` or `brave://extensions`.
3. Turn on Developer mode.
4. Load unpacked and choose the `extension/` folder.

Right-click the toolbar icon → **Options** for format, folder, one-click
capture, skip-the-editor, inner frames, and overflow panes. If one-click is
on, the icon starts a capture instead of opening the menu. **Scroll overflow
panes** is on by default: when the page itself does not scroll, Longshot
captures the main `overflow: auto` feed instead, if it is at least half the
window wide. A narrower scrolling box (one column of a dashboard) is part of
the page, so the page is captured as shown. Turn on **Lengthen panes in
place** to keep the whole page and stretch the pane or box to its full
length where it sits, for any width (it must still cover a quarter of the
window).

## CLI (optional)

Package: `@craigcossairt/longshot`. The command is `longshot`.

```
npm install -g @craigcossairt/longshot
longshot --url https://example.com --full-page --out capture.png
```

From a clone:

```
npm install
npx longshot --url https://example.com --full-page --out capture.png
```

See [cli/README.md](cli/README.md) for engines, exit codes, and `--cdp`.

### API: capture a page your script already holds

A Playwright script that signs in on its own can hand Longshot the signed-in
page. Longshot never launches, closes or (without `url`) navigates it, and
restores its scroll, styles and viewport afterwards, even on failure.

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

`captureFullPage` is an alias. The page must be Chromium; it may come from your
own Playwright install. See [cli/README.md](cli/README.md#api-capture-a-page-you-already-hold).

### Signed-in pages without a debug port

The CLI can start signed in from a Playwright storage-state file instead of
attaching over `--cdp`, which leaves a debugging port open to every local
process: `longshot --url … --storage-state state.json`. The file's contents
are never printed, and an unreadable file stops the run instead of capturing
signed out. Details in [cli/README.md](cli/README.md#signed-in-pages-without-a-debug-port).

### Guards

- `--allow-host` / `allowHosts`: refuse (exit 7) if the URL, any redirect, or
  the final URL is off the list. A guard against your own mistakes, not a sandbox.
- `--wait-stable` / `waitStable`: capture only after fonts are ready and the
  DOM and scroller sizes have stopped changing. Exit 6 if the page never
  settles, instead of capturing it half drawn.

Also new in 1.6.0: `finalUrl` and `scroller` in every result and verdict,
`--color-scheme`, `--reduced-motion`, repeatable `--hide` and `--wait`,
`--whole-shell` for app shells with a fixed sidebar, and `--engine grow` for
pages that redraw on scroll.

New in 1.7.0, for `engine: "grow"` in the API: `growMinHidden` grows panes
that hide less than 50px, and `beforeScreenshot(page, info)` runs at the
final window size just before the shot (to wait for charts, or to refuse the
capture). A pane with a fixed height that does not follow the window is now
captured at the original size with a warning, instead of growing to the cap.
Details in [cli/README.md](cli/README.md#grow-options-in-the-api).

New in 1.9.0, for `--engine grow` / `engine: "grow"`: the pane is chosen by
how much it hides below, so a wide table inside it no longer takes its place
and leaves the capture one screen tall. Grow also keeps going until every
page-sized scroller (a sidebar whose links run past the window, say) shows
its end, within `--grow-max`.

Also new in 1.9.0: tiled captures (and the extension) follow an inner pane
only when it is at least half the window wide. A narrower scrolling box is
part of the page, which is captured as shown. `--whole-shell`, grow and the
extension's **Lengthen panes in place** still follow a box of any width and
lengthen it in place.

## Privacy

See [PRIVACY.md](PRIVACY.md). Screenshots are not uploaded. Feedback you send
from the editor goes only to the maintainer.

## License

[MIT](LICENSE)
