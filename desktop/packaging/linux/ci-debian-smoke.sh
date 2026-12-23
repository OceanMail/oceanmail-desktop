#!/usr/bin/env bash
# CI: installs and starts the Linux tarball on a clean Debian 13.
#   ci-debian-smoke.sh <tarball> <evidence dir>
# Runs as root in a fresh debian:trixie container (it installs packages and
# adds a user); OceanMail itself runs as an ordinary user. The tarball is the
# one the `linux` job built on Ubuntu, so this shows that build runs on
# Debian. INTEGRATION evidence only: it does not exercise mail or a real
# desktop session.
set -euo pipefail

TARBALL=$(readlink -f "$1")
mkdir -p "$2"
EVIDENCE=$(readlink -f "$2")
PKG_DIR=$(cd "$(dirname "$0")/.." && pwd)

# Libraries OceanMail needs that a bare Debian 13 lacks. A Debian desktop
# already has them. Keep in step with packaging/README.md.
RUNTIME_PACKAGES="libgtk-3-0t64 libasound2t64 libx11-xcb1"

# shellcheck source=/dev/null
. /etc/os-release
if [ "$ID" != debian ] || [ "$VERSION_ID" != 13 ]; then
    echo "::error::expected Debian 13, got $PRETTY_NAME"
    exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# shellcheck disable=SC2086 # a list of package names
apt-get install -y -qq --no-install-recommends $RUNTIME_PACKAGES >/dev/null

mkdir /opt/om
tar -C /opt/om -xzf "$TARBALL"
SRC=$(echo /opt/om/oceanmail-desktop-*)

# Before the test tools below are installed, because they bring libraries of
# their own that could hide a missing one.
missing=$(find "$SRC/thunderbird" -type f \( -name '*.so' -o -perm -u+x \) -print0 |
    LD_LIBRARY_PATH="$SRC/thunderbird" xargs -0 -n1 ldd 2>/dev/null |
    awk '/not found/' | sort -u)
if [ -n "$missing" ]; then
    echo "::error title=Debian 13 libraries::not provided by $RUNTIME_PACKAGES: $(printf '%s' "$missing" | tr '\n' ';')"
    exit 1
fi
echo "PASS every shared library is found on $PRETTY_NAME $(cat /etc/debian_version) with: $RUNTIME_PACKAGES"

apt-get install -y -qq --no-install-recommends \
    nodejs procps xvfb xauth x11-utils imagemagick >/dev/null

useradd -m sailor
mkdir /tmp/shots
chown sailor /tmp/shots
rc=0
runuser -u sailor -- env HOME=/home/sailor SRC="$SRC" PKG_DIR="$PKG_DIR" bash -euo pipefail <<'USEREOF' || rc=$?
cd "$HOME"
"$SRC/install.sh"
app="$HOME/.local/bin/oceanmail-desktop"
profile="$HOME/.local/share/oceanmail-desktop/profile"

# It must still be running when the time is up (124); an early exit fails.
code=0
timeout -k 15 90 "$app" --headless || code=$?
if [ "$code" -ne 124 ]; then
    echo "::error title=Debian 13 start::headless OceanMail stopped by itself with exit code $code"
    exit 1
fi
node "$PKG_DIR/smoke-check.mjs" "$profile"

# A window opens on a virtual display.
xvfb-run -a -s "-screen 0 1440x900x24" sh -c '
    "$HOME/.local/bin/oceanmail-desktop" & sleep 40
    import -window root /tmp/shots/oceanmail-debian13.png || true
    for w in $(xwininfo -root -children | awk "/^ +0x/ {print \$1}"); do
        xwininfo -id "$w" | grep -q "Map State: IsViewable" || continue
        xprop -id "$w" WM_CLASS
    done > /tmp/shots/windows.txt 2>/dev/null
    pkill -f "[o]ceanmail-desktop/thunderbird/" || true' || true
if ! grep -q '"OceanMail"$' /tmp/shots/windows.txt; then
    echo "::error title=Debian 13 window::no visible OceanMail window; windows seen: $(tr '\n' ';' < /tmp/shots/windows.txt)"
    exit 1
fi
echo "PASS a visible OceanMail window opened"

"$HOME/.local/lib/oceanmail-desktop/uninstall.sh"
test ! -e "$HOME/.local/lib/oceanmail-desktop"
test -d "$profile"
"$SRC/uninstall.sh" --purge
test ! -e "$HOME/.local/share/oceanmail-desktop"
echo "PASS uninstall kept the profile; uninstall --purge removed it"
USEREOF
cp /tmp/shots/* "$EVIDENCE/" || true
chmod -R a+rX "$EVIDENCE"
[ "$rc" -eq 0 ] || exit "$rc"
echo "::notice title=Debian 13::OceanMail Desktop installed, started headless and in a window, and uninstalled on $PRETTY_NAME $(cat /etc/debian_version); packages needed on a bare system: $RUNTIME_PACKAGES"
