#!/usr/bin/env bash
# Prints the version part of a download's file name, in the style of
# Windows ISO names (build.YYMMDD-HHMM):
#   before 1.0.0:  X.Y.Z.BUILD.YYMMDD-HHMM   e.g. 0.3.6.842.261221-1113
#   1.0.0 on:      X.Y.Z.BUILD
# BUILD is the CI build number (ADR-021 +BUILD; OCEANMAIL_BUILD, default 0).
# The date is the UTC commit time of HEAD, so every platform of one CI run
# gets the same name; OCEANMAIL_BUILD_DATE (YYMMDD-HHMM) overrides it, and
# outside git the current UTC time is used.
# Usage: download-name.sh <X.Y.Z>
set -euo pipefail

VERSION="${1:?usage: download-name.sh <X.Y.Z>}"
case "$VERSION" in
    [0-9]*.[0-9]*.[0-9]*) ;;
    *) echo "version must be X.Y.Z: $VERSION" >&2; exit 1 ;;
esac
BUILD="${OCEANMAIL_BUILD:-0}"
case "$BUILD" in ''|*[!0-9]*) echo "OCEANMAIL_BUILD must be a number: $BUILD" >&2; exit 1 ;; esac
IFS=. read -r V1 V2 V3 _ <<< "$VERSION"
OUT="$V1.$V2.$V3.$BUILD"

if [[ "$V1" == 0 ]]; then
    STAMP="${OCEANMAIL_BUILD_DATE:-}"
    if [[ -z "$STAMP" ]]; then
        HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
        STAMP="$(TZ=UTC git -C "$HERE" log -1 --format=%cd --date=format-local:%y%m%d-%H%M 2>/dev/null || true)"
        [[ -n "$STAMP" ]] || STAMP="$(date -u +%y%m%d-%H%M)"
    fi
    [[ "$STAMP" =~ ^[0-9]{6}-[0-9]{4}$ ]] || { echo "OCEANMAIL_BUILD_DATE must be YYMMDD-HHMM: $STAMP" >&2; exit 1; }
    OUT="$OUT.$STAMP"
fi
echo "$OUT"
