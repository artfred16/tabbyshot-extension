#!/usr/bin/env python3
"""
Turn raw Tabbyshot screenshots into Chrome Web Store tiles (1280x800).

Usage:
  1) Save your screenshots (png/jpg) into ./promo-src/  (any filenames; processed in sorted order)
  2) python3 make-promo.py            # -> dist/promo/screenshot-1.png, -2.png, ...
     python3 make-promo.py 640        # 640x400 variant
"""
import sys, os, glob
from PIL import Image, ImageDraw, ImageFilter

SIZE = (1280, 800) if (len(sys.argv) < 2 or sys.argv[1] != "640") else (640, 400)
W, H = SIZE
MARGIN = round(W * 0.05)          # outer breathing room
RADIUS = round(W * 0.011)
INDIGO, INDIGO_DK = (79, 70, 229), (55, 48, 163)
SRC, OUT = "promo-src", "dist/promo"


def gradient(w, h, c1, c2):
    col = Image.new("RGB", (1, h))
    px = col.load()
    for y in range(h):
        t = y / max(1, h - 1)
        px[0, y] = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
    return col.resize((w, h))


def rounded_mask(w, h, r):
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w - 1, h - 1], radius=r, fill=255)
    return m


def process(path, idx):
    img = Image.open(path).convert("RGB")
    avail_w, avail_h = W - 2 * MARGIN, H - 2 * MARGIN
    scale = min(avail_w / img.width, avail_h / img.height)
    nw, nh = max(1, round(img.width * scale)), max(1, round(img.height * scale))
    img = img.resize((nw, nh), Image.LANCZOS)
    x, y = (W - nw) // 2, (H - nh) // 2
    mask = rounded_mask(nw, nh, RADIUS)

    canvas = gradient(W, H, INDIGO, INDIGO_DK).convert("RGBA")
    # soft drop shadow
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = Image.new("RGBA", (nw, nh), (0, 0, 0, 110))
    shadow.paste(sd, (x, y + round(H * 0.012)), mask)
    canvas = Image.alpha_composite(canvas, shadow.filter(ImageFilter.GaussianBlur(round(W * 0.014))))
    # screenshot with rounded corners
    canvas.paste(img, (x, y), mask)

    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, f"screenshot-{idx}.png")
    canvas.convert("RGB").save(out, "PNG")
    return out


files = sorted(sum((glob.glob(os.path.join(SRC, f"*.{e}")) for e in ("png", "jpg", "jpeg", "PNG", "JPG")), []))
if not files:
    print(f"No images found in ./{SRC}/ — save your screenshots there first.", file=sys.stderr)
    sys.exit(1)
for i, f in enumerate(files, 1):
    print("->", process(f, i), f"(from {os.path.basename(f)})")
