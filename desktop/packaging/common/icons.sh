#!/usr/bin/env bash
# Renders the OceanMail app icon (packaging/common/oceanmail-app.svg and, for 16-24 px, oceanmail-app-small.svg) to PNG
# sizes into $1. Needs rsvg-convert (librsvg2-bin).
set -euo pipefail
OUT=$1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$OUT"
for size in 16 24 32 48 64 128 256; do
    # At 16 and 24 px the tile margin costs too many pixels, so those sizes
    # use a variant with a larger emblem.
    SRC="$HERE/oceanmail-app.svg"
    if [ "$size" -le 24 ]; then SRC="$HERE/oceanmail-app-small.svg"; fi
    rsvg-convert -w "$size" -h "$size" "$SRC" -o "$OUT/oceanmail-$size.png"
done
