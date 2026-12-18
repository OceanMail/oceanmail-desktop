#!/usr/bin/env bash
# Launches OceanMail Desktop's development spike: a Thunderbird instance
# running against an OceanMail-only profile, with the mandatory OceanMail
# extension loaded, isolated from the operator's normal Thunderbird profile
# and from any other Thunderbird installation on this machine.
#
# Isolation approach (see docs/decisions/0005-thunderbird-client-foundation.md,
# "OceanMail Desktop must coexist with stock Thunderbird"):
#   - runs with -no-remote -profile <isolated dir>, so it never attaches to
#     an already-running Thunderbird or touches ~/.thunderbird;
#   - all OceanMail-specific prefs/extension state live only inside that
#     profile directory (desktop/.dev-profile by default), never in the
#     shared Thunderbird binary or any other profile;
#   - the mandatory extension is loaded via a per-profile "extension proxy
#     file" pointing at desktop/extension/, so nothing is installed into the
#     shared Thunderbird binary's own distribution/extensions directory.
#
# This script deliberately does NOT use any system-installed/apt-packaged
# Thunderbird. It requires the pinned vendored copy fetched by
# fetch-thunderbird.sh (desktop/.vendor/, gitignored). OceanMail Desktop dev
# tooling must never launch or depend on the operator's own Thunderbird
# install, even with an isolated profile, so it can never affect that binary
# or its update state. See docs/THUNDERBIRD_BASELINE.md.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
EXTENSION_DIR="$DESKTOP_DIR/extension"
PROFILE_DIR="${OCEANMAIL_DEV_PROFILE:-$DESKTOP_DIR/.dev-profile}"
EXTENSION_ID="oceanmail@oceanmail.dev"
PINNED_VERSION="153.9.0esr"
DEFAULT_THUNDERBIRD_BIN="$DESKTOP_DIR/.vendor/thunderbird-${PINNED_VERSION}/thunderbird/thunderbird"
THUNDERBIRD_BIN="${OCEANMAIL_THUNDERBIRD_BIN:-$DEFAULT_THUNDERBIRD_BIN}"

if [[ ! -x "$THUNDERBIRD_BIN" ]]; then
    echo "ERROR: pinned Thunderbird binary not found at $THUNDERBIRD_BIN" >&2
    echo "Run scripts/fetch-thunderbird.sh first. This script refuses to fall" >&2
    echo "back to any system-installed Thunderbird (see docs/THUNDERBIRD_BASELINE.md)." >&2
    exit 2
fi

mkdir -p "$PROFILE_DIR/extensions"

# Profile-scoped preferences only. Deliberately NOT policies.json: policies.json
# is installed at the machine/application level and would risk affecting a
# separately installed stock Thunderbird, which Decision 0005 explicitly
# forbids. user.js only affects this one profile directory.
#
# The prefs are the packaged ones, copied from the one shared file, so a dev
# run behaves like the package (no Contacts prompt, no System Integration
# dialog, no telemetry; desktop #255). Each pref is explained there.
cp "$DESKTOP_DIR/packaging/common/oceanmail-user.js" "$PROFILE_DIR/user.js"

# Extension proxy file: a single line containing the absolute path to the
# unpacked extension. Thunderbird loads it directly from that path instead of
# copying it into the profile, so edits under extension/ take effect on next
# launch without reinstalling.
printf '%s' "$EXTENSION_DIR" > "$PROFILE_DIR/extensions/$EXTENSION_ID"

echo "Launching OceanMail Desktop dev spike"
echo "  Thunderbird binary: $(command -v "$THUNDERBIRD_BIN")"
echo "  Isolated profile:   $PROFILE_DIR"
echo "  Extension source:   $EXTENSION_DIR"

exec "$THUNDERBIRD_BIN" -no-remote -profile "$PROFILE_DIR" "$@"
