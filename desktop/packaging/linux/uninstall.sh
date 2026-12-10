#!/bin/sh
# Removes a per-user OceanMail Desktop install made by install.sh.
#   ./uninstall.sh                remove the application, keep mail data
#   ./uninstall.sh --purge        also delete the OceanMail profile (mail!)
#   --prefix P                    match the prefix used for install
# Only OceanMail-owned paths are removed; Thunderbird installs and
# ~/.thunderbird are never touched.
set -eu

PREFIX="$HOME/.local"
PURGE=0
while [ $# -gt 0 ]; do
    case "$1" in
        --purge) PURGE=1 ;;
        --prefix) PREFIX=$2; shift ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
    shift
done

rm -f "$PREFIX/bin/oceanmail-desktop" "$PREFIX/share/applications/oceanmail-desktop.desktop"
for d in "$PREFIX"/share/icons/hicolor/*/apps; do
    rm -f "$d/oceanmail-desktop.png" "$d/oceanmail-desktop.svg"
done
rm -rf "$PREFIX/lib/oceanmail-desktop"
echo "Removed OceanMail Desktop application files."

if [ "$PURGE" = 1 ]; then
    DATA_HOME=${XDG_DATA_HOME:-"$HOME/.local/share"}
    rm -rf "$DATA_HOME/oceanmail-desktop"
    # Gecko's own app-data folder (crash-report and ping markers only),
    # set by oceanmail-app.ini with MOZ_LEGACY_HOME=1.
    rm -rf "$HOME/.oceanmail-desktop"
    echo "Removed OceanMail profile and local mail data."
else
    echo "Kept your OceanMail profile and mail (use --purge to delete it)."
fi
