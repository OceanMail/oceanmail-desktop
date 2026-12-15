#!/bin/sh
# Per-user install of the OceanMail Desktop macOS package. No admin needed.
#   ./install.sh                    install or upgrade into ~/Applications
#   ./install.sh --prefix DIR       install into DIR instead
# Mail data lives in the profile
# (~/Library/Application Support/OceanMail Desktop/Profile) and is never
# touched by install or upgrade.
set -eu

SRC_DIR=$(cd "$(dirname "$0")" && pwd -P)
PREFIX="$HOME/Applications"
if [ "${1:-}" = "--prefix" ]; then PREFIX=$2; fi
APP="$PREFIX/OceanMail Desktop.app"

if [ ! -d "$SRC_DIR/OceanMail Desktop.app" ]; then
    echo "OceanMail Desktop.app not found beside install.sh" >&2
    exit 1
fi
if [ "$SRC_DIR/OceanMail Desktop.app" = "$APP" ]; then
    echo "Already installed at $APP" >&2
    exit 1
fi

echo "Installing OceanMail Desktop into $APP"
mkdir -p "$PREFIX"
rm -rf "$APP.new"
# ditto keeps the bundles' symlinks, permissions and extended attributes.
ditto "$SRC_DIR/OceanMail Desktop.app" "$APP.new"
rm -rf "$APP"
mv "$APP.new" "$APP"
cp "$SRC_DIR/uninstall.sh" "$APP/Contents/Resources/uninstall.sh"

echo "Done. Open it from $PREFIX, or run: open \"$APP\""
