# Longshot 1.8.0

A highlighter in the editor, and Copy for one or several captures in Files.
Captures still stay on your device; there is no telemetry and nothing is
uploaded.

## Added in the extension

- **Highlighter** in the editor, after Pen. It draws a see-through marker
  stroke that tints the page and leaves dark text readable; hold Shift for a
  straight stroke along a line of text. The stroke is about one line of text
  wide at any device pixel ratio (1/60 of the image width, at least 16px).
  It uses the selected color, except that picking it with white or black
  selected (neither would show) switches to yellow. Strokes select, move,
  recolor, delete and undo like pen strokes.
- **Copy in Files.** One selected capture copies as itself. Several copy as
  one image, the clipboard's limit, in list order: each capture under a
  numbered caption with its title and its note (or page address when it has
  none). Copies use the exported image, so annotations and redactions are
  included and the editable original never is. A selection that would have
  to shrink below half size to fit one image is refused, with a pointer to
  Export bundle.

## Unchanged

The CLI, the API and `extension/core` are unchanged from 1.7.0; the package
version moves to 1.8.0 with the extension.

## Install

**Extension:** download `longshot-extension.zip`, extract it, and load the
extracted folder unpacked in Chrome or Brave. To upgrade, replace the files in
your existing extension directory and reload that installation. Keep its current
directory and do not remove the installation, so saved captures (and their
notes) remain accessible. No Chrome Web Store listing is published.

**CLI and API:** `npm install @craigcossairt/longshot@1.8.0`
(`-g` for the command only).

The GitHub release also includes the npm tarball and SHA-256 checksums.
