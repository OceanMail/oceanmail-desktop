OceanMail Desktop (development preview)
=======================================

Email for boats over HF radio. This is an experimental 0.x build for
testing; it is not distress equipment.

What is inside
--------------
- OceanMail's own copy of Mozilla Thunderbird 153.9.0esr (unmodified
  Mozilla release binaries; Mozilla's updater kept and pointed at the
  OceanMail update server, which offers Mozilla's own signed updates
  over the Internet only).
  Thunderbird is licensed under the Mozilla Public License 2.0; source:
  https://archive.mozilla.org/pub/thunderbird/releases/153.9.0esr/source/
- The mandatory OceanMail extension (AGPL-3.0-only).

Coexistence with Thunderbird
----------------------------
OceanMail Desktop runs its own Thunderbird copy against its own profile.
It does not use, change, or remove any Thunderbird you already have, its
profiles, accounts, mail or settings, and it does not ask to become the
system's default mail application.

Profile (your OceanMail mail and settings)
------------------------------------------
- Linux:   ~/.local/share/oceanmail-desktop/profile
- Windows: %LOCALAPPDATA%\OceanMail\Desktop\Profile
- macOS:   ~/Library/Application Support/OceanMail Desktop/Profile
Uninstalling keeps the profile unless you remove it yourself
(Linux and macOS: ./uninstall.sh --purge).

Thunderbird's own small app-data files (crash-report and ping markers)
go to an OceanMail folder, not to Thunderbird's:
- Linux:   ~/.oceanmail-desktop and ~/.cache/oceanmail-desktop
           (removed by ./uninstall.sh --purge)
- Windows: %APPDATA%\OceanMail\Desktop
- macOS:   "OceanMail Desktop" folders under ~/Library and
           ~/Library/Caches (removed by ./uninstall.sh --purge)

Current preview limits
----------------------
This preview still provisions the development lab accounts
(ship@station.test, bob@station.test on 127.0.0.1) and shows demo data in
Available and Sent status. It does not yet pair with a real Station on
the boat network.
