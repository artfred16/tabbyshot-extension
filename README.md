# Tabbyshot 🐈

*Snap every tab, at every size.*

A Chrome extension (Manifest V3) that screenshots the current page across multiple
device viewports in one click, lets you **preview** the results, then exports them as
**separate images**, a **ZIP**, or a single **PDF**.

![icon](icons/icon128.png)

## Features

- **One-click multi-viewport capture** — render the active tab at each selected
  device size and grab a screenshot of each.
- **Common viewport presets**, checkable on/off (iPhone SE, iPhone 14 Pro, Pixel 7,
  iPad Mini, iPad Pro, Laptop, Full HD, QHD).
- **Add your own viewports** (name, width, height, device-scale, mobile flag) and
  remove any you don't want. Your list and choices persist via `chrome.storage`.
- **Full-page or visible-area** capture. Full page scrolls and stitches the whole
  scroll height.
- **PNG or JPEG** output, with a **JPEG quality** slider.
- **Thumbnail preview before download** — review every shot, click a thumbnail to
  enlarge it inline.
- **Per-shot file naming** — rename any screenshot, and **include/exclude** individual
  shots from the export.
- **Export as Images / ZIP / PDF** — one PDF page per viewport, sized to the shot.
- **Works with other extensions installed** (LastPass, Grammarly, wallets, …) — capture
  uses `captureVisibleTab`, not the DevTools debugger, so injected iframes don't block
  it and there's no "debugging this browser" banner.

## How it works

| Piece | Role |
| --- | --- |
| `popup.html/.css/.js` | **Launcher.** Manage the viewport list + capture options, then save a "job" to `chrome.storage` and open the results page. |
| `background.js` | Service worker. Opens the URL in a **dedicated capture window**, then for each viewport: resizes the window to that width, scrolls the page and calls `chrome.tabs.captureVisibleTab` per tile, and **stitches** the tiles into one full-page image on an `OffscreenCanvas`. |
| `results.html/.css/.js` | **Stable results tab.** Shows progress, then preview thumbnails (rename / include-exclude), and packages into ZIP (JSZip) / PDF (pdf-lib) / images and downloads. |
| `lib/` | Vendored `jszip` and `pdf-lib` (no network / CDN at runtime). |

**Why `captureVisibleTab`, not `chrome.debugger`:** the debugger gives exact device
emulation (any width, retina, mobile UA), **but** Chromium refuses to let it attach to —
or emulate — any tab that contains another extension's injected iframe (LastPass
autofill, Grammarly, wallets, …), failing with the misleading *"Cannot access a
chrome-extension:// URL of different extension"*. That makes it unusable on real pages
with those extensions installed. `captureVisibleTab` doesn't care about injected
iframes, so it just works — at the cost of the limitations below.

**Why a dedicated capture window:** a real window can be resized per viewport and stays
logged in (real top-level navigation, cookies sent). It opens, runs through the
viewports, and closes automatically; your current window is left untouched.

**Why a results page (not the popup):** the popup closes whenever it loses focus —
including when the capture window opens — which would drop the result. The results page
is a normal tab, so it survives, and packaging + downloading happen there where the blob
URL and `chrome.downloads` share one context.

### Limitations of the no-debugger approach

- **Minimum width:** the browser won't make a window narrower than ~500px, so very small
  mobile widths (375/393/412) are captured at that minimum. The preview labels the
  **actual** captured width when it's clamped.
- **No device-scale / mobile-UA emulation:** images use your display's pixel ratio; the
  page is served its desktop user-agent.
- **Fixed/sticky elements** may repeat down a stitched full-page image.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Toggle **Developer mode** (top-right) on.
3. Click **Load unpacked** and select this project folder.
4. Pin the **Tabbyshot** icon and click it on any normal web page.

## Usage

1. Navigate to the page you want to capture.
2. Click the toolbar icon.
3. Check the viewports you want (or add custom ones); pick **Full page** on/off,
   **PNG/JPEG** (+ quality), and **Images / ZIP / PDF**.
4. Click **Capture**. A capture window opens, runs through each viewport (resizing +
   scrolling), then closes, and a **results tab** appears.
5. On the results tab: click a thumbnail to enlarge, rename shots, untick any you don't
   want, then click **Download**. Files land in your Downloads under a
   `tabbyshot-<host>-<timestamp>` name.

## Notes & limitations

- Capture runs in a **dedicated window** that opens and closes automatically. It's a
  real navigation, so logged-in pages (shared cookies) render fine; it reflects a fresh
  load of the URL, not unsaved in-page state on your current tab.
- **Works with password managers / Grammarly / wallets installed** — capture uses
  `captureVisibleTab`, not the debugger, so nothing needs disabling and there's no
  "debugging this browser" banner.
- See **Limitations of the no-debugger approach** above: min window width clamps very
  small mobile widths, no retina/mobile-UA emulation, fixed elements may repeat.
- **Browser/system pages** (`chrome://`, the Web Store, `view-source:`, other
  extensions, PDFs) can't be captured. Try a plain site like `https://example.com` to
  confirm the extension is working.
- Very tall pages are capped at 16384px (the canvas/screenshot ceiling).

## Regenerating icons

Icons are produced by a small dependency-free script:

```bash
python3 icons/gen_icons.py
```

## Tech

Manifest V3 · `chrome.debugger` (CDP) · `chrome.downloads` · `chrome.storage` ·
JSZip 3.10 · pdf-lib 1.17.

## Author

Made by [artfred16](https://artfred16.github.io).
