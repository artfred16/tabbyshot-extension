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
- `node` is used by `build.sh` (to read `version` from `manifest.json`) and to run the unit
  tests. `python3` + Pillow power the icon/promo tooling. Neither is a runtime dependency.
- **Unit tests:** `node --test 'test/*.test.js'` — Node's built-in runner, no deps. Each
  script is loaded into a `vm` context with a `chrome.*` stub + fake DOM (`test/harness.js`);
  top-level `const`s are read via `ctx.eval("name")`. Add a regression test with every fix,
  then still do the manual checks in `GUIDELINES.md`.
- Current version: `manifest.json` → `version` (currently `1.2.1`).

## Commands

| Task | Command | Output |
| --- | --- | --- |
| Package the Web Store zip | `./build.sh` | `dist/tabbyshot-v<version>.zip` |
| Run unit tests | `node --test 'test/*.test.js'` | TAP summary |
| Regenerate icons | LogoLoom `optimize_svg` → `export_brand_kit` on `icons/icon.svg` (fallback: `icons/render-icons.sh`) | `icons/icon{16,32,48,128}.png` |
| Make listing screenshots | put raw shots in `promo-src/`, then `python3 make-promo.py` | `dist/promo/screenshot-*.png` (1280×800) |

Each has a matching skill in `.claude/skills/` — see [Skills](#skills). Cutting a
release (bump → build → tag → GitHub release) is the `cut-release` skill.

## Architecture / file map

| File | Role | Key symbols |
| --- | --- | --- |
| `manifest.json` | MV3 manifest: name, permissions, `action` popup, `background` service worker. | — |
| `popup.html/.css/.js` | **Launcher.** Manage the viewport list + capture/hide options, save a "job" to `chrome.storage.local`, then open `results.html?job=<id>`. | `DEFAULT_OPTIONS`, `startCapture`, `pruneOldJobs` |
| `viewports.js` | The default viewports, reading the stored list, and the export/import file: strict checks, and an import only ever **adds**. Shared by the popup and `sizes.html`. | `DEFAULT_VIEWPORTS`, `loadViewports`, `exportSizes`, `parseSizes`, `addSizes` |
| `sizes.html/.css/.js` | **Export or import sizes**, linked from the popup. A tab because a file window can close a popup. | `exportFile`, `importFile` |
| `background.js` | **Service worker.** Picks the capture engine; runs the **hidden (debugger)** engine; sets up `declarativeNetRequest` session rules for the **iframe** engine. | `runCapture`, `isDebuggerBlocked`, `captureHidden`, `captureViewportDebugger`, `iframeRulesOn`/`iframeRulesOff`/`iframeRulesOffForTab`, `computeClip`, `forcedScheme`, `MAX_DIM`, `DNR_HEADER_RULE`/`DNR_COOKIE_RULE` |
| `results.html/.css/.js` | **Results tab.** Runs the **iframe** capture engine, shows a progress header, previews thumbnails (rename / include-exclude), packages to ZIP (JSZip) / PDF (pdf-lib) / images, downloads. | `run`, `captureViaIframe`, `getFrameId`, `captureIframeShot`, `captureSlice`, `buildZip`, `buildPdf`, `toJpegBytes`, `startDownload` |
| `cookie-selectors.js` | Curated cookie-consent banner selectors (`self.TABBYSHOT_COOKIE_HIDE`) + `self.tabbyshotHideCss()` (cookie and user selectors as **separate** rules, so an invalid user selector can't void banner hiding), and two functions that run **inside the page** (keep them self-contained): `tabbyshotAddCss` (constructed stylesheet, because a strict CSP ignores an injected `<style>`) and `tabbyshotClearBanners` (home-made banners, leftover scroll lock). Also recognises a screenshot policy's error text. Shared by both engines. | `tabbyshotHideCss`, `tabbyshotAddCss`, `tabbyshotClearBanners`, `tabbyshotPolicyBlocked` |
| `page-wait.js` | **Waiting for pictures**, shared by both engines. `tabbyshotWaitPictures` runs **inside the page** (keep it self-contained): it goes on while things arrive and gives up after `TABBYSHOT_PICTURE_IDLE_MS` without any. `tabbyshotUntilLoaded` races it against the load event. | `tabbyshotWaitPictures`, `tabbyshotUntilLoaded` |
| `lib/jszip.min.js`, `lib/pdf-lib.min.js` | **Vendored** third-party libs (ZIP / PDF). No network/CDN. | — |
| `icons/icon.svg`, `icons/icon-small.svg` | Hand-written icon sources (viewfinder + tabby; simplified 16px variant). | — |
| `icons/render-icons.sh` | Fallback SVG→PNG renderer (headless Chrome + Pillow). | — |
| `test/` | `node:test` unit tests + `harness.js` (chrome stub, fake DOM); `banner-pages.test.js` runs the banner hiding on `pages/*.html` in an installed Chrome, headless (skipped without one); `capture.test.js` + `browser.js` run whole captures there, in both engines. Not shipped. | `load`, `makeChrome`, `startBrowser` |
| `about.html/.css/.js` | **About page**, opened in a tab from the popup footer: icon, tagline, version (from the manifest), Buy me a coffee, releases page, portfolio. Static links only. | — |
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

   Both rules carry `condition.tabIds = [<results tab>]` (taken from the message sender), so
   they never touch the user's other browsing; they're removed by `vs-iframe-off` and, if
   the results tab is closed mid-capture, by the `tabs.onRemoved` listener.

**Color scheme option** (`options.colorScheme`: `"auto"` | `"light"` | `"dark"`). Hidden
engine: `Emulation.setEmulatedMedia` (prefers-color-scheme) *before* `Page.navigate`.
Iframe engine: sets `color-scheme` on the `<iframe>` element — Chrome derives the embedded
document's `prefers-color-scheme` from it. Forced shots get `shot.colorScheme`, a tag, and a
`_light`/`_dark` filename suffix. `"auto"` = follow the browser/OS (no emulation).

**Progress messages** (`vs-progress`) carry the `jobId`; each results tab ignores others'.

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
   only `importScripts` targets are the local `cookie-selectors.js` and `page-wait.js`.
3. **Cookies are read locally and only re-attached to the same site they belong to** — never
   copied anywhere else.
4. **Permissions are minimal and each is justified in the Web Store.** Adding a permission
   means new review *and* a privacy-policy update. Don't add one casually.
5. **16384px canvas cap** (`MAX_DIM` in `background.js`, `IFRAME_MAX_DIM` in `results.js`),
   measured in **output (device) pixels**: `computeClip` divides by the device scale and
   downscales very wide viewports via `clip.scale`. Taller captures are truncated and flagged — don't raise it without understanding the
   canvas limit.

If a change would touch any of these, call it out explicitly rather than landing it
silently.

## Skills

Project skills live in `.claude/skills/` (each is a `SKILL.md`):

- **`package-extension`** — run `build.sh` to produce the Web Store zip.
- **`generate-promo`** — turn `promo-src/` screenshots into 1280×800 listing tiles.
- **`regenerate-icons`** — render the icons from `icons/icon.svg` via LogoLoom (or `icons/render-icons.sh`).
- **`cut-release`** — bump version → write `docs/releases/v<version>.md` → build → tag →
  publish a GitHub release. Per-release notes (incl. Chrome Web Store update steps) live in
  [`docs/releases/`](docs/releases/).

## Conventions

See `GUIDELINES.md` for code style, the manual test checklist, how to add a viewport
preset, and the release flow. In short: 2-space indent, small `async/await` functions,
vanilla DOM, match the surrounding comment density, no new dependencies.

## Gotchas / context

- There is **no `tabs` permission** on purpose: `<all_urls>` host access already exposes
  `tab.url`/`title`, and every `chrome.tabs` call used works without it. Don't re-add it.

- The `chrome.debugger` "different extension" error is **not** a bug in this code — it's
  Chromium blocking the debugger because a *foreign* extension injected an iframe into the
  tab. The iframe engine exists to work around it. (See the memory note
  `debugger-attach-foreign-iframe`.)
- `chrome.tabs.captureVisibleTab` only captures the **active** window and hangs on
  background windows on macOS — which is why the iframe engine renders *inside* the
  visible results tab rather than a separate window.
- The window can change **during** an iframe capture (the "started debugging this browser" bar
  shows and hides, the user resizes), so `captureSlice` measures it for every slice. Never
  reuse a size from the start of the capture: that left empty strips between slices.
- To test the iframe engine from Playwright, use `viewport: null` and
  `--force-device-scale-factor`. Its emulated `deviceScaleFactor` changes `devicePixelRatio`
  but not what `captureVisibleTab` returns, so the capture can't work there.
- A refused page still has the address we asked for in `getAllFrames`; what gives it away is
  that no script can run in Chrome's error page (`checkFrameLoaded`). A failed size is listed
  in the results next to the ones that worked.
- **A stuck picture keeps the load event from ever firing**, and an iframe is loaded again for every
  size. So never wait for that event alone, and pass the capture's `stuck` set to every wait: it holds
  what was given up on. Half-arrived pictures, scripts and styles get the full wait, because their
  progress can't be seen and a late script may still build the page.
- **Never await a long promise in a script injected into the capture frame while it loads.** Chrome holds
  back the page's load event until it settles. `tabbyshotWaitPictures` is asked again and again instead.
- **Work or school policies.** `DisableScreenshots` stops `captureVisibleTab`, and may refuse
  the debugger: say so, there is no fallback. `runtime_blocked_hosts` refuses the debugger on
  *every* site ("Host access is restricted by policy") but the iframe engine still works on the
  allowed ones, so that one does fall back.
- Cross-site iframes get **partitioned** storage/cookies, so client-side consent flags
  don't carry over → cookie banners reappear; that's why there's selector-based hiding
  (`cookie-selectors.js`) plus the "hide floating bars" option. When a real site gets past it,
  copy its structure into `test/pages/` and prefer a general rule over a per-site selector.
- `build.sh` ships a **whitelist** only — dev/build files (`build.sh`, `make-promo.py`,
  `promo-src/`, `icons/*.svg`, `icons/render-icons.sh`, `test/`) are excluded from the zip and from release source
  archives (via `.gitattributes` `export-ignore`).
