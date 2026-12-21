#!/usr/bin/env bash
# Builds the OceanMail Desktop Windows x64 packages on Linux:
#   dist/OceanMail-Desktop-<name>-windows-x64-setup.exe  (per-user installer)
#   dist/OceanMail-Desktop-<name>-windows-x64.zip        (portable folder)
# <name> comes from common/download-name.sh (X.Y.Z.BUILD.YYMMDD-HHMM before 1.0).
# Needs: curl, 7z (p7zip-full), x86_64-w64-mingw32-gcc/windres
# (gcc-mingw-w64-x86-64), makensis (nsis), rsvg-convert, icotool (icoutils), convert (imagemagick).
set -euo pipefail

PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$PKG_DIR/.." && pwd)"
VERSION="$(node -p "require('$DESKTOP_DIR/extension/manifest.json').version")"
# Windows FILEVERSION needs four numbers (each 0-65535); the extension
# version has three, so the fourth is the CI build number (ADR-021 +BUILD).
IFS=. read -r V1 V2 V3 _ <<< "$VERSION"
BUILD="${OCEANMAIL_BUILD:-0}"
case "$BUILD" in ''|*[!0-9]*) echo "OCEANMAIL_BUILD must be a number: $BUILD" >&2; exit 1 ;; esac
V4=$((BUILD % 65536))
# Windows packages carry the four-part version in Settings > Apps and
# OceanMail.exe, as the smoke test checks; the file names add the date.
NAME_VERSION="$("$PKG_DIR/common/download-name.sh" "$VERSION")"
VERSION="$V1.$V2.$V3.$V4"
TB_VERSION="153.9.0esr"
TB_FILE="Thunderbird Setup $TB_VERSION.exe"
TB_URL="https://ftp.mozilla.org/pub/thunderbird/releases/$TB_VERSION/win64/en-US/Thunderbird%20Setup%20$TB_VERSION.exe"
# sha256 of the official win64 en-US installer, from Mozilla's SHA256SUMS
# for this release (see docs/THUNDERBIRD_BASELINE.md).
TB_SHA256="$(cat "$PKG_DIR/windows/thunderbird-win64.sha256")"
DIST="$DESKTOP_DIR/dist"
WORK="$DESKTOP_DIR/.build/windows"
VENDOR="$DESKTOP_DIR/.vendor/thunderbird-$TB_VERSION-win64"
NAME="OceanMail-Desktop-$NAME_VERSION-windows-x64"

mkdir -p "$VENDOR" "$DIST"
if [[ ! -f "$VENDOR/$TB_FILE" ]]; then
    curl -fL --retry 3 -o "$VENDOR/$TB_FILE.part" "$TB_URL"
    mv "$VENDOR/$TB_FILE.part" "$VENDOR/$TB_FILE"
fi
ACTUAL="$(sha256sum "$VENDOR/$TB_FILE" | awk '{print $1}')"
if [[ "$ACTUAL" != "$TB_SHA256" ]]; then
    echo "ERROR: checksum mismatch for $TB_FILE" >&2
    echo "  expected: $TB_SHA256" >&2
    echo "  actual:   $ACTUAL" >&2
    exit 1
fi
echo "Checksum verified: $ACTUAL"

rm -rf "$WORK"
mkdir -p "$WORK/x" "$WORK/$NAME"
STAGE="$WORK/$NAME"
7z x -y -o"$WORK/x" "$VENDOR/$TB_FILE" > /dev/null
mv "$WORK/x/core" "$STAGE/thunderbird"
# ADR-018: Mozilla's files, updater and maintenance service included,
# stay untouched so Mozilla's partial updates apply. The per-user
# installer never installs the maintenance service. A policy inside this
# copy only (never machine-wide/registry) points the updater at the
# OceanMail update server.
mkdir -p "$STAGE/thunderbird/distribution"
cp "$PKG_DIR/common/policies.json" "$STAGE/thunderbird/distribution/policies.json"

mkdir -p "$STAGE/extension"
(cd "$DESKTOP_DIR/extension" && find . -type f ! -name '*.test.js' ! -path '*/test-support/*' -exec cp --parents {} "$STAGE/extension/" \;)
cp -r "$PKG_DIR/theme" "$STAGE/theme"
cp "$PKG_DIR/common/oceanmail-user.js" "$STAGE/"
cp "$PKG_DIR/windows/oceanmail-app.ini" "$STAGE/"
sed 's/$/\r/' "$PKG_DIR/common/README-package.txt" > "$STAGE/README.txt"
sed 's/$/\r/' "$DESKTOP_DIR/../LICENSE" > "$STAGE/LICENSE-OceanMail-AGPL-3.0.txt"

"$PKG_DIR/common/icons.sh" "$WORK/icons"
icotool -c -o "$STAGE/oceanmail.ico" "$WORK"/icons/oceanmail-{16,24,32,48,64,128,256}.png

# About-window line only; Mozilla's files stay untouched so Mozilla's
# partial updates apply. See common/distribution.py.
python3 "$PKG_DIR/common/distribution.py" "$STAGE/thunderbird" "$VERSION"

cp "$PKG_DIR/windows/launcher.c" "$STAGE/oceanmail.ico" "$WORK/"
x86_64-w64-mingw32-windres \
    -DOM_VER_COMMA="$V1,$V2,$V3,$V4" -DOM_VER_STR="\\\"$VERSION\\\"" \
    -I "$WORK" "$PKG_DIR/windows/launcher.rc" -O coff -o "$WORK/res.o"
x86_64-w64-mingw32-gcc -municode -mwindows -O2 -Wall -Wextra -Werror \
    "$WORK/launcher.c" "$WORK/res.o" -lshell32 -lole32 -luuid -o "$STAGE/OceanMail.exe"

(cd "$WORK" && rm -f "$DIST/$NAME.zip" && 7z a -tzip -mx=9 "$DIST/$NAME.zip" "$NAME" > /dev/null)
echo "Built $DIST/$NAME.zip"

# Installer artwork: SVG -> 24-bit BMP, the format NSIS Modern UI needs.
mkdir -p "$WORK/art"
for art in sidebar header; do
    rsvg-convert "$PKG_DIR/windows/art/installer-$art.svg" -o "$WORK/art/$art.png"
    convert "$WORK/art/$art.png" -background white -alpha remove -type TrueColor "BMP3:$WORK/art/$art.bmp"
done

makensis -V2 -DVERSION="$VERSION" -DSTAGE="$STAGE" -DART="$WORK/art" -DOUTFILE="$DIST/$NAME-setup.exe" \
    "$PKG_DIR/windows/installer.nsi"
echo "Built $DIST/$NAME-setup.exe"
