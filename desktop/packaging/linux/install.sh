#!/bin/sh
# Per-user install of the OceanMail Desktop tarball. No root needed.
#   ./install.sh            install or upgrade into ~/.local
#   ./install.sh --prefix P install into P (lib/, bin/, share/ under it)
# Mail data lives in the profile (~/.local/share/oceanmail-desktop/profile)
# and is never touched by install or upgrade.
set -eu

SRC_DIR=$(dirname "$(readlink -f "$0")")
PREFIX="$HOME/.local"
if [ "${1:-}" = "--prefix" ]; then PREFIX=$2; fi

APP_DIR="$PREFIX/lib/oceanmail-desktop"
BIN_DIR="$PREFIX/bin"
APPS_DIR="$PREFIX/share/applications"
METAINFO_DIR="$PREFIX/share/metainfo"
ICON_BASE="$PREFIX/share/icons/hicolor"

if [ "$SRC_DIR" = "$APP_DIR" ]; then
    echo "Already installed at $APP_DIR" >&2
    exit 1
fi

echo "Installing OceanMail Desktop into $APP_DIR"
rm -rf "$APP_DIR.new"
mkdir -p "$APP_DIR.new"
cp -a "$SRC_DIR/." "$APP_DIR.new/"
rm -rf "$APP_DIR"
mv "$APP_DIR.new" "$APP_DIR"

mkdir -p "$BIN_DIR" "$APPS_DIR" "$METAINFO_DIR"
ln -sf "$APP_DIR/oceanmail-desktop" "$BIN_DIR/oceanmail-desktop"
# Exec path quoted per the Desktop Entry spec, so a prefix with spaces
# still launches: inside quotes \ " ` $ are backslash-escaped, the file's
# own string escaping doubles each backslash, and % becomes %%.
EXEC_PATH=$(printf '%s' "$APP_DIR/oceanmail-desktop" |
    sed -e 's/\\/\\\\\\\\/g' -e 's/["`$]/\\\\&/g' -e 's/%/%%/g')
while IFS= read -r line || [ -n "$line" ]; do
    case $line in
        Exec=oceanmail-desktop*) printf 'Exec="%s" %%u\n' "$EXEC_PATH" ;;
        *) printf '%s\n' "$line" ;;
    esac
done < "$APP_DIR/oceanmail-desktop.desktop" > "$APPS_DIR/oceanmail-desktop.desktop"
# AppStream metadata for software centres (desktop #304).
cp "$APP_DIR/oceanmail-desktop.metainfo.xml" "$METAINFO_DIR/oceanmail-desktop.metainfo.xml"
for png in "$APP_DIR"/icons/oceanmail-*.png; do
    size=$(basename "$png" .png | sed 's/oceanmail-//')
    mkdir -p "$ICON_BASE/${size}x${size}/apps"
    cp "$png" "$ICON_BASE/${size}x${size}/apps/oceanmail-desktop.png"
done
mkdir -p "$ICON_BASE/scalable/apps"
cp "$APP_DIR/icons/oceanmail-desktop.svg" "$ICON_BASE/scalable/apps/oceanmail-desktop.svg"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS_DIR" || true

echo "Done. Start it from your application menu or run: $BIN_DIR/oceanmail-desktop"
