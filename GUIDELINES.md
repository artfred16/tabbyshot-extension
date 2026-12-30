# Development Guidelines

Conventions and workflows for working on **Tabbyshot**. For the architecture map and
load-bearing invariants, see `CLAUDE.md`; for the user-facing overview, `README.md`.

## Ground rules

- **No build step, no framework, no package manager.** Plain ES2020+ JavaScript with
  HTML/CSS, loaded as an unpacked MV3 extension. Don't introduce a bundler, TypeScript, or
  `node_modules`. Editing a file *is* the change.
- **No new runtime dependencies.** The only third-party code is the two vendored libraries
  in `lib/` (JSZip, pdf-lib), loaded locally. Don't add a CDN, an npm dep, or a remote
  resource. (`node` / `python3` are dev tooling only — never required at runtime.)
- **Preserve the privacy invariants in `CLAUDE.md`.** Nothing leaves the device; no
  network calls, analytics, remote code, or external assets. These are asserted in the
  published privacy policy — a change that breaks one must be flagged, not landed quietly.
- **Keep permissions minimal.** Every entry in `manifest.json` `permissions` /
  `host_permissions` is justified in the Web Store listing and the privacy policy. Adding
  one triggers stricter review and a policy update — get explicit sign-off first.

## Code style

- **2-space indentation**, semicolons, double-quoted strings — match the existing files.
- Prefer **small `async/await` functions** over callback chains; the codebase already
  wraps `chrome.*` callback APIs in promises (e.g. `cmd`, `frameEval`, `captureTab`).
- Vanilla DOM only (`document.querySelector`, `addEventListener`) — no jQuery/helpers
  beyond the tiny `$` aliases already present.
- **Match the surrounding comment density.** Comments explain *why* (the debugger block,
  the partitioned-storage cookie problem, the 16384 cap), not *what*.
- Guard `chrome.*` calls that can reject (debugger attach/detach, DNR updates) with
  try/catch and sensible fallbacks, as the existing code does.
- Keep `background.js` (service worker), `results.js` (capture/preview/export), and
  `popup.js` (launcher) responsibilities separate — see the file map in `CLAUDE.md`.

## Storage & job lifecycle

- `chrome.storage.local` holds `viewports`, `options`, and short-lived `vs-job-<id>`
  records. A job is `{ tabId, url, title, viewports, options, ts }` — **no screenshot
  pixels**. `results.js` consumes and deletes its job on load; `popup.js` (`pruneOldJobs`)
  drops jobs older than ~5 minutes.
- `chrome.storage.session` holds only `vsBlocked` (host names where the debugger was
  blocked). No URLs, cookies, or page content.
- Screenshots live only in the in-memory `state.shots` array until the user clicks
  Download (local blob URLs via `chrome.downloads`). Don't persist pixels to storage.

## Adding a viewport preset

Edit `DEFAULT_VIEWPORTS` in `viewports.js`. Each entry is
`{ name, width, height, deviceScaleFactor, mobile, enabled }`. Users can also add custom
viewports at runtime; the list persists in `chrome.storage.local`. Defaults are restored
via the "reset defaults" control.

## Manual test checklist

First run the unit tests (Node's built-in runner, no `npm install`):

```bash
node --test 'test/*.test.js'
```

They load each script into a `vm` context with an in-memory `chrome.*` stub and a tiny fake
DOM (`test/harness.js`). Add a regression test next to any fix. Then load the unpacked
extension (`chrome://extensions` → Developer mode → Load unpacked → this folder) and verify:

1. **A plain page** (e.g. `https://example.com`) captures across 2–3 viewports → preview →
   Images / ZIP / PDF all download.
2. **A logged-in page** still renders logged-in (exercises the cookie re-injection / iframe
   engine).
3. **A page with a cookie banner** — confirm "auto-hide cookie banners" and "hide floating
   bars" remove it.
4. **With an iframe-injecting extension installed** (e.g. LastPass) — confirm it falls back
   to the iframe engine instead of erroring on the debugger block.
5. **A very tall page** — confirm it caps at 16384px and flags `truncated` rather than
   hanging or producing a corrupt image.
6. **Full-page vs visible-area**, and **PNG vs JPEG** (quality slider shows/hides
   correctly), produce the expected output.
7. **Color scheme** Light / Dark on a site with a dark theme renders each theme in both
   engines (shots get a `light`/`dark` tag and filename suffix); Auto follows the browser.
   `test/capture.test.js` checks this in a real Chrome.
8. **Restricted pages** (`chrome://`, the Web Store, `file://`) are correctly refused with a clear
   message.

## Tooling

- **Icons** — hand-written SVG (`icons/icon.svg`, plus `icons/icon-small.svg` for 16px)
  rendered to PNGs via the LogoLoom MCP pipeline, or `icons/render-icons.sh` as a fallback
  (skill: `regenerate-icons`).
- **Listing screenshots** — `make-promo.py` turns `promo-src/` shots into 1280×800 tiles
  (skill: `generate-promo`).
- **Packaging** — `build.sh` produces the whitelisted Web Store zip (skill:
  `package-extension`).

## Releasing

Use the `cut-release` skill: bump `version` in `manifest.json` → `./build.sh` → commit →
tag `v<version>` → `gh release create` with the zip. Push and release are outward-facing —
confirm before those steps. The same zip is uploaded to the Chrome Web Store.

## Commit conventions

- Short imperative subject (`Fix …`, `Add …`, `Release v1.0.1`), with a body explaining the
  *why* when non-obvious.
- End commit messages with the required `Co-Authored-By` trailer.
- Commit/push only when asked; the project's history is direct-to-`main`.
