---
name: generate-promo
description: Generate Chrome Web Store listing screenshots (1280×800 or 640×400 promo tiles) from raw screenshots. Use when the user wants promo tiles, store/listing screenshots, or to process/resize screenshots for the Web Store listing.
---

# Generate Web Store listing tiles

Turns raw screenshots into polished, exact-size Web Store tiles: each shot is fit-and-padded
onto the Tabbyshot indigo gradient with rounded corners and a soft shadow.

## Run it

1. Save the raw screenshots (PNG/JPG) into `promo-src/` (create it if missing). Filenames are
   processed in **sorted order**, so name them `1.png`, `2.png`, … to control the tile order.
2. Run:

```bash
python3 make-promo.py          # -> dist/promo/screenshot-1.png, -2.png, …  (1280×800)
python3 make-promo.py 640      # 640x400 variant
```

- Requires **Pillow** (`python3 -c "import PIL"`); install with `pip install Pillow` if absent.
- Output: `dist/promo/screenshot-<n>.png`, each **exactly 1280×800** (or 640×400).

## Notes

- The Chrome Web Store requires screenshots at exactly **1280×800** or **640×400**; this
  script guarantees those dimensions regardless of the source aspect ratio.
- `promo-src/` is **gitignored** (raw images stay local) and `dist/` is gitignored — these
  are listing assets, not committed source.
- For the strongest listing, lead with the **results grid** shot (shows the outcome). A short
  demo page avoids the `truncated` badge that very tall pages produce.
- Brand colors live near the top of `make-promo.py` (`INDIGO`, `INDIGO_DK`); margin / corner
  radius / shadow are tunable constants there.
