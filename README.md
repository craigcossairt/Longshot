# Longshot

Capture a whole web page, a single feed, or a dashboard with several scrolling
columns. Longshot can expand each panel in place and show sticky headers just once.

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/longshot/gkaoeipigooogdfefdpnllcaejbejlgj) · [Record your screen](#record-a-tab-window-or-screen) · [CLI and API](#cli-optional) · [Privacy](#privacy)

<picture>
  <source media="(max-width: 520px)" srcset="https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/web-store/small-promo.png">
  <img src="https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/web-store/marquee.png" width="100%" alt="A mountain lake framed by Longshot’s capture selection">
</picture>

## What it does

- **Browser extension** — Take and edit screenshots, or record a tab, window,
  or screen. Longshot saves your captures locally.
- **Node.js CLI and API** — Automate screenshots, compare them with a baseline,
  or capture a page in an existing Playwright session. Screen recording is
  available in the extension only.

Try the CLI with Node.js 22 or newer and Chrome installed.

```sh
npx @craigcossairt/longshot --url https://example.com --full-page --out capture.png
```

### Annotate a screenshot

Press **Alt+Shift+L** to capture a full page. In the editor, crop the image,
highlight a passage, circle a detail, draw an arrow, or add text and stamps.
Copy the result or save it as PNG, JPEG, WebP, or PDF.

![Longshot editor with a circled sunrise time and an arrow pointing from the note “Meet at the lake”](https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/web-store/01-annotate.png)

Zoom to fit the page or choose a scale from 15% to 200%. Undo and redo
let you revise your annotations before exporting.

**Redact** covers sensitive details with a solid box in copies and exports.
The editable original stays in **Files** so you can move or undo the box.
Delete the saved screenshot to remove that original.

## Install in Chrome or Brave

[Install Longshot from the Chrome Web Store](https://chromewebstore.google.com/detail/longshot/gkaoeipigooogdfefdpnllcaejbejlgj).
Pin Longshot to the toolbar for quick access to screenshots and screen recording.
Right-click the icon and choose **Options** to set the file format and save
folder, skip the editor, or include inner frames and scrolling panes. With
one-click capture enabled, clicking the icon starts a capture immediately.

### Install unpacked

To run Longshot from source or test local changes, use Developer mode.

1. Clone this repo or [download and unzip the source](https://github.com/craigcossairt/Longshot/archive/refs/heads/main.zip).
2. Open `chrome://extensions` or `brave://extensions`.
3. Turn on Developer mode.
4. Choose **Load unpacked** and select the `extension/` folder containing `manifest.json`.

To update an unpacked installation, replace the files in the same extension
folder and reload Longshot in the browser's extension manager. Keep the
existing installation for access to its local history. Refresh any Longshot
tabs left open during the update.

### Choose an area

Choose **Visible viewport** for everything currently on screen. For a smaller
capture, choose **Select an area** and drag around the part you want.
Press **Esc** to cancel.

![A selection box around the Ember Pass illustration, leaving the other two cards outside the capture](https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/web-store/04-area.png)

### Capture a dashboard

Choose how to handle scrolling panels in the toolbar menu, then click
**Capture full page**. The choice applies to this capture only.

![Longshot highlights three separately scrolling columns on a project board so you can pick one to expand](https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/web-store/03-scroll.png)

| Choice | Result |
| --- | --- |
| Auto | Expand a single main feed. Keep the layout when several columns scroll independently. |
| Preserve layout | Scroll the document and leave panels at their current positions. |
| Expand selected pane | Click one highlighted panel, or use Tab and Enter. Escape cancels. |
| Expand all panes | Expand visible, independent lists in their original columns. Each panel moves down to make room for the one above it. |

To make **Expand all panes** the default, enable both **Scroll overflow panes**
and **Lengthen panes in place** in Settings. **Visible viewport** leaves
embedded frames and panels at their current sizes.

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
   in Chrome. Play the result, choose **Download WebM**, or delete it.
   If the tab closes unexpectedly, Longshot may be able to recover the
   part it already saved.

![A saved tab recording open in Longshot’s video player with playback controls and a Download WebM button](https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/web-store/02-record.png)

The browser asks what to share each time. Audio options depend on the source
and operating system. Recordings stay in **Files → Recordings** until you
delete them. The 50-image limit applies only to screenshots.

### Organize and share screenshots

Open **Files → Screenshots** to search by title, address, or note. Select
one or more screenshots to copy, download, or export together.

![Longshot Files showing saved screenshots, notes, and three selections ready to export](https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/web-store/05-files.png)

- **Copy** puts one screenshot on the clipboard as is. Select several to
  combine them into one image with numbered captions, titles, and notes.
- **Export bundle** saves numbered images and an `index.md` with their
  page links and notes. Use this for selections too tall for the clipboard.
  The bundle goes to your chosen folder or a Downloads subfolder.
- **Settings** lets you enable one-click toolbar capture or skip the editor
  and copy or download each screenshot automatically.

## CLI (optional)

Install [@craigcossairt/longshot](https://www.npmjs.com/package/@craigcossairt/longshot)
for the `longshot` command and the JavaScript API. The CLI uses your installed
Chrome by default.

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
See [cli/README.md](https://github.com/craigcossairt/Longshot/blob/main/cli/README.md) for examples and exit codes.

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
own Playwright install. See [cli/README.md](https://github.com/craigcossairt/Longshot/blob/main/cli/README.md#api-capture-a-page-you-already-hold).

### Signed-in pages without a debug port

The CLI can start signed in from a Playwright storage-state file instead of
attaching over `--cdp`, which leaves a debugging port open to every local
process: `longshot --url … --storage-state state.json`. The file's contents
are never printed, and an unreadable file stops the run instead of capturing
signed out. Details in [cli/README.md](https://github.com/craigcossairt/Longshot/blob/main/cli/README.md#signed-in-pages-without-a-debug-port).

### Guards

- `--allow-host` / `allowHosts`: refuse (exit 7) if the URL, any redirect, or
  the final URL is off the list. A guard against your own mistakes, not a sandbox.
- `--wait-stable` / `waitStable`: capture only after fonts are ready and the
  DOM and scroller sizes have stopped changing. Exit 6 if the page never
  settles, instead of capturing it half drawn.

### Pages with scroll animations

Full-page captures settle headings, cards and pictures that move with the
scroll position, and show large sticky pictures once. The CLI's `--fast`
option shortens the pauses between tiles on pages that load promptly. See
[the CLI notes](https://github.com/craigcossairt/Longshot/blob/main/cli/README.md#pages-with-scroll-animations).

### Pages that redraw while scrolling

Try `--engine grow --panes all` for a dashboard that redraws on scroll.
Grow increases the viewport height so the browser can show multiple lists
in one shot. A fixed-height panel may remain clipped. Use `--require-complete`
to catch this, or use the default tiled engine to scroll that panel.

In the API, `beforeScreenshot(page, info)` runs at the final viewport size
so you can wait for a chart to finish drawing. See the
[grow options](https://github.com/craigcossairt/Longshot/blob/main/cli/README.md#grow-options-in-the-api).

## Image quality

Longshot also supports AVIF export when the browser can encode it.
Downloading an unchanged capture preserves its original bytes. Edited
images and PDFs honor the capture's file-size limit. The editable source
and clipboard keep their full resolution.

## Privacy

The toolbar or shortcut grants temporary access to the selected tab for
screenshots. Files keeps up to 50 recent screenshots with their page titles,
addresses, notes and editable originals in this browser profile. Screen
recordings and any audio you choose stay in a separate local library.
Preferences can sync through Chrome. See the [extension privacy policy](https://github.com/craigcossairt/Longshot/blob/main/PRIVACY.md).
Feedback opens a blank
[GitHub issue](https://github.com/craigcossairt/Longshot/issues/new). Issues are public.
Leave out private information and screenshots.

## Support Longshot

<a href="https://ko-fi.com/craigcossairt"><img src="https://raw.githubusercontent.com/craigcossairt/Longshot/main/docs/ko-fi.avif" width="180" alt="Support Longshot on Ko-fi"></a>

## License

[MIT](https://github.com/craigcossairt/Longshot/blob/main/LICENSE)
