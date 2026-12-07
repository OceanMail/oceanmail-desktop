#!/usr/bin/env python3
"""Rebrands OceanMail's bundled copy of Thunderbird as OceanMail Desktop.

Usage: rebrand.py <thunderbird dir> <icons dir> <version>

<thunderbird dir> is the unpacked Thunderbird (the folder holding omni.ja
and application.ini). <icons dir> holds the PNGs and .ico that icons.sh and
the build scripts render (oceanmail-<size>.png, oceanmail.ico) plus the
emblem and wordmark SVGs. Runs at package build time on Linux, for both the
Linux and the Windows package. Thunderbird's code is not changed; only
names, logos, a few stylesheets and the About text inside omni.ja are
replaced, so the program remains Thunderbird underneath and says so on the
About window.

What it changes:
- brand.ftl / brand.dtd / brand.properties: the product is called
  "OceanMail Desktop" everywhere Thunderbird uses its brand name (window
  titles, menus, dialogs). The vendor stays Mozilla, which keeps statements
  such as "sends data to Mozilla" accurate.
- About window: OceanMail emblem and wordmark, "Based on Mozilla
  Thunderbird", no update box, no update channel line, no Thunderbird
  donation appeal or codename logo.
- Settings: the whole "Updates" section is removed (display: none), not
  just disabled.
- Help menus: Thunderbird's "Get Involved", "Make a Donation" and "Share
  Ideas and Feedback" items are hidden.
- Window and taskbar icons: chrome/icons/default holds OceanMail icons
  (PNG for Linux, .ico for Windows).
- application.ini: BuildID is the build time, so an upgrade over an
  older OceanMail build discards cached copies of the old files.
"""
import re
import shutil
import sys
import time
import zipfile
from pathlib import Path

TB, ICONS, VERSION = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
PRODUCT = "OceanMail Desktop"
SHORTER = "OceanMail"


def fail(msg):
    sys.exit(f"rebrand.py: {msg}")


def sub_once(text, pattern, repl, name, flags=0):
    new, n = re.subn(pattern, repl, text, flags=flags)
    if n == 0:
        fail(f"pattern not found in {name}: {pattern}")
    return new


# ---------------------------------------------------------------- omni.ja
edits = {}


def edit(name, fn):
    edits[name] = fn


def brand_ftl(t):
    t = sub_once(t, r"(?m)^-brand-shorter-name = .*$", f"-brand-shorter-name = {SHORTER}", "brand.ftl")
    t = sub_once(t, r"(?m)^-brand-short-name = .*$", f"-brand-short-name = {PRODUCT}", "brand.ftl")
    t = sub_once(t, r"(?m)^-brand-full-name = .*$", f"-brand-full-name = {PRODUCT}", "brand.ftl")
    t = sub_once(t, r"(?m)^-brand-product-name = .*$", f"-brand-product-name = {PRODUCT}", "brand.ftl")
    t = sub_once(
        t, r"(?m)^trademarkInfo = .*$",
        "trademarkInfo = Based on Mozilla Thunderbird. Mozilla Thunderbird and the Thunderbird logos are trademarks of the Mozilla Foundation.",
        "brand.ftl")
    return t


def brand_dtd(t):
    t = sub_once(t, r'brandShortName\s+"[^"]*"', f'brandShortName        "{PRODUCT}"', "brand.dtd")
    t = sub_once(t, r'brandShorterName\s+"[^"]*"', f'brandShorterName      "{SHORTER}"', "brand.dtd")
    t = sub_once(t, r'brandFullName\s+"[^"]*"', f'brandFullName         "{PRODUCT}"', "brand.dtd")
    t = sub_once(t, r'brandProductName\s+"[^"]*"', f'brandProductName      "{PRODUCT}"', "brand.dtd")
    t = sub_once(t, r'trademarkInfo\.part1\s+"[^"]*"',
                 'trademarkInfo.part1   "Based on Mozilla Thunderbird. Mozilla Thunderbird and the Thunderbird logos are trademarks of the Mozilla Foundation."',
                 "brand.dtd", re.S)
    return t


def brand_properties(t):
    t = sub_once(t, r"(?m)^brandShortName=.*$", f"brandShortName={PRODUCT}", "brand.properties")
    t = sub_once(t, r"(?m)^brandShorterName=.*$", f"brandShorterName={SHORTER}", "brand.properties")
    t = sub_once(t, r"(?m)^brandFullName=.*$", f"brandFullName={PRODUCT}", "brand.properties")
    return t


