# Longshot

<p>
  <img src="https://raw.githubusercontent.com/craigcossairt/Longshot/main/extension/icons/icon128.png" alt="Longshot icon" width="72" height="72" />
</p>

Capture a long page, a single feed, or a dashboard with several scrolling
columns. Longshot keeps sticky headers once and can expand each panel where
it sits. The extension also records a tab, window, or screen. Captures stay local.

Two ways to run it, one capture engine behind both:

- **Browser extension** for Chrome and Brave. Record a video or take a
  screenshot to crop, annotate, copy or export. See [Install](#install-unpacked).
- **Headless CLI** (`@craigcossairt/longshot`) for scripts, CI, and coding
  agents. See [CLI](#cli-optional).

There is no website to run.

<p>
  <img src="https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/Longshot%20Editor%20Example.png" alt="Longshot editor example" width="1100" />
</p>

## What it does

- Full page, visible viewport, or drag to select an area
- Screen recording with optional shared audio and microphone, pause, playback, and WebM download
- Sticky headers hidden after the first tile so they are not repeated
- Capture one scrolling list or all independent panes, including stacked panels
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

1. Clone this repo or [download and unzip the source](https://github.com/craigcossairt/Longshot/archive/refs/heads/main.zip).
2. Open `chrome://extensions` or `brave://extensions`.
3. Turn on Developer mode.
4. Choose **Load unpacked** and select the `extension/` folder containing `manifest.json`.

Right-click the toolbar icon → **Options** for format, folder, one-click
capture, skip-the-editor, inner frames, and overflow panes. If one-click is
on, the icon starts a capture directly. To update an unpacked installation,
replace the files in the same extension folder and reload Longshot in the
browser's extension manager. Keep the existing installation for access to its
local history. Refresh any Longshot tabs left open during the update.

### Capture a dashboard

The popup lets you override the saved setting for one **Full page** capture.

| Choice | Result |
| --- | --- |
| Auto | Expand a single main feed. Keep the layout when several columns scroll independently. |
| Preserve layout | Scroll the document and leave panels at their current positions. |
| Expand selected pane | Click one highlighted panel, or use Tab and Enter. Escape cancels. |
| Expand all panes | Expand visible, independent lists in their original columns. Each panel moves down to make room for the one above it. |

To make **Expand all panes** the default, enable both **Scroll overflow panes**
and **Lengthen panes in place** in Settings. Choose **Visible viewport** for a
single shot of exactly what's on screen, including iframes at their current sizes.

Longshot rechecks the page size while capturing. The editor and Files flag
partial captures if content keeps growing, a section is unreachable, or a
nested or overlapping list cannot be included. If you skip the editor, look
for **!** on the toolbar. Live data can change between tiles. A complete result
means the requested scroll area was covered, with no guarantee that all rows
represent the same instant.

### Record a tab, window, or screen

1. Choose **Record screen** in the toolbar menu. With one-click capture on,
   use the video camera in Settings or open **Files → Recordings**.
2. Leave both sound options off for a silent recording. To narrate, check
   **Microphone**. For tab or system sound, check **Tab or system audio**
   and enable sound in Chrome's picker when offered.
3. Choose **Start recording** and select what to share in the browser.
   Keep the recorder tab open. Pause and resume there. While paused the
   source is still shared with Longshot.
4. Choose **Stop recording** in the recorder or toolbar menu, or stop sharing
   in Chrome. Play the result, **Download WebM** or delete it. The recording
   stays in this profile until deleted. If the tab closes unexpectedly,
   previously saved portions may be available as a partial recording.

The recorder is part of the browser extension. It uses a fresh sharing
prompt each time and follows the browser's available sources and audio options.
Screenshot resizing, automatic downloads and the 50-image limit apply only
to screenshots.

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

For a dashboard, use `--full-page --panes all --require-complete` or expand a
single list with `--pane-selector "#recent .panel-body"`. Each CLI capture
gets its own verdict with per-panel coverage and warnings. A required but
incomplete capture returns exit code 8 and keeps the image for inspection.

Compare a baseline with `--strict`, customize the changed-cell tolerance with
`--threshold`, or check exact pixels in a rectangle with `--check-region`.
Add `--diff changes.png` for a highlighted image. For a set of URLs and screen
sizes, `--batch` reuses a browser and writes a results manifest.
See [cli/README.md](cli/README.md) for examples and exit codes.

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

### Pages that redraw while scrolling

Try `--engine grow --panes all` for a dashboard that redraws on scroll.
Grow increases the viewport height so the browser can show multiple lists
in one shot. A fixed-height panel may remain clipped. Use `--require-complete`
to catch this, or use the default tiled engine to scroll that panel.

In the API, `beforeScreenshot(page, info)` runs at the final viewport size
so you can wait for a chart to finish drawing. See the
[grow options](cli/README.md#grow-options-in-the-api).

## Image quality

Downloading an unchanged capture preserves its original bytes. Edited
images and PDFs honor the capture's file-size limit. The editable source
and clipboard keep their full resolution.

## Privacy

The toolbar or shortcut grants temporary access to the selected tab for
screenshots. Files keeps up to 50 recent screenshots with their page titles,
addresses, notes and editable originals in this browser profile. Screen
recordings and any audio you choose stay in a separate local library.
Preferences can sync through Chrome. See the [extension privacy policy](PRIVACY.md).
Feedback opens a blank
[GitHub issue](https://github.com/craigcossairt/Longshot/issues/new). Issues are public.
Leave out private information and screenshots.

## License

[MIT](LICENSE)
