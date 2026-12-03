# Longshot 1.10.0

A scrolling box that is only one part of a page no longer takes over a
full-page capture, and the extension can lengthen a pane in place. Captures
still stay on your device; there is no telemetry and nothing is uploaded.

## Changed in the extension, CLI and API

- **A pane must be at least half the window wide to stand in for the page.**
  When the document does not scroll, a full-page capture follows an inner
  scrolling pane. Until now any pane covering a quarter of the window would
  do, so on a dashboard with three columns, one scrolling box (a list of
  recent items, say) took the whole capture: the extension drew it below the
  top bar at the left edge, with the other columns gone and white space to the
  right. A box narrower than half the window is now part of the page, and the
  page is captured as shown, like a screen snip. Its hidden rows are not
  captured; use the option below, or `--whole-shell` in the CLI, for those.
  Panes that fill most of the page (Gmail, Notion and similar app shells) are
  captured as before.

## Added in the extension

- **Lengthen panes in place** (Options, below Scroll overflow panes; off by
  default). Keeps the whole page and stretches the scrolling pane or box to
  its full length where it sits, for a pane of any width. The rest of the page
  is lengthened with it at its most even band of rows beside the pane (between
  nav items, say), so content pinned to the top and bottom of a side column
  stays at the top and bottom. This is what `--whole-shell` does in the CLI.

## Unchanged

- `--whole-shell` and `--engine grow` still follow a pane or box of any width.
- `OVERFLOW_POLICY` in `extension/core` gains `minWidthRatio` (0.5). The
  overflow installer's `find()` takes `anyWidth: true` to ignore it, and
  `compositeShell` joins `compositeModal` in the core exports.

## Install

**Extension:** download `longshot-extension.zip`, extract it, and load the
extracted folder unpacked in Chrome or Brave. To upgrade, replace the files in
your existing extension directory and reload that installation. Keep its current
directory and do not remove the installation, so saved captures (and their
notes) remain accessible. No Chrome Web Store listing is published.

**CLI and API:** `npm install @craigcossairt/longshot@1.10.0`
(`-g` for the command only).

The GitHub release also includes the npm tarball and SHA-256 checksums.