def about_ftl(t):
    for ident in ("aboutDialog-version", "aboutDialog-version-nightly",
                  "aboutdialog-version-arch", "aboutdialog-version-arch-nightly"):
        t = sub_once(t, rf"(?m)^({re.escape(ident)} = )", r"\1Based on Mozilla Thunderbird ", "aboutDialog.ftl")
    # The stock line says the product "is designed by Mozilla", which is not
    # true of OceanMail Desktop. Keep both links Thunderbird's markup expects.
    return sub_once(
        t, r"(?m)^community-desc = .*$",
        "community-desc = { -brand-short-name } is built on Mozilla Thunderbird, made by "
        '<a data-l10n-name="community-mozilla-link">{ -vendor-short-name }</a> and a '
        '<a data-l10n-name="community-credits-link">global community</a> working together '
        "to keep the Web open, public and accessible to all.",
        "aboutDialog.ftl")


ABOUT_CSS = """
/* OceanMail Desktop: OceanMail owns updates of its bundled base, so the
   About window has no update box at all, and no Thunderbird channel line,
   codename logo, donation appeal or distribution id. */
#updateBox,
#currentChannelText,
#codenameLogo,
#contributeDesc,
#distributionId {
  display: none !important;
}
#leftBox {
  background-size: 190px auto;
  background-position: center top 10px;
}
#rightBox {
  background-size: 220px auto;
}
/* OceanMail's own name and version first, the Thunderbird base below. */
#distribution {
  order: -1;
  font-weight: 600;
  font-size: 1.1em;
  margin-top: 8px;
}
#releasenotes {
  display: none !important;
}
"""

PREFS_CSS = """
/* OceanMail Desktop: no Thunderbird update section in Settings. */
#updatesCategory,
#updateApp {
  display: none !important;
}
"""

HIDE_MENU_IDS = ("getInvolved", "donationsPage", "feedbackPage",
                 "appmenu_getInvolved", "appmenu_donationsPage", "appmenu_feedbackPage")


def hide_menu_items(t):
    for ident in HIDE_MENU_IDS:
        t = re.sub(rf'(<(?:menuitem|toolbarbutton)\b[^>]*\bid="{ident}")', r'\1 hidden="true"', t)
    return t


edit("localization/en-US/branding/brand.ftl", brand_ftl)
edit("chrome/en-US/locale/branding/brand.dtd", brand_dtd)
edit("chrome/en-US/locale/branding/brand.properties", brand_properties)
edit("localization/en-US/messenger/aboutDialog.ftl", about_ftl)
edit("chrome/messenger/content/branding/aboutDialog.css", lambda t: t + ABOUT_CSS)

svg = lambda p: (ICONS / p).read_bytes()
png = lambda size: (ICONS / f"oceanmail-{size}.png").read_bytes()
replace = {
    "chrome/messenger/content/branding/about-logo.svg": svg("oceanmail-emblem.svg"),
    "chrome/messenger/content/branding/about-wordmark.svg": svg("oceanmail-wordmark.svg"),
    "chrome/messenger/content/branding/logo-gradient.svg": svg("oceanmail-emblem.svg"),
    "chrome/messenger/content/branding/about-logo.png": png(256),
    "chrome/messenger/content/branding/about-logo@2x.png": png(256),
    "chrome/messenger/content/branding/about.png": png(128),
    "chrome/messenger/content/branding/icon32.png": png(32),
    "chrome/messenger/content/branding/icon48.png": png(48),
    "chrome/messenger/content/branding/icon64.png": png(64),
    "chrome/messenger/content/branding/icon128.png": png(128),
    "chrome/messenger/content/branding/icon256.png": png(256),
}

omni = TB / "omni.ja"
src = zipfile.ZipFile(omni)
names = src.namelist()
for required in list(edits) + list(replace):
    if required not in names:
        fail(f"{required} not found in omni.ja (Thunderbird layout changed?)")

# Settings and help menus: find the files rather than hard-coding paths.
prefs_css = [n for n in names if n.endswith("/preferences/preferences.css") and "messenger" in n]
if not prefs_css:
    fail("no messenger preferences.css in omni.ja")
for name in prefs_css:
    edit(name, lambda t: t + PREFS_CSS)


