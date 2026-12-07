#!/usr/bin/env bash
# Builds the OceanMail Desktop Linux x86_64 packages:
#   dist/oceanmail-desktop-<version>-linux-x86_64.tar.gz  (per-user install.sh)
#   dist/oceanmail-desktop_<version>_amd64.deb            (system-wide, /opt)
# Both bundle OceanMail's own copy of the pinned Thunderbird (fetched and
# checksum-verified by scripts/fetch-thunderbird.sh) plus the mandatory
# extension. Needs: curl, tar, xz, rsvg-convert, dpkg-deb.
set -euo pipefail

PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$PKG_DIR/.." && pwd)"
BASE_VERSION="$(node -p "require('$DESKTOP_DIR/extension/manifest.json').version")"
# Each build gets a fourth version part, the CI run number (OCEANMAIL_BUILD;
# 0 for a local build), so two builds of the same release can be told apart
# and a newer build installs as an upgrade.
BUILD="${OCEANMAIL_BUILD:-0}"
[[ "$BUILD" =~ ^[0-9]+$ ]] || { echo "OCEANMAIL_BUILD must be a number" >&2; exit 1; }
VERSION="$BASE_VERSION.$BUILD"
TB_VERSION="140.14.0esr"
DIST="$DESKTOP_DIR/dist"
WORK="$DESKTOP_DIR/.build/linux"
NAME="oceanmail-desktop-$VERSION-linux-x86_64"

"$DESKTOP_DIR/scripts/fetch-thunderbird.sh"
rm -rf "$WORK"
mkdir -p "$WORK/$NAME" "$DIST"
APP="$WORK/$NAME"

cp -a "$DESKTOP_DIR/.vendor/thunderbird-$TB_VERSION/thunderbird" "$APP/thunderbird"
# OceanMail owns updates of its pinned base: no Mozilla self-updater in
# OceanMail's copy, and update checks are disabled by a policy that lives
# only inside this copy (never machine-wide).
rm -f "$APP/thunderbird/updater" "$APP/thunderbird/updater.ini" "$APP/thunderbird/update-settings.ini"
mkdir -p "$APP/thunderbird/distribution"
cp "$PKG_DIR/common/policies.json" "$APP/thunderbird/distribution/policies.json"

mkdir -p "$APP/extension"
(cd "$DESKTOP_DIR/extension" && find . -type f ! -name '*.test.js' -exec cp --parents {} "$APP/extension/" \;)
cp -r "$PKG_DIR/theme" "$APP/theme"
cp "$PKG_DIR/common/oceanmail-user.js" "$APP/"
cp "$PKG_DIR/linux/oceanmail-desktop" "$PKG_DIR/linux/oceanmail-desktop.desktop" \
   "$PKG_DIR/linux/install.sh" "$PKG_DIR/linux/uninstall.sh" "$APP/"
cp "$PKG_DIR/common/README-package.txt" "$APP/README.txt"
cp "$DESKTOP_DIR/../LICENSE" "$APP/LICENSE-OceanMail-AGPL-3.0.txt"
"$PKG_DIR/common/icons.sh" "$APP/icons"

# Rename the bundled Thunderbird to OceanMail Desktop (names, About window,
# no update UI, window icons). See common/rebrand.py.
mkdir -p "$WORK/brand"
cp "$APP"/icons/oceanmail-*.png "$PKG_DIR/common/oceanmail-emblem.svg" "$PKG_DIR/common/oceanmail-wordmark.svg" "$WORK/brand/"
python3 "$PKG_DIR/common/rebrand.py" "$APP/thunderbird" "$WORK/brand" "$VERSION"
cp "$PKG_DIR/common/oceanmail-app.svg" "$APP/icons/oceanmail-desktop.svg"

tar -C "$WORK" -czf "$DIST/$NAME.tar.gz" "$NAME"
echo "Built $DIST/$NAME.tar.gz"

# Debian package: same payload under /opt.
DEB="$WORK/deb"
mkdir -p "$DEB/DEBIAN" "$DEB/opt" "$DEB/usr/bin" "$DEB/usr/share/applications"
cp -a "$APP" "$DEB/opt/oceanmail-desktop"
rm -f "$DEB/opt/oceanmail-desktop/install.sh" "$DEB/opt/oceanmail-desktop/uninstall.sh"
ln -s /opt/oceanmail-desktop/oceanmail-desktop "$DEB/usr/bin/oceanmail-desktop"
cp "$PKG_DIR/linux/oceanmail-desktop.desktop" "$DEB/usr/share/applications/"
for png in "$APP"/icons/oceanmail-*.png; do
    size=$(basename "$png" .png | sed 's/oceanmail-//')
    mkdir -p "$DEB/usr/share/icons/hicolor/${size}x${size}/apps"
    cp "$png" "$DEB/usr/share/icons/hicolor/${size}x${size}/apps/oceanmail-desktop.png"
done
mkdir -p "$DEB/usr/share/icons/hicolor/scalable/apps" "$DEB/usr/share/metainfo"
cp "$PKG_DIR/common/oceanmail-app.svg" "$DEB/usr/share/icons/hicolor/scalable/apps/oceanmail-desktop.svg"
cp "$PKG_DIR/linux/oceanmail-desktop.metainfo.xml" "$DEB/usr/share/metainfo/oceanmail-desktop.metainfo.xml"
INSTALLED_KB=$(du -sk "$DEB" --exclude=DEBIAN | cut -f1)
cat > "$DEB/DEBIAN/control" <<CONTROL
Package: oceanmail-desktop
Version: $VERSION
Section: mail
Priority: optional
Architecture: amd64
Maintainer: OceanMail <noreply@oceanmail.dev>
Installed-Size: $INSTALLED_KB
Depends: libgtk-3-0t64 | libgtk-3-0, libasound2t64 | libasound2, libx11-xcb1, libdbus-1-3
Homepage: https://github.com/OceanMail/oceanmail-desktop
Description: OceanMail Desktop (development preview)
 Thunderbird-based mail client for OceanMail, email for boats over HF
 radio. Bundles its own pinned Thunderbird copy and runs on an
 OceanMail-only profile, side by side with any stock Thunderbird.
 Experimental, not distress equipment.
CONTROL
dpkg-deb --root-owner-group --build "$DEB" "$DIST/oceanmail-desktop_${VERSION}_amd64.deb"
echo "Built $DIST/oceanmail-desktop_${VERSION}_amd64.deb"
