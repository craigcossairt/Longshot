# Longshot 1.10.0

## Dashboards and long pages

**Full page** now has a pane menu. Select **Preserve layout** to leave
scrolling boxes as shown, **Expand selected pane** to click a specific list,
or **Expand all panes** to capture independent lists in their columns.
Keyboard selection supports Tab, the arrow keys, Enter and Escape.

An existing **Lengthen panes in place** preference selects all independent
panes when **Scroll overflow panes** is enabled. The popup shows the saved
choice. A one-time override leaves those settings alone. Auto keeps the
layout when no single feed is dominant.

The capture engine measures where scrolling actually landed and checks
tile coverage. It handles snapping, clipped list windows and late arrivals.
It rechecks earlier panels for new rows after scrolling their neighbours.
Retries are limited so a live feed can finish. The editor and Files flag
partial captures. A live feed can still change between tiles.

Settings, Files and the editor support full-page capture. Visible viewport
leaves frames and the page layout alone.

## Local history and exports

Only a capture ID is kept in the shortcut to the newest item. Startup
removes redundant image copies from older versions. Deleting a capture or
evicting it from Files clears its shortcut.

An unchanged image downloads with its original bytes. Edited images and
PDFs use the capture's quality and file-size settings. The editable source
and PNG clipboard copy keep their resolution.

## CLI and API

- Use `--full-page --panes all` or `--pane-selector "#matches .panel-body"`
  to expand panels. `--engine grow` also follows short stacked panels.
- Results and verdicts include `panes`, `complete` and `warnings`.
  `--require-complete` returns exit code 8 for partial captures. The image
  stays available. The API exposes the partial result as `error.result`.
- Use `--strict` for byte and grid comparison, `--threshold` to change
  the grid tolerance, or repeat `--check-region x,y,width,height` for exact
  output-pixel checks. `--diff changes.png` highlights changed pixels.
- `--batch` reuses one browser across URLs and viewport sizes.
  `--manifest` names the results file. A previous manifest can be a baseline.
- The CLI reserves image and verdict names together. A PDF and PNG with
  the same requested stem both keep their comparison reports.
- If Chromium briefly cannot supply a screenshot, Longshot retries that
  frame once. A page navigation cancels the retry.

See the [CLI guide](../cli/README.md) for examples and compatibility details.
No new extension permissions or dependencies are required.

## Updating an unpacked extension

Replace the files in the existing extension directory and reload Longshot
on the browser's extensions page. Refresh any already open Longshot tabs.
Keeping the existing installation preserves access to its local history.
