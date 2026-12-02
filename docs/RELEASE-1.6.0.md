# Longshot 1.6.0

Longshot can now be the camera inside your own signed-in Playwright script,
and the CLI can do the same job without a debugging port. Captures still stay
on your device; there is no telemetry and nothing is uploaded.

1.5.0 was prepared but never published to npm, so this release also carries
everything listed in [RELEASE-1.5.0.md](RELEASE-1.5.0.md).

## Added

- **Public API.** `import { captureOnPage } from "@craigcossairt/longshot"`
  (alias `captureFullPage`) captures a Playwright Page the caller already holds.
  It works with a Page from the caller's own Playwright install, never launches,
  closes or (without `url`) navigates it, changes the viewport only when asked,
  and restores scroll positions, its stylesheet and hidden elements on success
  and on failure. The package now has an `exports` map; the `longshot` command
  is unchanged.
- **`finalUrl` and `scroller`** in every result, JSON line and verdict, so a
  caller can assert that a capture followed the inner content pane. Baselines
  from 1.5.0 and earlier still compare, with a note that these fields were not
  checked.
- **`--storage-state <file>`** starts signed in from a Playwright storageState
  file. Its contents are never printed; an unreadable file stops the run (exit 2).
  Not combinable with `--cdp`.
- **`--color-scheme light|dark`** and **`--reduced-motion`**.
- **`--hide <css>`** (repeatable), applied through the capture's inspector
  stylesheet so strict-CSP pages work, and removed afterwards.
- **Repeatable `--wait`** (delays and selectors, in order) and
  **`--wait-stable <ms>`**: capture only once fonts are ready and the DOM and
  scroller sizes have stopped changing. Exit 6 if the page never settles.
- **`--allow-host <host>`** (repeatable): refuse before navigation, on any
  redirect hop, after waiting, and after capture if the page is off the list.
  Exit 7. A guard against mistakes, not a sandbox.
- **`--whole-shell`**: for app shells whose content scrolls in an inner pane,
  keep the surrounding frame (top bar, nav rail) once and the pane at full height.
- **`--engine grow`**: enlarge the viewport until the page or pane hides
  nothing, then take one screenshot, for charts that replay animations on
  scroll. Capped by `--grow-max` with a warning.

## Unchanged

Capture output for existing flags is byte-identical to 1.5.0 on the sticky,
overflow and tall fixtures, with both engines. Playwright remains a regular
dependency, so CLI users install nothing new; the API path does not load it.
The extension behaves as in 1.5.0; its version moves to 1.6.0 to match the
package. `extension/core/overflow.js` only gains read-only `describe()` and
`metrics()`, which the CLI uses to report the scroller.

## Install

**CLI and API:** `npm install @craigcossairt/longshot@1.6.0`
(`-g` for the command only).

The GitHub release also includes the npm tarball and SHA-256 checksums.

## Validation

Core and CLI suites pass, including new tests for the API, the host guard
(redirect chains, look-alike and trailing-dot hosts, userinfo, IPv6, `file:`),
storage-state handling, wait-stable timeouts, restoration after failures, and
app-shell captures. Both guards were mutation-checked: breaking each one fails
exactly the tests written for it. The packed tarball was installed and its
API import and command exercised away from the source checkout.
