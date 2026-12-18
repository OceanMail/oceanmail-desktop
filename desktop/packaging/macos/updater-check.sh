#!/bin/bash
# CI only (desktop #23): does Mozilla's updater apply a partial MAR to the
# Thunderbird.app nested inside OceanMail Desktop.app, and do OceanMail's
# distribution/ files survive it?
#
# Works on a throwaway copy under a temp folder, never on the installed
# bundle. Puts Mozilla's 153.8.0esr Thunderbird.app (checksum-checked) in
# that copy with OceanMail's distribution/ files added, as build-macos.sh
# does, then runs the copy's own updater on Mozilla's signed
# 153.8.0esr -> 153.9.0esr partial MAR (checksum-checked). No Mozilla file
# is edited (ADR-018); the updater does the only writes inside
# Thunderbird.app.
#
# The update check itself (update.xml over the network) is not exercised:
# that needs the OceanMail update server (Desktop #45). This applies the
# MAR the way the updater does after a download.
#
# Usage: updater-check.sh "<installed OceanMail Desktop.app>"
set -euo pipefail

APP="$1"
FROM="153.8.0esr"
TO="153.9.0esr"
REL="https://ftp.mozilla.org/pub/thunderbird/releases"
MAR_NAME="thunderbird-$FROM-$TO.partial.mar"

W="$(mktemp -d /tmp/om-update.XXXXXX)"
# Mozilla downloads retry transient failures (timeouts, 408/429/5xx, refused
# connections) but not a 404 (desktop #238). Checksum files go to a file, not
# a pipe, so a retried transfer starts the file over.
fetch() { curl -fsSL --retry 3 --retry-delay 5 --retry-connrefused "$@"; }
COPY="$W/OceanMail Desktop.app"
TB="$COPY/Contents/Resources/Thunderbird.app"
DIST="$TB/Contents/Resources/distribution"

ditto "$APP" "$COPY"
ditto "$DIST" "$W/distribution.before"

# Mozilla's older Thunderbird.app, checked against its release's SHA256SUMS.
fetch -o "$W/old.dmg" "$REL/$FROM/mac/en-US/Thunderbird%20$FROM.dmg"
fetch -o "$W/SHA256SUMS" "$REL/$FROM/SHA256SUMS"
want="$(grep -E "^[0-9a-f]{64} +mac/en-US/Thunderbird ${FROM//./\\.}\.dmg$" "$W/SHA256SUMS" | awk '{print $1}' || true)"
got="$(shasum -a 256 "$W/old.dmg" | awk '{print $1}')"
if [ -z "$want" ] || [ "$want" != "$got" ]; then
  echo "::error::Thunderbird $FROM dmg sha256 $got does not match Mozilla's SHA256SUMS (${want:-no line})"; exit 1
fi
mkdir "$W/mnt"
hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$W/mnt" "$W/old.dmg" > /dev/null
rm -rf "$TB"
ditto "$W/mnt/Thunderbird.app" "$TB"
hdiutil detach "$W/mnt" -quiet
ditto "$W/distribution.before" "$DIST"

version() { grep -m1 '^Version=' "$TB/Contents/Resources/application.ini" | cut -d= -f2; }
before="$(version)"
echo "Before: Thunderbird $before in $TB"

# Mozilla's signed partial MAR, checked against the target release's SHA512SUMS.
fetch -o "$W/partial.mar" "$REL/$TO/update/mac/en-US/$MAR_NAME"
fetch -o "$W/SHA512SUMS" "$REL/$TO/SHA512SUMS"
want="$(grep -E "^[0-9a-f]{128} +update/mac/en-US/${MAR_NAME//./\\.}$" "$W/SHA512SUMS" | awk '{print $1}' || true)"
got="$(shasum -a 512 "$W/partial.mar" | awk '{print $1}')"
if [ -z "$want" ] || [ "$want" != "$got" ]; then
  echo "::error::$MAR_NAME sha512 does not match Mozilla's SHA512SUMS (${want:-no line})"; exit 1
fi
echo "MAR: $MAR_NAME ($(stat -f %z "$W/partial.mar") bytes), sha512 matches Mozilla's SHA512SUMS"

# The updater runs from a copy, as Thunderbird runs it from the update
# folder, so it can replace its own bundle.
UPD="$W/update"
mkdir "$UPD"
cp "$W/partial.mar" "$UPD/update.mar"
# As after a download: the update waits to be applied.
echo pending > "$UPD/update.status"
ditto "$TB/Contents/MacOS/updater.app" "$W/updater.app"
UPDATER="$(find "$W/updater.app/Contents/MacOS" -type f -perm -u+x | head -1)"
echo "Updater: $UPDATER"
rc=0
# ESR 153's command line, as nsUpdateDriver.cpp starts it: arg-version 3,
# patch dir, install dir, apply-to dir, which-invocation "first". No
# wait-pid: nothing is running from the copy (Gaeta's B1 on #23).
"$UPDATER" 3 "$UPD" "$TB" "$TB" first > "$W/updater.out" 2>&1 || rc=$?
echo "Updater exit code: $rc"
sed -n '1,40p' "$W/updater.out"
status="$(cat "$UPD/update.status" 2>/dev/null || echo "missing")"
echo "update.status: $status"
for log in "$UPD/update.log" "$UPD/last-update.log"; do
  if [ -f "$log" ]; then echo "--- tail of $(basename "$log")"; tail -25 "$log"; fi
done

after="$(version)"
dist_ok=yes
diff -r "$W/distribution.before" "$DIST" || dist_ok=no
codesign --verify --deep --strict "$TB" > /dev/null 2>&1 && seal="valid" || seal="broken (distribution/ is not in Mozilla's seal)"
echo "::notice title=macOS updater (desktop #23)::update.status=$status, Thunderbird $before -> $after, distribution/ unchanged: $dist_ok, bundle seal after: $seal"

test "$status" = "succeeded"
test "$after" = "${TO%esr}"
test "$dist_ok" = yes
echo "PASS Mozilla's updater applied $MAR_NAME inside OceanMail Desktop.app; distribution/ survived"
