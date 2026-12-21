#!/usr/bin/env bash
# Builds the OceanMail Desktop macOS development-preview package:
#   dist/OceanMail-Desktop-<name>-macos.zip
# <name> comes from common/download-name.sh (X.Y.Z.BUILD.YYMMDD-HHMM before 1.0).
#     OceanMail Desktop/OceanMail Desktop.app  (launcher bundle)
#     OceanMail Desktop/install.sh, uninstall.sh, README.txt, LICENSE
# OceanMail Desktop.app carries OceanMail's own copy of the pinned
# Thunderbird (Mozilla's universal .dmg, checksum-pinned in
# macos/thunderbird-mac.sha256) at Contents/Resources/Thunderbird.app, plus
# the mandatory extension and theme. Runs on macOS only (hdiutil, ditto,
# iconutil). Needs: curl, node, rsvg-convert (brew install librsvg).
#
# Unsigned and not notarized (desktop #125: deferred to its own issue).
# Adding distribution/ inside Thunderbird.app breaks Mozilla's bundle seal;
# see the macOS notes in packaging/README.md.
set -euo pipefail

if [[ "$(uname -s)" != Darwin ]]; then
    echo "build-macos.sh runs on macOS only (it needs hdiutil, ditto and iconutil)." >&2
    exit 1
fi

PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$PKG_DIR/.." && pwd)"
VERSION="$(node -p "require('$DESKTOP_DIR/extension/manifest.json').version")"
BUILD="${OCEANMAIL_BUILD:-0}"
case "$BUILD" in ''|*[!0-9]*) echo "OCEANMAIL_BUILD must be a number: $BUILD" >&2; exit 1 ;; esac
TB_VERSION="153.9.0esr"
TB_FILE="Thunderbird $TB_VERSION.dmg"
TB_URL="https://ftp.mozilla.org/pub/thunderbird/releases/$TB_VERSION/mac/en-US/Thunderbird%20$TB_VERSION.dmg"
# sha256 of the official mac en-US .dmg, from Mozilla's SHA256SUMS for this
# release (see docs/THUNDERBIRD_BASELINE.md).
TB_SHA256="$(cat "$PKG_DIR/macos/thunderbird-mac.sha256")"
DIST="$DESKTOP_DIR/dist"
WORK="$DESKTOP_DIR/.build/macos"
VENDOR="$DESKTOP_DIR/.vendor/thunderbird-$TB_VERSION-mac"
NAME="OceanMail-Desktop-$("$PKG_DIR/common/download-name.sh" "$VERSION")-macos"

mkdir -p "$VENDOR" "$DIST"
if [[ ! -f "$VENDOR/$TB_FILE" ]]; then
    curl -fL --retry 3 -o "$VENDOR/$TB_FILE.part" "$TB_URL"
    mv "$VENDOR/$TB_FILE.part" "$VENDOR/$TB_FILE"
fi
ACTUAL="$(shasum -a 256 "$VENDOR/$TB_FILE" | awk '{print $1}')"
if [[ "$ACTUAL" != "$TB_SHA256" ]]; then
    echo "ERROR: checksum mismatch for $TB_FILE" >&2
    echo "  expected: $TB_SHA256" >&2
    echo "  actual:   $ACTUAL" >&2
    exit 1
fi
echo "Checksum verified: $ACTUAL"

rm -rf "$WORK"
STAGE="$WORK/OceanMail Desktop"
APP="$STAGE/OceanMail Desktop.app"
RES="$APP/Contents/Resources"
mkdir -p "$APP/Contents/MacOS" "$RES" "$WORK/mnt"

hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$WORK/mnt" "$VENDOR/$TB_FILE" > /dev/null
trap 'hdiutil detach "$WORK/mnt" -quiet 2>/dev/null || true' EXIT
ditto "$WORK/mnt/Thunderbird.app" "$RES/Thunderbird.app"
hdiutil detach "$WORK/mnt" -quiet
trap - EXIT

