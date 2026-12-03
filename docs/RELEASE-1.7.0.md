# Longshot 1.7.0

A redact tool, notes, search and bundle export in the extension; two options
for `engine: "grow"` in the API, and a fix for panes that do not follow the
window. Captures still stay on your device; there is no telemetry and nothing
is uploaded.

## Added in the extension

- **Redact** in the editor, between Arrow and Text. It draws an opaque box;
  downloads, copies, PDFs and bundles contain only the box, never what it
  covers. The editable original stays in this browser's Files, so the box can
  be moved or undone later. There is no blur or pixelate, because both can
  leave covered text readable.
- **Notes in Files**: one line per capture, saved on Enter or when you click
  away. An editor open on the same capture never overwrites a note typed in
  Files, and a note that fails to save is marked and retried.
- **Search in Files** by title, page address or note. Select all takes only
  the rows shown, and the count says when selected rows are hidden by the
  search.
- **Export bundle**: the selected captures as one folder of numbered images
  (annotations and redactions included) plus an `index.md` listing each file
  with its page, size, date and note. Point a coding agent at the folder to
  work through all of them. It goes to your chosen folder, or to a Downloads
  subfolder without a dialog per file. Export stops if a note has not saved.

## Added in the API

- **`growMinHidden`** (whole CSS px, default 50). A pane must hide at least
  this much before grow follows it. Until now the 50px minimum every engine
  uses to choose a pane also applied to grow, so a pane hiding 30px was not
  grown and its last 30px were cut off. Set it as low as `1`. Other engines
  keep the 50px minimum.
- **`beforeScreenshot(page, info)`**, an async function awaited once, after
  any grow steps and their animation frames, at the final window size, right
  before the screenshot. `page` is the object passed to `captureOnPage`;
  `info` is `{ width, height, original: { width, height }, hidden }`. Wait for
  charts to finish drawing at the new size, or throw to refuse the capture.
  A thrown error reaches the caller as the same object, with the viewport and
  page state restored. If the page grew during the hook, Longshot measures
  again and grows within `growMax`; the hook is not called again. That
  includes a pane that hid too little to be chosen before the hook and was
  filled by it: Longshot looks for the pane again after the hook.

Both are validated with the other options: each applies only to
`engine: "grow"`, `growMinHidden` must be a positive whole number and
`beforeScreenshot` a function, otherwise the call fails with code 2 before
touching the page. The CLI does not have them.

## Changed

- **Grow stops when the pane does not follow the window.** When a grow step
  leaves as much hidden as before (a pane with a fixed height in px), grow puts
  the viewport back to its original size, captures at that size, and warns
  that the pane (or page) did not follow the window. 1.6.0 kept growing to
  `growMax`, which gave a tall, mostly empty image that still cut the pane off.

  The same applies to a document whose hidden height keeps pace with the
  window, such as a `100vh` banner with content below it. 1.6.0 grew such a
  page step after step (to 4900px at 1440x900) and still hid the content
  below the stretched banner; 1.7.0 captures the original window with the
  warning. Use the tiled engine for those pages.

- **Panes sized in `vh` grow in fewer steps.** Grow measures how much each
  step showed and sizes the next one to match, so a `calc(50vh + 90px)` pane
  takes two or three steps instead of running out at eight. When rounding
  leaves a step with nothing gained after earlier progress, grow tries one
  larger step before deciding the pane is stuck.

## Unchanged

Tiled, native and whole-shell output, and grow output on pages that already
captured fully, are byte-identical to 1.6.0 on the sticky, overflow, tall,
app-shell, sidebar, modal and late-chart fixtures at 800x600 and 1440x900.
The one exception is grow on the 40,000px tall fixture, which produces more
than one hash from run to run on 1.6.0 too. In `extension/core`, the
Downloads folder rule moved into an exported `downloadFolder(settings)` so
bundles share it; `filename()` returns the same names as before. The
extension manifest moves to 1.7.0 to match the package.

## Install

**CLI and API:** `npm install @craigcossairt/longshot@1.7.0`
(`-g` for the command only).

**Extension:** download `longshot-extension.zip`, extract it, and load the
extracted folder unpacked in Chrome or Brave. To upgrade, replace the files in
your existing extension directory and reload that installation. Keep its current
directory and do not remove the installation, so saved captures (and their
notes) remain accessible. No Chrome Web Store listing is published.

The GitHub release also includes the npm tarball and SHA-256 checksums.
