# Contributing

The unpacked Chrome/Brave extension is `extension/`. Load that folder in
Developer mode. After changing files there, reload the extension.

Shared capture logic lives in `extension/core/` (no `chrome.*`). The headless
CLI in `cli/` imports that core. The npm package is `@craigcossairt/longshot`,
published from the repo root so `cli/` and `extension/core/` ship together.
There is no website to run. `vercel.json` is tracked only so the leftover
Vercel project skips every deploy (`ignoreCommand: exit 0`). Do not add a
build command. Local studio leftovers (`src/`, `public/`, `scripts/`) stay on
disk and ignored.

## Tests

```
npm test
npm run test:extension
node tools/check-manifest.mjs
npm run check:package
```

The npm scripts limit simultaneous test files so a high CPU count does not
launch a browser for every test file at once.
The CLI tests use the installed Chrome unless `LONGSHOT_CHANNEL=chromium`. The
extension tests load `extension/` into Playwright's Chromium (branded Chrome
ignores `--load-extension`), so they need `npx playwright install chromium`.

`npm run check:package` packs and installs the actual npm tarball in a temporary
directory, then captures a document and a four-panel dashboard with its
installed command and exercises the public API.
It prefers dependencies cached by `npm ci`, fetching registry metadata when a
fresh runner needs it. The Playwright version stays pinned to the release lockfile.
Use the extension Playwright harness for behavioral browser checks; no website
dev server or app build is required. Save review screenshots in `screenshots/`.
For capture tests, use `openPopup(ext)` or `clickAction(ext)` after navigating
the active tab. These invoke Chromium's toolbar action, which grants temporary
access to that tab. Opening the popup URL alone does not grant access.

## Chrome Web Store package

Run the checks above on a clean, committed revision. From the repository root,
create the upload directly from the tracked extension tree. This puts
`manifest.json` at the archive root, uses forward slashes on Windows, and
excludes local files and the CLI.

```
node -e "require('node:fs').mkdirSync('artifacts', {recursive: true})"
git -c core.autocrlf=false archive --format=zip -o artifacts/longshot-extension.zip HEAD:extension
```

Verify the unzipped extension before uploading. Check the version in
`extension/manifest.json` against the last store upload. The npm package has
its own version and release process.

The README shared by GitHub and npm uses the five Chrome Web Store screenshots and
two promotional images in `docs/web-store/`. Keep `docs/Longshot Editor Example.png`
in sync with `01-annotate.png` for older npm releases that link to that path.
The separate `node tools/readme-shot.mjs` demo writes `docs/editor.png`.

The support button is the blue image from [Ko-fi’s creator kit](https://more.ko-fi.com/brand-assets).
Keep it as a static link. If the destination changes, update the README,
`.github/FUNDING.yml` and the npm `funding` URL together.

## Pull requests

Keep changes scoped. Match the existing dark UI (cream primary, no extra
palette). Do not add accounts, analytics, or a public inbox in Settings.
Do not change capture output while extracting or sharing core code.
