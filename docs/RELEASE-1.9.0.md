# Longshot 1.9.0

Two fixes to `--engine grow` (`engine: "grow"` in the API) for pages with more
than one scroller. Captures still stay on your device; there is no telemetry
and nothing is uploaded.

## Changed in the CLI and API

- **Grow picks its pane by hidden height.** Panes were scored on hidden height
  and hidden width together, so a table running off to the side in its own
  scroller inside the page's pane could outscore the pane. Grow then followed
  the table, which hides nothing below, and captured the page one screen tall.
  Grow only adds height, so it now scores panes by hidden height alone. For a
  full-height pane hiding 1000px that holds a table 4000px wider than the pane,
  the capture is now 1000px taller than the window and `scroller` names the
  pane.
- **Grow follows every page-sized scroller.** It used to measure the document
  and the one chosen pane, so a second scroller (a sidebar whose links run past
  the window) kept its tail hidden. Grow now continues until no visible element
  that scrolls vertically, is at least half the window tall and hides at least
  `growMinHidden` (default 50px) hides anything, within `--grow-max`. With a
  content pane hiding 1100px and a sidebar hiding 1150px, the capture is 1150px
  taller than the window and shows the sidebar's last item.
- A second scroller that does not follow the window (a fixed height in px) is
  left as it is, and grow sizes the window for the rest. The result's
  `warnings` (and stderr) name it:
  `engine grow left 1150px hidden in nav#sidebar: it did not follow the window`.
  A step of 16px or more that shows nothing more of such a scroller drops it
  at once, so a part-speed step sized for it cannot run on to `--grow-max`.
  The document or chosen pane not following the window still stops grow and
  captures at the original size, as in 1.7.0.

## Unchanged

- The tiled and native engines, and the extension, choose panes as before:
  hidden width still counts. `OVERFLOW_POLICY` in `extension/core` gains a
  `vertical` flag, off by default; grow turns it on.
- `scroller` in results and verdicts still reports the one chosen pane.
- Grow still keeps the viewport width; content to the side is cut off. The
  width warning now also counts a wide table in a sideways scroller of its
  own (at least half the window wide, hiding `growMinHidden` or more, 50px
  by default), so the example
  above warns that 4000px to the side is not captured.

## Install

**Extension:** download `longshot-extension.zip`, extract it, and load the
extracted folder unpacked in Chrome or Brave. To upgrade, replace the files in
your existing extension directory and reload that installation. Keep its current
directory and do not remove the installation, so saved captures (and their
notes) remain accessible. No Chrome Web Store listing is published.

**CLI and API:** `npm install @craigcossairt/longshot@1.9.0`
(`-g` for the command only).

The GitHub release also includes the npm tarball and SHA-256 checksums.
