#!/usr/bin/env bash
#
# Package Tabbyshot for the Chrome Web Store.
# Produces dist/tabbyshot-v<version>.zip containing only the runtime files
# (manifest at the zip root, no dev/build files).
#
set -euo pipefail
cd "$(dirname "$0")"

VERSION="$(node -p "require('./manifest.json').version")"
OUT="dist/tabbyshot-v${VERSION}.zip"

# Whitelist of files that ship in the extension (everything else is excluded).
FILES=(
  manifest.json
  background.js
  cookie-selectors.js
  page-wait.js
  viewports.js
  popup.html popup.css popup.js
  sizes.html sizes.css sizes.js
  about.html about.css about.js
  results.html results.css results.js
  lib/jszip.min.js lib/pdf-lib.min.js
  icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png
)

for f in "${FILES[@]}"; do
  [ -f "$f" ] || { echo "ERROR: missing $f" >&2; exit 1; }
done

mkdir -p dist
rm -f "$OUT"
# -X strips macOS extension attributes for a clean, reproducible archive.
zip -q -X "$OUT" "${FILES[@]}"

echo "Built $OUT ($(du -h "$OUT" | cut -f1))"
echo
unzip -l "$OUT"
