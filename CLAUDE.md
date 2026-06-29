# CLAUDE.md

Guidance for working in this repo.

**Tabbyshot** is a Manifest V3 Chrome extension that screenshots the current page
across multiple device viewports in one click and exports the results as separate
images, a ZIP, or a single PDF. See `README.md` for the user-facing overview and
`GUIDELINES.md` for development conventions.

## Quick facts

- **No build step, no framework, no `npm install`.** Plain ES2020+ JavaScript with
  HTML/CSS. Editing a source file *is* the change — just reload the unpacked extension
  at `chrome://extensions`. There is no transpile/bundle stage.
- **No runtime network access of any kind.** Everything happens locally in the browser.
  This is a hard invariant — see [Invariants](#invariants--do-not-break).
- `node` is used *only* by `build.sh` (to read `version` from `manifest.json`).
  `python3` (+ Pillow for promo tiles) powers the icon/promo tooling. Neither is a
  runtime dependency of the extension.
- There is **no test suite** — verify changes manually (see `GUIDELINES.md`).
- Current version: `manifest.json` → `version` (currently `1.0.0`).

## Commands

| Task | Command | Output |
| --- | --- | --- |
| Package the Web Store zip | `./build.sh` | `dist/tabbyshot-v<version>.zip` |
| Regenerate icons | `python3 icons/gen_icons.py` | `icons/icon{16,32,48,128}.png` |
| Make listing screenshots | put raw shots in `promo-src/`, then `python3 make-promo.py` | `dist/promo/screenshot-*.png` (1280×800) |

Each has a matching skill in `.claude/skills/` — see [Skills](#skills). Cutting a
release (bump → build → tag → GitHub release) is the `cut-release` skill.

## Architecture / file map

| File | Role | Key symbols |
| --- | --- | --- |
| `manifest.json` | MV3 manifest: name, permissions, `action` popup, `background` service worker. | — |
| `popup.html/.css/.js` | **Launcher.** Manage the viewport list + capture/hide options, save a "job" to `chrome.storage.local`, then open `results.html?job=<id>`. | `DEFAULT_VIEWPORTS`, `DEFAULT_OPTIONS`, `startCapture`, `pruneOldJobs` |
| `background.js` | **Service worker.** Picks the capture engine; runs the **hidden (debugger)** engine; sets up `declarativeNetRequest` session rules for the **iframe** engine. | `runCapture`, `isDebuggerBlocked`, `captureHidden`, `captureViewportDebugger`, `iframeRulesOn`/`iframeRulesOff`, `MAX_DIM`, `DNR_HEADER_RULE`/`DNR_COOKIE_RULE` |
| `results.html/.css/.js` | **Results tab.** Runs the **iframe** capture engine, shows a progress header, previews thumbnails (rename / include-exclude), packages to ZIP (JSZip) / PDF (pdf-lib) / images, downloads. | `run`, `captureViaIframe`, `getFrameId`, `captureIframeShot`, `buildZip`, `buildPdf`, `toJpegBytes`, `startDownload` |
| `cookie-selectors.js` | Curated cookie-consent banner selectors (`self.TABBYSHOT_COOKIE_HIDE`), shared by both engines. | — |
| `lib/jszip.min.js`, `lib/pdf-lib.min.js` | **Vendored** third-party libs (ZIP / PDF). No network/CDN. | — |
| `icons/gen_icons.py` | Dependency-free generator for the orange-tabby cat icons. | `cat_pixel`, `make`, `png` |
| `build.sh` | Packages a whitelisted Web Store zip (manifest at root). | — |
| `make-promo.py` | Turns raw screenshots into 1280×800 listing tiles (Pillow). | — |

## The two capture engines (the most important behavior)

`background.js → runCapture(req)` chooses per page:

1. **Hidden (debugger).** Best fidelity. Renders the URL in a background tab, emulates
   each viewport (`Emulation.setDeviceMetricsOverride`), and captures full-page in one
   shot (`Page.captureScreenshot`). **But** Chromium blocks `chrome.debugger` on any tab
   whose frame tree contains *another extension's* injected iframe (LastPass, Grammarly,
   wallets) — surfaced as the misleading *"Cannot access a chrome-extension:// URL of
   different extension"*. `isDebuggerBlocked()` / `treeHasForeignExtension()` probe for
   this; blocked hosts are remembered in `chrome.storage.session` (`vsBlocked`).

2. **Iframe (fallback, runs in the results tab).** When the debugger is blocked, the page
   loads in an **iframe inside `results.html`** and is shot with
   `chrome.tabs.captureVisibleTab` (which ignores injected iframes). Each viewport is a
   DOM resize. `declarativeNetRequest` **session** rules strip framing headers and
   re-inject the user's own session cookie so logged-in pages render logged-in:
   - `DNR_HEADER_RULE = 9101` — removes `X-Frame-Options` / `Content-Security-Policy`
     (frame-ancestors) on `sub_frame`.
   - `DNR_COOKIE_RULE = 9102` — sets the `Cookie` request header (from
     `chrome.cookies.getAll`), scoped to the captured host.

   It is **flash-free**: a fixed progress header sits on top and shots are cropped to the
   iframe region below it.

**Why a results tab, not the popup:** popups close when they lose focus, which would drop
the capture. The results tab is stable, hosts the iframe engine, and is where the blob URL
and `chrome.downloads` share one context.

## Invariants — do not break

These are load-bearing; several are asserted in the **published privacy policy**
(gist linked from the Web Store listing). Breaking one silently makes that policy false.

1. **Nothing leaves the device.** No `fetch`/`XMLHttpRequest`/`WebSocket`/`sendBeacon`,
   no analytics/telemetry, no developer server. The only "outbound" traffic is the
   browser loading the *user's chosen* page into the capture iframe/tab.
2. **No remote code or external resources.** No CDN scripts/styles/fonts/images; libs are
   vendored in `lib/` and loaded locally. No `eval`/`new Function` on remote input. The
   only `importScripts` target is the local `cookie-selectors.js`.
3. **Cookies are read locally and only re-attached to the same site they belong to** — never
   copied anywhere else.
4. **Permissions are minimal and each is justified in the Web Store.** Adding a permission
   means new review *and* a privacy-policy update. Don't add one casually.
5. **16384px canvas cap** (`MAX_DIM` in `background.js`, `IFRAME_MAX_DIM` in `results.js`).
   Taller captures are truncated and flagged — don't raise it without understanding the
   canvas limit.

If a change would touch any of these, call it out explicitly rather than landing it
silently.

## Skills

Project skills live in `.claude/skills/` (each is a `SKILL.md`):

- **`package-extension`** — run `build.sh` to produce the Web Store zip.
- **`generate-promo`** — turn `promo-src/` screenshots into 1280×800 listing tiles.
- **`regenerate-icons`** — regenerate the cat icons from `icons/gen_icons.py`.
- **`cut-release`** — bump version → write `docs/releases/v<version>.md` → build → tag →
  publish a GitHub release. Per-release notes (incl. Chrome Web Store update steps) live in
  [`docs/releases/`](docs/releases/).

## Conventions

See `GUIDELINES.md` for code style, the manual test checklist, how to add a viewport
preset, and the release flow. In short: 2-space indent, small `async/await` functions,
vanilla DOM, match the surrounding comment density, no new dependencies.

## Gotchas / context

- The `chrome.debugger` "different extension" error is **not** a bug in this code — it's
  Chromium blocking the debugger because a *foreign* extension injected an iframe into the
  tab. The iframe engine exists to work around it. (See the memory note
  `debugger-attach-foreign-iframe`.)
- `chrome.tabs.captureVisibleTab` only captures the **active** window and hangs on
  background windows on macOS — which is why the iframe engine renders *inside* the
  visible results tab rather than a separate window.
- Cross-site iframes get **partitioned** storage/cookies, so client-side consent flags
  don't carry over → cookie banners reappear; that's why there's selector-based hiding
  (`cookie-selectors.js`) plus the "hide floating bars" option.
- `build.sh` ships a **whitelist** only — dev/build files (`build.sh`, `make-promo.py`,
  `promo-src/`, `icons/gen_icons.py`) are excluded from the zip and from release source
  archives (via `.gitattributes` `export-ignore`).