TB_RES="$RES/Thunderbird.app/Contents/Resources"
# ADR-018: Mozilla's files, updater included, stay untouched. A policy
# inside this copy only (never machine-wide, never a managed preference)
# points the updater at the OceanMail update server.
mkdir -p "$TB_RES/distribution"
cp "$PKG_DIR/common/policies.json" "$TB_RES/distribution/policies.json"
# About-window line only. See common/distribution.py.
python3 "$PKG_DIR/common/distribution.py" "$TB_RES" "$VERSION"

mkdir -p "$RES/extension"
(cd "$DESKTOP_DIR/extension" && find . -type f ! -name '*.test.js' ! -path '*/test-support/*' | while IFS= read -r f; do
    mkdir -p "$RES/extension/$(dirname "$f")"; cp "$f" "$RES/extension/$f"; done)
cp -R "$PKG_DIR/theme" "$RES/theme"
cp "$PKG_DIR/common/oceanmail-user.js" "$RES/"
cp "$PKG_DIR/macos/oceanmail-app.ini" "$RES/"
cp "$PKG_DIR/macos/oceanmail-desktop" "$APP/Contents/MacOS/oceanmail-desktop"
chmod 755 "$APP/Contents/MacOS/oceanmail-desktop"
# desktop #26: the launcher bundle needs what the bundled Thunderbird needs,
# so its minimum macOS is read from Thunderbird.app, not written here.
TB_MIN_MACOS="$(plutil -extract LSMinimumSystemVersion raw -o - "$RES/Thunderbird.app/Contents/Info.plist" 2>/dev/null || true)"
case "$TB_MIN_MACOS" in
    ''|*[!0-9.]*|.*|*.)
        echo "ERROR: no usable LSMinimumSystemVersion in Thunderbird.app's Info.plist: '$TB_MIN_MACOS'" >&2
        exit 1 ;;
esac
echo "Minimum macOS (from Thunderbird.app): $TB_MIN_MACOS"
sed -e "s/@VERSION@/$VERSION/" -e "s/@BUNDLE_VERSION@/$VERSION.$BUILD/" \
    -e "s/@MIN_MACOS@/$TB_MIN_MACOS/" \
    "$PKG_DIR/macos/Info.plist" > "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"

# App icon: the same renders as Linux/Windows, as an .icns.
"$PKG_DIR/common/icons.sh" "$WORK/icons"
ICONSET="$WORK/oceanmail.iconset"
mkdir -p "$ICONSET"
rsvg-convert -w 512 -h 512 "$PKG_DIR/common/oceanmail-app.svg" -o "$WORK/icons/oceanmail-512.png"
rsvg-convert -w 1024 -h 1024 "$PKG_DIR/common/oceanmail-app.svg" -o "$WORK/icons/oceanmail-1024.png"
for s in 16 32 128 256 512; do
    cp "$WORK/icons/oceanmail-$s.png" "$ICONSET/icon_${s}x${s}.png"
done
cp "$WORK/icons/oceanmail-32.png" "$ICONSET/icon_16x16@2x.png"
cp "$WORK/icons/oceanmail-64.png" "$ICONSET/icon_32x32@2x.png"
cp "$WORK/icons/oceanmail-256.png" "$ICONSET/icon_128x128@2x.png"
cp "$WORK/icons/oceanmail-512.png" "$ICONSET/icon_256x256@2x.png"
cp "$WORK/icons/oceanmail-1024.png" "$ICONSET/icon_512x512@2x.png"
iconutil -c icns -o "$RES/oceanmail.icns" "$ICONSET"

cp "$PKG_DIR/macos/install.sh" "$PKG_DIR/macos/uninstall.sh" "$STAGE/"
chmod 755 "$STAGE/install.sh" "$STAGE/uninstall.sh"
cp "$PKG_DIR/common/README-package.txt" "$STAGE/README.txt"
cp "$DESKTOP_DIR/../LICENSE" "$STAGE/LICENSE-OceanMail-AGPL-3.0.txt"

rm -f "$DIST/$NAME.zip"
(cd "$WORK" && ditto -c -k --sequesterRsrc --keepParent "OceanMail Desktop" "$DIST/$NAME.zip")
echo "Built $DIST/$NAME.zip"
