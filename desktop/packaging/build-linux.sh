#!/usr/bin/env bash
# Builds the OceanMail Desktop Linux x86_64 packages:
#   dist/oceanmail-desktop-<name>-linux-x86_64.tar.gz  (per-user install.sh)
# <name> comes from common/download-name.sh (X.Y.Z.BUILD.YYMMDD-HHMM before 1.0).
# Both bundle OceanMail's own copy of the pinned Thunderbird (fetched and
# checksum-verified by scripts/fetch-thunderbird.sh) plus the mandatory
# extension. Needs: curl, tar, xz, rsvg-convert.
# No .deb: Mozilla's updater must be able to write the install folder, so
# Linux installs per user (ADR-018, owner answer 4; no apt at the start).
set -euo pipefail

PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$PKG_DIR/.." && pwd)"
VERSION="$(node -p "require('$DESKTOP_DIR/extension/manifest.json').version")"
TB_VERSION="153.9.0esr"
DIST="$DESKTOP_DIR/dist"
WORK="$DESKTOP_DIR/.build/linux"
NAME="oceanmail-desktop-$("$PKG_DIR/common/download-name.sh" "$VERSION")-linux-x86_64"

"$DESKTOP_DIR/scripts/fetch-thunderbird.sh"
rm -rf "$WORK"
mkdir -p "$WORK/$NAME" "$DIST"
APP="$WORK/$NAME"

cp -a "$DESKTOP_DIR/.vendor/thunderbird-$TB_VERSION/thunderbird" "$APP/thunderbird"
# ADR-018: Mozilla's updater stays, untouched. A policy inside this copy
# only (never machine-wide) points it at the OceanMail update server.
mkdir -p "$APP/thunderbird/distribution"
cp "$PKG_DIR/common/policies.json" "$APP/thunderbird/distribution/policies.json"
# desktop #335: AutoConfig sets the notification app name before the first
# alert. Two new files beside Mozilla's own; none of Mozilla's is changed.
mkdir -p "$APP/thunderbird/defaults/pref"
cp "$PKG_DIR/linux/autoconfig/oceanmail-autoconfig.js" "$APP/thunderbird/defaults/pref/"
cp "$PKG_DIR/linux/autoconfig/oceanmail.cfg" "$APP/thunderbird/"

mkdir -p "$APP/extension"
(cd "$DESKTOP_DIR/extension" && find . -type f ! -name '*.test.js' ! -path '*/test-support/*' -exec cp --parents {} "$APP/extension/" \;)
cp -R "$PKG_DIR/theme" "$APP/theme"
cp "$PKG_DIR/common/oceanmail-user.js" "$APP/"
cp "$PKG_DIR/linux/oceanmail-app.ini" "$APP/"
cp "$PKG_DIR/linux/oceanmail-desktop" "$PKG_DIR/linux/oceanmail-desktop.desktop" \
   "$PKG_DIR/linux/oceanmail-desktop.metainfo.xml" \
   "$PKG_DIR/linux/install.sh" "$PKG_DIR/linux/uninstall.sh" "$APP/"
cp "$PKG_DIR/common/README-package.txt" "$APP/README.txt"
cp "$DESKTOP_DIR/../LICENSE" "$APP/LICENSE-OceanMail-AGPL-3.0.txt"
"$PKG_DIR/common/icons.sh" "$APP/icons"

# About-window line only; Mozilla's files stay untouched so Mozilla's
# partial updates apply. See common/distribution.py.
python3 "$PKG_DIR/common/distribution.py" "$APP/thunderbird" "$VERSION"
cp "$PKG_DIR/common/oceanmail-app.svg" "$APP/icons/oceanmail-desktop.svg"

tar -C "$WORK" -czf "$DIST/$NAME.tar.gz" "$NAME"
echo "Built $DIST/$NAME.tar.gz"