def hide_update_section(t):
    # Belt and braces with PREFS_CSS: an inline display:none on the update
    # category header and the update group themselves.
    for ident in ("updateApp", "updatesCategory"):
        tag = re.search(rf'<[a-z:]+\b[^>]*\bid="{ident}"[^>]*>', t)
        if tag and "style=" in tag.group(0):
            fail(f"#{ident} in preferences.xhtml already has a style attribute")
    t = sub_once(t, r'(<[a-z:]+\b[^>]*\bid="updateApp")', r'\1 style="display: none !important;"',
                 "preferences.xhtml")
    return re.sub(r'(<[a-z:]+\b[^>]*\bid="updatesCategory")', r'\1 style="display: none !important;"', t)


PREFS_XHTML = "chrome/messenger/content/messenger/preferences/preferences.xhtml"
if PREFS_XHTML not in names:
    fail(f"{PREFS_XHTML} not found in omni.ja")
edit(PREFS_XHTML, hide_update_section)
print("rebrand.py: settings stylesheets: " + ", ".join(prefs_css))
menu_files = [n for n in names if n.endswith(".xhtml") and n.startswith("chrome/messenger/content/")]
hidden_count = 0
for name in menu_files:
    text = src.read(name).decode("utf-8")
    if any(f'id="{i}"' in text for i in HIDE_MENU_IDS):
        edit(name, hide_menu_items)
        hidden_count += 1
if hidden_count == 0:
    fail("no Thunderbird help menu items found to hide")

tmp = omni.with_suffix(".ja.new")
with zipfile.ZipFile(tmp, "w", zipfile.ZIP_STORED) as out:
    for info in src.infolist():
        data = src.read(info)
        if info.filename in replace:
            data = replace[info.filename]
        elif info.filename in edits:
            data = edits[info.filename](data.decode("utf-8")).encode("utf-8")
        zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
        zi.external_attr = info.external_attr
        zi.compress_type = zipfile.ZIP_STORED
        out.writestr(zi, data)
src.close()
tmp.replace(omni)
print(f"rebrand.py: omni.ja: {len(edits)} files edited, {len(replace)} images replaced, menus hidden in {hidden_count} files")

# ------------------------------------------------------- window icons
icon_dir = TB / "chrome" / "icons" / "default"
icon_dir.mkdir(parents=True, exist_ok=True)
for old in icon_dir.glob("default*.png"):
    old.unlink()
for size in (16, 22, 24, 32, 48, 64, 128, 256):
    source = ICONS / f"oceanmail-{size}.png"
    if not source.exists():
        source = ICONS / "oceanmail-24.png" if size == 22 else None
    if source:
        shutil.copy(source, icon_dir / f"default{size}.png")
for old in icon_dir.glob("msgcomposeWindow*.png"):
    size = re.search(r"(\d+)", old.name).group(1)
    shutil.copy(ICONS / f"oceanmail-{size}.png", old)
symbolic = icon_dir / "TB-symbolic.svg"
if symbolic.exists():
    mono = re.sub(r'fill="#[0-9a-fA-F]{6}"', 'fill="#000000"', svg("oceanmail-emblem.svg").decode())
    symbolic.write_text(mono)
# Windows looks for <window id>.ico, then default.ico, in this folder.
ico = ICONS / "oceanmail.ico"
if ico.exists():
    for name in ("default.ico", "messengerWindow.ico", "msgcomposeWindow.ico"):
        shutil.copy(ico, icon_dir / name)

# ------------------------------------------------------ application.ini
ini_path = TB / "application.ini"
ini = ini_path.read_text()
# A new numeric BuildID per build (UTC build time) makes Gecko discard its
# startup cache when a newer OceanMail build is installed over an older one.
ini = sub_once(ini, r"(?m)^BuildID=.*$", "BuildID=" + time.strftime("%Y%m%d%H%M%S", time.gmtime()), "application.ini")
ini_path.write_text(ini)

# ------------------------------------------------------ distribution.ini
# Shown on the About window under the version line.
dist = TB / "distribution"
dist.mkdir(exist_ok=True)
(dist / "distribution.ini").write_text(
    "[Global]\n"
    "id=oceanmail-desktop\n"
    f"version={VERSION}\n"
    f"about={PRODUCT} {VERSION}\n"
)
print("rebrand.py: done")
