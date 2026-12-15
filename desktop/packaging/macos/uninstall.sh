#!/bin/sh
# Removes a per-user OceanMail Desktop install made by install.sh.
#   ./uninstall.sh                remove the application, keep mail data
#   ./uninstall.sh --purge        also delete the OceanMail profile (mail!)
#                                 and Gecko's OceanMail app-data and cache
#                                 folders (no mail)
#   --prefix DIR                  match the prefix used for install
# Only OceanMail-owned paths are removed; Thunderbird installs and
# ~/Library/Thunderbird are never touched.
set -eu

PREFIX="$HOME/Applications"
PURGE=0
while [ $# -gt 0 ]; do
    case "$1" in
        --purge) PURGE=1 ;;
        --prefix) PREFIX=$2; shift ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
    shift
done

rm -rf "$PREFIX/OceanMail Desktop.app"
echo "Removed OceanMail Desktop application files."

if [ "$PURGE" = 1 ]; then
    # The mail profile, and Gecko's app-data and cache folders for
    # OceanMail (crash-report and ping markers, profile bookkeeping; no
    # mail), set by oceanmail-app.ini [App] Profile=OceanMail Desktop.
    rm -rf "$HOME/Library/Application Support/OceanMail Desktop" \
        "$HOME/Library/OceanMail Desktop" \
        "$HOME/Library/Caches/OceanMail Desktop"
    echo "Removed OceanMail profile, local mail data and app data."
else
    echo "Kept your OceanMail profile and mail (use --purge to delete it)."
fi
