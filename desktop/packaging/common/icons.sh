#!/usr/bin/env bash
# Renders the OceanMail app icon (extension/icons/oceanmail-32.svg) to PNG
# sizes into $1. Needs rsvg-convert (librsvg2-bin).
set -euo pipefail
OUT=$1
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/extension/icons/oceanmail-32.svg"
mkdir -p "$OUT"
for size in 16 24 32 48 64 128 256; do
    rsvg-convert -w "$size" -h "$size" "$SRC" -o "$OUT/oceanmail-$size.png"
done
