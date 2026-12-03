# Longshot 1.7.0

Two options for `engine: "grow"` in the API, and a fix for panes that do not
follow the window. Captures still stay on your device; there is no telemetry
and nothing is uploaded.

## Added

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
than one hash from run to run on 1.6.0 too. `extension/core` is unchanged; the
extension manifest moves to 1.7.0 to match the package.

## Install

**CLI and API:** `npm install @craigcossairt/longshot@1.7.0`
(`-g` for the command only).
