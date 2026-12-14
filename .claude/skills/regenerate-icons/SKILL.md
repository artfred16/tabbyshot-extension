---
name: regenerate-icons
description: Regenerate the Tabbyshot extension icons (16/32/48/128 px — white viewfinder frame with an orange tabby head on an indigo rounded square). Use when the icon design changed, the icons are missing, or after editing icons/icon.svg or icons/icon-small.svg.
---

# Regenerate the Tabbyshot icons

The icon is a **hand-written vector** — the PNGs are rendered from it, never edited directly.

| Source | Used for |
| --- | --- |
| `icons/icon.svg` | Master design (512 viewBox): indigo gradient rounded square (`#6366f1 → #3730a3`, rx 94, 48px margin), chunky white viewfinder corners (the hero, round caps), orange tabby head (`#fb923c`, stripes `#c2410c`, features `#1e1b4b`) as the single accent. → `icon32/48/128.png` |
| `icons/icon-small.svg` | Simplified **16px** variant: full-bleed square, heavier frame, head + eyes only (no stripes/nose — they turn to mush at 16px). → `icon16.png` |

Keep the recipe: one bold mostly-white hero shape, one contrasting accent, a two-stop
gradient, a handful of shapes with round caps. Nothing finer than ~10 units at 512.

## Pipeline (LogoLoom MCP — preferred)

1. Edit `icons/icon.svg` (and mirror the change in `icons/icon-small.svg`).
2. Load the tools:
   `ToolSearch select:mcp__logoloom__optimize_svg,mcp__logoloom__export_brand_kit`
3. `optimize_svg` with the contents of `icons/icon.svg` → optimized SVG (keep the readable,
   commented `icon.svg` in the repo; the optimized output is only fed to the kit).
4. `export_brand_kit` with that SVG, `name: "Tabbyshot"`, an `outputDir` **outside the repo**
   (e.g. the session scratchpad `…/tabbyshot-brand`), and colors
   `{ primary: "#4f46e5", secondary: "#fb923c", bgDark: "#1e1b4b", bgLight: "#f8fafc" }`.
   It writes `icon-{16…1024}.png`, favicon, OG/social images, mono SVGs and `BRAND.md`.
5. Copy the kit's `icon-32.png`, `icon-48.png`, `icon-128.png` → `icons/icon32.png`,
   `icons/icon48.png`, `icons/icon128.png`.
6. Render **`icon16.png` from `icon-small.svg`** (the kit's 16px is the full design and is
   too busy): `icons/render-icons.sh <tmpdir>` and copy `<tmpdir>/icon16.png`, or just run
   the fallback below.
7. Check exact sizes (`sips -g pixelWidth -g pixelHeight icons/icon*.png`), look at them
   (incl. 16px on a dark toolbar), and reload the unpacked extension.

## Fallback (no LogoLoom)

```bash
icons/render-icons.sh            # headless Chrome + Pillow → icons/icon{16,32,48,128}.png
```

Renders `icon.svg` at 1024 and `icon-small.svg` at 512 with headless Chrome, then LANCZOS-
downsamples to the exact manifest sizes. Needs Google Chrome and Pillow.

The old procedural generator (`icons/gen_icons.py`, the pixel cat face) was removed when the
icon was redesigned; its output is no longer the brand.
