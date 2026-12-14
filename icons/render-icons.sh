#!/usr/bin/env bash
#
# Fallback icon renderer (no LogoLoom needed): rasterizes the SVG sources with headless
# Chrome, then downsamples to the exact manifest sizes with Pillow.
#   icons/icon.svg       -> icon32.png, icon48.png, icon128.png
#   icons/icon-small.svg -> icon16.png   (simplified, full-bleed variant for the toolbar)
# Usage: icons/render-icons.sh [outdir]      (default: icons/)
#
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-.}"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

render() { # <svg> <px> <png>
  printf '<html><body style="margin:0"><img src="file://%s" width="%s" height="%s" style="display:block"></body></html>' \
    "$PWD/$1" "$2" "$2" > "$TMP/p.html"
  "$CHROME" --headless=new --user-data-dir="$TMP/ud" --allow-file-access-from-files --hide-scrollbars \
    --default-background-color=00000000 --force-device-scale-factor=1 --window-size="$2,$2" \
    --screenshot="$3" "file://$TMP/p.html" >/dev/null 2>&1
}

render icon.svg 1024 "$TMP/big.png"
render icon-small.svg 512 "$TMP/small.png"
python3 - "$TMP" "$OUT" <<'PY'
import sys
from PIL import Image
tmp, out = sys.argv[1], sys.argv[2]
big = Image.open(f"{tmp}/big.png").convert("RGBA")
small = Image.open(f"{tmp}/small.png").convert("RGBA")
for n in (32, 48, 128):
    big.resize((n, n), Image.LANCZOS).save(f"{out}/icon{n}.png")
small.resize((16, 16), Image.LANCZOS).save(f"{out}/icon16.png")
print("wrote", ", ".join(f"{out}/icon{n}.png" for n in (16, 32, 48, 128)))
PY
