<img src="icons/icon128.png" width="96" height="96" alt="Tabbyshot icon">

# Tabbyshot

**Every screen size, one click.**

A Chrome extension that screenshots the page you're on at phone, tablet and desktop sizes in one go, in light or dark mode. Check the shots, rename them, and save them as images, a ZIP or a single PDF.

**[Add to Chrome](https://chromewebstore.google.com/detail/tabbyshot/lgggidkebfkfikeegpajhplnenilkoda)** (also for Edge and Brave) · [Download page and install guide](https://artfred16.github.io/releases/tabbyshot/) · [Buy me a coffee](https://buymeacoffee.com/artfred16)

<img src="https://artfred16.github.io/releases/assets/img/tabbyshot/04-results.jpg" width="100%" alt="Results page with six screenshots and download options">

<p>
  <img src="https://artfred16.github.io/releases/assets/img/tabbyshot/01-popup.jpg" width="32%" alt="Tabbyshot popup open over a web page">
  <img src="https://artfred16.github.io/releases/assets/img/tabbyshot/02-viewports.jpg" width="32%" alt="Viewport list, color scheme and image format options">
  <img src="https://artfred16.github.io/releases/assets/img/tabbyshot/03-capturing.jpg" width="32%" alt="Capture in progress with a progress bar">
</p>

## Features

- **One-click multi-viewport capture** — render the active tab at each selected
  device size and grab a screenshot of each.
- **Common viewport presets** for phone, tablet and desktop sizes, checkable on/off.
- **Add your own viewports** (name, width, height, device-scale, mobile flag) and
  remove any you don't want. Your list and choices persist via `chrome.storage`.
- **Export or import your sizes** as a JSON file, as a backup or for another computer.
- **Full-page or visible-area** capture. Full page scrolls and stitches the whole
  scroll height.
- **Light / Dark color scheme** — force `prefers-color-scheme` so you can capture a site's
  light *and* dark theme regardless of your OS setting (**Auto** follows the browser). Works
  in both capture engines; shots are tagged and named `…_light` / `…_dark`.
- **PNG or JPEG** output, with a **JPEG quality** slider.
- **Thumbnail preview before download** — review every shot, click a thumbnail to
  enlarge it inline.
- **Slow pictures are waited for.** When a picture never loads, the capture goes on without it
  and the shot says so.
- **Per-shot file naming** — rename any screenshot, and **include/exclude** individual
  shots from the export.
- **Export as Images / ZIP / PDF** — one PDF page per viewport; PDFs embed JPEG when it's
  smaller than PNG, per image, to keep file size down.
- **Works with other extensions installed** (LastPass, Grammarly, wallets, …) — it
  auto-falls-back from the debugger to an in-page **iframe** capture that **stays logged
  in** (it re-injects your session cookie), so injected iframes don't block it.
- **Auto-hide cookie banners** (a curated list of 94 consent-platform selectors, plus a
  check for home-made banners and the scroll lock a banner leaves behind) and
  **bottom floating bars** (chat widgets, sticky footers), plus a custom "also hide"
  CSS-selector field — under **Advanced settings**.
- **Flash-free capture** — a fixed progress header with the page rendering centered below.

## How it works

| Piece | Role |
| --- | --- |
| `popup.html/.css/.js` | **Launcher.** Manage the viewport list + capture/hide options, save a "job" to `chrome.storage`, and open the results page. |
| `viewports.js`, `sizes.html/.css/.js` | The viewport list, and the page to export or import it. |
| `background.js` | Service worker. Picks the engine; for the **hidden** engine it captures via `chrome.debugger` in a background tab. For the **iframe** engine it sets up `declarativeNetRequest` rules (strip framing headers + inject the session cookie). |
| `results.html/.css/.js` | **Results tab.** Runs the **iframe** capture engine, shows a progress header, previews thumbnails (rename / include-exclude), and packages into ZIP (JSZip) / PDF (pdf-lib) / images. |
| `cookie-selectors.js` | Curated cookie-consent banner selectors and the in-page check for home-made banners, shared by both engines. |
| `page-wait.js` | Waits for the page's pictures and gives up on stuck ones, shared by both engines. |
| `lib/` | Vendored `jszip` and `pdf-lib` (no network / CDN at runtime). |

Two capture engines, chosen automatically per page (a quick `chrome.debugger` attach
probe decides):

**1. Hidden (debugger).** When `chrome.debugger` can attach, the page renders in a
background tab, is emulated per viewport (`Emulation.setDeviceMetricsOverride`), and is
captured full-page in one shot (`Page.captureScreenshot`). Exact widths, retina, mobile
UA, no visible window. **But** Chromium blocks the debugger on any tab containing another
extension's injected iframe (LastPass autofill, Grammarly, wallets) — the misleading
*"Cannot access a chrome-extension:// URL of different extension"*.

**2. Iframe (fallback — runs in the results tab).** When the debugger is blocked, the
page loads in an **iframe inside the results tab** and is screenshot with
`chrome.tabs.captureVisibleTab` (which doesn't care about injected iframes). Each viewport
is a DOM resize → reliable widths incl. real mobile; widths wider than the screen scale to
fit. `declarativeNetRequest` strips `X-Frame-Options`/CSP and re-injects your session
cookie so **logged-in pages render logged-in**. It's flash-free: a progress header stays
fixed on top and shots are cropped to the iframe region below it.

**Why a results page (not the popup):** popups close when they lose focus, which would
drop the capture. The results tab is stable, hosts the iframe engine, and packages +
downloads where the blob URL and `chrome.downloads` share one context.

### Trade-offs

- The **iframe engine** strips framing headers and re-injects cookies (hence the
  `declarativeNetRequest` + `cookies` permissions). Pages that hard-block framing, or that
  authenticate via an httpOnly cookie read client-side, may still render logged-out.
- **Widths > your screen** render at full layout but scaled down (lower resolution) rather
  than clamped.
- The **hidden engine** gives the best fidelity (exact retina/mobile) but only when no
  extension injects iframes — e.g. a clean browser profile.

## Install (unpacked)

Only needed to run the source. To just use Tabbyshot, [add it from the Chrome Web Store](https://chromewebstore.google.com/detail/tabbyshot/lgggidkebfkfikeegpajhplnenilkoda).

1. Open `chrome://extensions`.
2. Toggle **Developer mode** (top-right) on.
3. Click **Load unpacked** and select this project folder.
4. Pin the **Tabbyshot** icon and click it on any normal web page.

## Usage

1. Navigate to the page you want to capture.
2. Click the toolbar icon.
3. Check the viewports you want (or add custom ones); pick **Full page** on/off,
   **Color scheme** (Auto / Light / Dark), and **PNG/JPEG** (+ quality).
4. Click **Capture**. The **results tab** opens and runs the capture (hidden background
   tab, or — when blocked — an in-page iframe under a progress header).
5. On the results tab: click a thumbnail to enlarge, rename shots, untick any you don't
   want, then click **Download**. Files land in your Downloads under a
   `tabbyshot-<host>-<timestamp>` name.

## Notes & limitations

- It captures a **fresh load** of the URL (shared cookies, so logged-in pages render
  fine), not unsaved in-page state on your current tab.
- **Works with password managers / Grammarly / wallets installed** — when they block the
  debugger, it falls back to the iframe engine (which re-injects your session cookie), so
  nothing needs disabling.
- See **Trade-offs** above: widths bigger than your screen scale down, and the best
  fidelity (exact retina/mobile) needs a profile with no iframe-injecting extensions.
- **Browser/system pages** (`chrome://`, the Web Store, `view-source:`, other
  extensions, PDFs) can't be captured. Try a plain site like `https://example.com` to
  confirm the extension is working.
- A picture that shows no sign of life for 8 seconds is left out. Pictures that fail with an error
  look the way they do on the page, without a note.
- Very tall pages are capped at 16384px (the canvas/screenshot ceiling).

## Development

No build step, no framework — Tabbyshot is plain MV3 + vanilla JavaScript, loaded
unpacked. See **[GUIDELINES.md](GUIDELINES.md)** for code style, the manual test
checklist, and how to add a viewport preset, and **[CLAUDE.md](CLAUDE.md)** for the
architecture map and the project invariants (chiefly: nothing leaves the device).

Common tasks — each is also a Claude Code skill under `.claude/skills/`:

| Task | Command | Output |
| --- | --- | --- |
| Package the Web Store zip | `./build.sh` | `dist/tabbyshot-v<version>.zip` |
| Run the unit tests (no deps) | `node --test 'test/*.test.js'` | pass/fail summary |
| Regenerate the icons from `icons/icon.svg` | LogoLoom MCP pipeline, or `icons/render-icons.sh` | `icons/icon*.png` |
| Make 1280×800 listing tiles | put shots in `promo-src/`, then `python3 make-promo.py` | `dist/promo/*.png` |

To cut a release: bump `version` in `manifest.json`, write release notes under
[`docs/releases/`](docs/releases/), run `./build.sh`, tag `v<version>`, and
`gh release create` with the zip (see the `cut-release` skill). Each release's notes —
including what to change on the Chrome Web Store — live in `docs/releases/v<version>.md`.

## Tech

Manifest V3 · `chrome.debugger` (CDP) · `chrome.tabs.captureVisibleTab` ·
`chrome.declarativeNetRequest` · `chrome.cookies` · `chrome.scripting` ·
`chrome.webNavigation` · `chrome.downloads` · `chrome.storage` · JSZip 3.10 · pdf-lib 1.17.

## License

**Proprietary — © 2026 Artfred Dela Cruz. All rights reserved.** This source is published for viewing and portfolio purposes only; no permission is granted to use, copy, modify, or distribute it without prior written consent. See [LICENSE](LICENSE).

## Author

Made by artfred16. Download page: [artfred16.github.io/releases/tabbyshot](https://artfred16.github.io/releases/tabbyshot/).

## Support

The app is free, with no ads and no tracking. If it saves you time, you can
[☕ buy me a coffee](https://buymeacoffee.com/artfred16). Thank you!
