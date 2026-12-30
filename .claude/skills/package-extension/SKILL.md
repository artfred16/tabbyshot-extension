---
name: package-extension
description: Package the Tabbyshot extension into a Chrome Web Store zip (dist/tabbyshot-v<version>.zip). Use when the user wants to build, package, or zip the extension for upload to the Web Store or for a release. Not for cutting a full GitHub release (use cut-release for that).
---

# Package the Tabbyshot extension

Builds a clean, upload-ready zip containing only the runtime files, with `manifest.json`
at the zip root.

## Run it

```bash
./build.sh
```

- Requires `node` on PATH (used only to read `version` from `manifest.json`).
- Output: `dist/tabbyshot-v<version>.zip` (e.g. `dist/tabbyshot-v1.0.0.zip`).
- The script **whitelists** the shipping files — `manifest.json`, `background.js`,
  `cookie-selectors.js`, `page-wait.js`, `viewports.js`, `popup.*`, `sizes.*`, `results.*`, `lib/*.min.js`, `icons/icon*.png`. Dev
  and build files (`build.sh`, `make-promo.py`, `promo-src/`, `icons/*.svg`, `icons/render-icons.sh`, `test/`,
  `README.md`, etc.) are intentionally excluded.
- It fails loudly if any whitelisted file is missing.

## After building

It prints the zip size and `unzip -l` listing — sanity-check that:
- the zip is ~250–270K and ~15 files,
- `manifest.json` is at the **root** (not nested under a folder),
- no dev files leaked in.

## Notes

- To release a **new** version, bump `version` in `manifest.json` first (the output
  filename and the manifest must match). For the full release flow, use the `cut-release`
  skill.
- `dist/` and `*.zip` are gitignored — the zip is uploaded to the Web Store / attached to
  a GitHub release, not committed.
