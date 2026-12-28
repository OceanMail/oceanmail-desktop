# OceanMail Desktop packages (development preview)

Builds installable OceanMail Desktop packages for Linux x86_64, Windows
x64 and macOS (#125), following Decision 0005/0006: an OceanMail-controlled package carrying
its own pinned Thunderbird base plus the mandatory extension, with its own
launcher, profile, shortcuts and uninstall, side by side with any stock
Thunderbird.

| Platform | Output | Install |
|---|---|---|
| Linux | `oceanmail-desktop-<v>-linux-x86_64.tar.gz` | unpack, `./install.sh` (per user, `~/.local`); `uninstall.sh [--purge]` |
| Windows | `OceanMail-Desktop-<v>-windows-x64-setup.exe` | per user, no admin; `%LOCALAPPDATA%\Programs\OceanMail Desktop` |
| Windows | `OceanMail-Desktop-<v>-windows-x64.zip` | portable folder; run `OceanMail.exe` |
| macOS | `OceanMail-Desktop-<v>-macos.zip` | unpack, `./install.sh` (per user, `~/Applications/OceanMail Desktop.app`); `uninstall.sh [--purge]` |

`<v>` is the download name from `common/download-name.sh`, in the style of
Windows ISO names: before 1.0.0 it is `X.Y.Z.BUILD.YYMMDD-HHMM`, for example
`OceanMail-Desktop-0.3.6.842.261221-1113-windows-x64-setup.exe`; from 1.0.0
on the date is dropped (`X.Y.Z.BUILD`). BUILD is the CI run number
(`OCEANMAIL_BUILD`), the date is HEAD's commit time in UTC
(`OCEANMAIL_BUILD_DATE` overrides it), so one CI run gives every platform
the same name. The CI artifacts carry the same name. Inside the Windows
package the version stays four-part (`X.Y.Z.BUILD`, Settings > Apps and
`OceanMail.exe`).

CI (`.github/workflows/desktop-packages.yml`) builds all four, installs each
one, launches it headless, checks `extensions.json` (extension and theme
active), takes a screenshot of a real window, uninstalls, and uploads the
packages and screenshots as workflow artifacts. Nothing is published.

Local builds: `packaging/build-linux.sh` and `packaging/build-windows.sh`
(both run on Linux), `packaging/build-macos.sh` (runs on macOS only: it
needs `hdiutil`, `ditto` and `iconutil`). See each script's header for the
tools it needs.

## What a package contains

- OceanMail's own copy of Thunderbird `153.9.0esr`, checksum-pinned
  (Linux: `scripts/fetch-thunderbird.sh`; Windows:
  `windows/thunderbird-win64.sha256`, equal to Mozilla's `SHA256SUMS`).
  Mozilla's files, updater included, are untouched (ADR-018), so Mozilla's
  signed partial updates apply. `distribution/policies.json` (inside this
  copy only) sets `AppUpdateURL` to the OceanMail update server
  (`updates.oceanmail.fyi`), which decides which Mozilla ESR build is
  offered. Update checks need real Internet; offline they simply fail.
  The update button stays visible. Linux installs per user only (no
  `.deb`/`/opt`), because the updater must be able to write the install
  folder.
- `extension/`: the mandatory OceanMail extension (test files excluded).
- `theme/`: the OceanMail theme (light, plus a night variant), from the
  `space.css` palette.
- `oceanmail-user.js`: profile preferences written as `user.js` on every
  start (the `dev-launch.sh` set plus: no default-mail-client prompt, no
  web start page, no usage-data upload).
- Launcher (`oceanmail-desktop` shell script / `OceanMail.exe`): creates the
  profile, writes `user.js` and the extension/theme proxy files, then runs
  the bundled Thunderbird with `-override <install dir>/oceanmail-app.ini
  -no-remote -profile <OceanMail profile>`. A missing `oceanmail-app.ini`
  stops the start with an error.
- `oceanmail-app.ini` (from `linux/` or `windows/`): Gecko app-data
  override, `[App] Profile=` and `RemotingName=oceanmail-desktop` only, read
  after the bundled `application.ini` (#126).

Profiles: Linux `~/.local/share/oceanmail-desktop/profile`, Windows
`%LOCALAPPDATA%\OceanMail\Desktop\Profile`, macOS
`~/Library/Application Support/OceanMail Desktop/Profile`. Uninstall keeps the profile
(it holds mail) unless the user removes it.

## macOS package (#125)

- One app bundle, `OceanMail Desktop.app`. Its executable is the launcher
  script `Contents/MacOS/oceanmail-desktop`. Everything else is in
  `Contents/Resources`: OceanMail's copy of Mozilla's `Thunderbird.app`
  (universal, from Mozilla's `.dmg`, checksum-pinned in
  `macos/thunderbird-mac.sha256`), `extension/`, `theme/`,
  `oceanmail-user.js`, `oceanmail-app.ini` and `oceanmail.icns`. CI checks
  the pin against Mozilla's `SHA256SUMS` line and fails on a mismatch
  (desktop #26).
- The bundle's minimum macOS (`LSMinimumSystemVersion`) is copied from the
  bundled `Thunderbird.app` at build time, never written by hand; the build
  stops if Thunderbird's value is missing (desktop #26).
- `install.sh` copies the bundle into `~/Applications` with `ditto`, so it
  is per user and Mozilla's updater can write it. Admin rights aren't
  needed.
- `oceanmail-app.ini` sets `[App] Profile=OceanMail Desktop`, so Gecko's own
  app-data and cache folders leave `~/Library/Thunderbird` and
  `~/Library/Caches/Thunderbird`. CI fails if either stock folder appears,
  and lists where the OceanMail ones went. `uninstall.sh --purge` removes
  the profile and those folders.
- **Bundle seal.** `distribution/policies.json` and `distribution.ini` go
  inside `Thunderbird.app/Contents/Resources`, where Gecko reads them on
  macOS. Adding them invalidates Mozilla's code-signature seal on the bundle
  (CI reports it), though Mozilla's binaries themselves are unchanged. A
  copy that isn't quarantined starts. One downloaded through a browser is
  quarantined, and Gatekeeper may refuse it as damaged until it's signed.
- Update path on macOS (desktop #23): `macos/updater-check.sh` runs in CI as
  a gate (since desktop #223). On a throwaway copy of the package with
  Mozilla's 153.8.0esr `Thunderbird.app` in place, it runs that copy's own
  updater on Mozilla's signed 153.8.0esr → 153.9.0esr partial MAR, both
  checked against Mozilla's checksums, and reports `update.status`, the
  version before and after, and whether `distribution/` survived. The update
  check over the network needs the OceanMail update server (Desktop #45) and
  is not covered.
- **Unsigned and not notarized.** Signing and notarization are deferred to
  their own issue. A development-preview tester can clear the quarantine on
  their own copy (`xattr -dr com.apple.quarantine "OceanMail Desktop"`
  before `./install.sh`). The package never does this itself.
- The running process is Mozilla's `Thunderbird.app`, so macOS takes its
  name and icon from that bundle. The extension's `oceanmailDockIcon`
  Experiment sets the running app's icon to the launcher's
  `oceanmail.icns` at startup (desktop #303, `docs/MACOS_DOCK_ICON.md`), so
  the Dock shows OceanMail's icon. Still Thunderbird's: the Dock icon for
  the moment before the extension starts, the menu bar name, and the icon
  on notifications. The launcher bundle's own icon and name apply in Finder
  and Launchpad. The `macos` CI job saves a full-resolution crop of the
  Dock, taken while OceanMail runs, as `oceanmail-dock.png` in the
  `screenshot-macos` artifact, so the icon can be checked by eye (desktop
  #286). Until Desktop 0.9 (#330) that job runs only when "Desktop
  packages" is started by hand ("Run workflow"), not on pull requests or
  pushes (#341). The last main run that produced the crop is run 51257974473
  (main ee7dae9, 2026-12-23), before that change.
- Gecko's folders, as observed in CI (macos-15): app data in
  `~/Library/OceanMail Desktop` (`Crash Reports/`, `Pending Pings/`), cache
  in `~/Library/Caches/OceanMail Desktop`; no `~/Library/Thunderbird`.
- First CI run (macos-15): the window opens with the OceanMail theme, and
  macOS asked for **Contacts** access, from Thunderbird's built-in macOS
  address book (`ldap_2.servers.osx`). `oceanmail-user.js` now sets
  `ldap_2.servers.osx.position` to 0, Thunderbird's own mark for that
  directory being removed, so the profile never loads it (desktop #25). CI
  checks that the bundled 153 ESR address book manager has that guard, and
  that the profile's `prefs.js` has `"ldap_2.servers.osx.dirType", -1`,
  which Thunderbird writes when it skips that directory. The first headless
  run didn't show lab-account provisioning in `prefs.js` within 75 s; on
  the GH #218 run it was there within 75 s, so the first run's miss was
  timing, not a macOS difference. The `macos` job, when started by hand,
  still waits up to 180 s and records when it appears.
- With the Contacts prompt gone, the screenshot showed Thunderbird's
  **System Integration** dialog ("Set as Default"), despite
  `mail.shell.checkDefaultClient` false: `messenger.js` also opens it until
  the Spotlight first run is done. `oceanmail-user.js` sets
  `mail.spotlight.firstRunDone` (and `mail.winsearch.firstRunDone` for
  Windows) to true, as Mozilla's enterprise build does; indexing stays off
  (desktop #223). CI checks this build still keys the dialog on that pref.
- Not checked yet: live pairing with a lab Station.

## Extension update manifest (updates.json)

The extension updates on its own channel (ADR-018 §5): Thunderbird reads the
extension's `update_url` (`https://updates.oceanmail.fyi/extension/updates.json`,
in `extension/manifest.json`) over real Internet only. For each extension
build, write the manifest that the update server will host:

```sh
node packaging/make-extension-updates.js --xpi dist/oceanmail-0.3.6.xpi --version 0.3.6
# optional: --out <path> (default: updates.json next to the .xpi)
#           --base-url <https://.../extension/> (default: the update_url's folder)
```

It writes one entry under the extension ID with `version`, `update_link`
(HTTPS, `<base-url><xpi file name>`), `update_hash` (`sha256:` and the
package's hash) and `applications.gecko.strict_min_version` from the
manifest. Until an OceanMail release key exists, HTTPS plus this hash is the
check (ADR-018 resolution 3). Thunderbird refuses a downloaded package whose
hash differs. The script refuses a `--version` that is not
`extension/manifest.json`'s version, an empty package and a non-HTTPS link.
It also reads the `manifest.json` inside the `.xpi` and refuses a package
whose own version or add-on ID differs, or that has no top-level
`manifest.json`, so an older build can't be published under a new version
(#353). It does not build the `.xpi`, upload anything or touch the update
server. Tests: `packaging/make-extension-updates.test.js`, with the hash
checked against `packaging/fixtures/fixture.xpi` and the package checks
against zip archives the test builds.

## Thunderbird update description (update.xml)

Thunderbird itself updates through Mozilla's updater, unchanged (ADR-018
§1-2). `AppUpdateURL` points it at the OceanMail update server, which
answers with Mozilla's own update description naming Mozilla's signed MARs.
For each ESR step, write that description:

```sh
node packaging/make-update-xml.js --from 153.8.0esr --to 153.9.0esr \
  --build-id <14-digit build ID> \
  --complete-url <https://...complete.mar> --complete-size <bytes> --complete-sha512 <hex> \
  [--partial-url <https://...partial.mar> --partial-size <bytes> --partial-sha512 <hex>] \
  [--details-url <https://...>] [--out update.xml]
```

Copy the URLs, sizes and SHA-512 hashes from Mozilla's release files (the
release's `SHA512SUMS` and the MARs' sizes). The script does not download or
upload anything. It writes `<updates><update ...><patch .../></update></updates>`
in the format Mozilla's update server sends: `type`, `displayVersion`,
`appVersion`, `platformVersion`, `buildID` and an optional `detailsURL`, then one
`<patch>` each for the complete MAR and, if given, the partial MAR, with `URL`,
`hashFunction="sha512"`, `hashValue` and `size`.

It refuses:
- a `--to` other than the ESR pinned in `scripts/fetch-thunderbird.sh`
- a `--from` that is not older
- a size that is 0 or not plain decimal digits (so no `0x10` or `1e3`), a hash that is not SHA-512, and a non-HTTPS URL
- a flag given more than once

A partial MAR applies only to the build it was made from, so write one file per
source version. The updater checks Mozilla's signature on every MAR, so this
file cannot make it install anything else. Where the server keeps these files,
and how it picks one per request, belongs to Desktop #45 and is still open.
Tests: `packaging/make-update-xml.test.js`, against
`packaging/fixtures/update-153.8.0esr-to-153.9.0esr.xml`.

## Choices made here (minor, reversible)

- Profile-scoped `user.js` + proxy files, the mechanism already proven by
  `dev-launch.sh`, rather than `distribution/extensions` or
  `defaults/pref` in the app directory.
- `policies.json` only inside OceanMail's own Thunderbird copy (never
  machine-wide or in the registry). `THUNDERBIRD_BASELINE.md` avoided
  `policies.json` for account setup in development because the dev setup
  shares no app directory; in a package the copy is OceanMail's alone.
- Per-user Windows install (no admin rights), HKCU uninstall entry only.
  `windows-smoke` lists every file the installer writes, under
  `%LOCALAPPDATA%\Programs`, the Start menu and the Desktop, and every value
  it writes under the HKCU uninstall and `TaskBarIDs` keys. It fails if the
  uninstaller leaves any of them, so a file or value the installer gains
  later is covered without editing the check. The profile is still kept
  (desktop #339).
- Windows taskbar identity: the installer writes
  `HKCU\Software\Mozilla\Thunderbird\TaskBarIDs`, value
  `<install dir>\thunderbird` = `OceanMail.Desktop`, which Gecko reads as
  the window's AppUserModelID, and sets the same ID on the Start-menu and
  desktop shortcuts, so the running window should group with them (#126).
  The value is keyed by OceanMail's install path, so a stock Thunderbird
  keeps its own ID; uninstall removes only that value. CI checks the
  registry value, the shortcut property and, during the windowed launch,
  each visible window's own `System.AppUserModel.ID` (desktop #259): a
  window ID other than `OceanMail.Desktop` fails, and so does no window
  carrying `OceanMail.Desktop` (a process-level ID alone cannot be read
  from another process, so CI does not accept it). The `windows-smoke`
  notice lists each window's ID and relaunch icon. Not yet checked by eye:
  which icon the grouped taskbar button shows. `windows-smoke` saves a
  full-resolution crop of the taskbar, taken while OceanMail runs, as
  `oceanmail-taskbar.png` in the `screenshot-windows` artifact for that
  check (desktop #274).
- Linux window class: the launcher starts Thunderbird with
  `--name oceanmail-desktop --class OceanMail`, and
  `oceanmail-desktop.desktop` sets `StartupWMClass=OceanMail`, so docks and
  taskbars group the running window under OceanMail's entry and icon. CI
  checks it (desktop #291): during the windowed launch the `linux` job reads
  every top-level window's `WM_CLASS` with `xprop`, and fails if the
  installed `.desktop` file's `StartupWMClass` is not `OceanMail` or no
  window has that class. The notice lists each window's instance and class.
- Debian 13: the `debian-13` CI job runs `linux/ci-debian-smoke.sh` in a
  clean `debian:trixie` container on the tarball the `linux` job built. It
  installs and starts OceanMail as an ordinary user, headless and in a
  window, then uninstalls. A bare Debian 13 needs `libgtk-3-0t64`,
  `libasound2t64` and `libx11-xcb1`; Debian's desktop installs normally have
  them already. The screenshot is in the `screenshot-debian-13` artifact.
- Linux menu entry and software centres: `install.sh` puts
  `oceanmail-desktop.desktop` in `~/.local/share/applications` and the
  AppStream metadata `oceanmail-desktop.metainfo.xml` (component id
  `dev.oceanmail.desktop`, the macOS bundle identifier) in
  `~/.local/share/metainfo`; `uninstall.sh` removes both (desktop #304) and,
  like `install.sh`, refreshes the menu cache with `update-desktop-database`
  (desktop #325). The `linux` job lists every file and link `install.sh`
  writes under `~/.local` and fails if `uninstall.sh` leaves any of them,
  so a file `install.sh` gains later is covered without editing the check;
  the shared `mimeinfo.cache` must only stop naming OceanMail's entry. The
  `linux` job validates the installed files with `desktop-file-validate`
  and `appstreamcli validate --no-net`: errors fail, other messages go in
  a notice.
- Linux notifications (desktop #305, #320): Gecko sends them through
  libnotify over D-Bus, with no app icon and the hint
  `desktop-entry=oceanmail-desktop`, which comes from the launcher's
  `--name`. Gecko's own app name is its brand name, `Thunderbird`, from
  Mozilla's files. The `oceanmailNotifyAppName` Experiment
  (`extension/experiment/notify-app-name.js`) sets libnotify's app name in
  OceanMail's process to `OceanMail Desktop` through js-ctypes, so
  notifications shown after that carry it. It does so only once Gecko has
  initialised libnotify, at Thunderbird's first alert. Until then the
  background asks again every minute (#335). Desktops that look up the
  `desktop-entry` (GNOME, KDE) show OceanMail's name and icon from
  `oceanmail-desktop.desktop` either way.

  Known gap (#335): an alert shown before the name is set has app name and
  summary "Thunderbird". That includes Thunderbird's first alert, such as
  its own refused mail-server connection at launch. Recorded in run
  51205043917: the test alert carried `OceanMail Desktop`, and the earlier
  connection alert carried `Thunderbird`. It can't change yet without
  Mozilla's files, for these reasons:
  - **Setting the name earlier is ruled out.** Gecko asks the notification
    server for its capabilities only when Gecko itself initialises
    libnotify. If anything else calls `notify_init` first, Gecko treats the
    server as missing and falls back to Thunderbird's own alert window for
    every alert. We tried an AutoConfig file pair beside Mozilla's files
    that called `notify_init` while preferences load. In run
    51631370748, no alert reached the notification server at all,
    the launch-time one included. The #320 Experiment had the same
    `notify_init` branch, for the case where it ran before Thunderbird's
    first alert; it is gone.
  - **The summary is ruled out.** "Thunderbird" in the summary is the
    alert's own title, Thunderbird's brand name from Mozilla's files.
  - **Suppressing the launch-time connection alert is ruled out.** It
    reports a real failure (the Station's mail server is not reachable),
    so OceanMail keeps it. The `linux` job shows one alert on a private session bus
  with a stand-in notification server (`scripts/fake-notification-server.py`,
  `scripts/show-test-notification.mjs`, not shipped). The notice and
  `oceanmail-notify.jsonl` in the `screenshot-linux` artifact list every
  `Notify` call. A second notice gives the app name of each call, in order
  (#335). It's a record, not a check. The test script has two minutes; if
  it stalls, a third notice says whether Thunderbird was still running and
  whether it left a crash report.
- Linux dock and taskbar icon (desktop #307, owner decision Q64): the
  installed `oceanmail-desktop.desktop` has `Icon=oceanmail-desktop` and
  `StartupWMClass=OceanMail`, and `install.sh` puts the OceanMail icon
  under that name in `~/.local/share/icons/hicolor` (scalable SVG and each
  PNG size). Docks and taskbars that group the window by its class show
  that icon. The `linux` job checks that `Icon=` names it and that every
  installed size is byte-identical to the package's own icon; the window
  class check is above (#291).
- Linux window icon (accepted, desktop #299, owner decision Q64): window
  lists, Alt-Tab and title bars that use a window's own `_NET_WM_ICON` show
  Thunderbird's blue bird, not the OceanMail emblem. Gecko sets that icon
  from Mozilla's `chrome/icons/default/` files, which OceanMail does not
  edit (ADR-018). During the windowed launch the `linux` job saves the
  largest size of each viewable OceanMail window's icon as
  `oceanmail-window-icon-<id>.png` in the `screenshot-linux` artifact, and a
  notice lists the sizes (`packaging/linux/net-wm-icon.mjs`, not shipped). A
  window without the property is reported, not failed. Checked by eye in run
  50744302764: both windows carry one 256x256 Thunderbird icon.
- No System Integration ("Set as Default") dialog on Windows either
  (desktop #240): `windows-smoke` checks that the profile's `user.js` has
  `mail.winsearch.firstRunDone` and that the bundled `messenger.js` still
  keys the dialog on `SearchIntegration.firstRunDone`, and it notes whether
  the runner's Windows Search service is running. The CI screenshot at
  `2350c7b` shows the OceanMail window with no dialog.
- New profiles start with the OceanMail theme: the extension enables it
  once through `management.setEnabled` (Thunderbird installs a sideloaded
  theme disabled, and `extensions.activeThemeID` did not change that in
  CI). The user can change themes afterwards.

## Known gaps

- Gecko's crash-report and ping markers (`Crash Reports/`, `Pending Pings/`)
  go to OceanMail's own app-data folder, not stock Thunderbird's (#126): the
  launchers pass `-override oceanmail-app.ini`, whose `[App] Profile=` moves
  that folder to `~/.oceanmail-desktop` (Linux, with `MOZ_LEGACY_HOME=1`) or
  `%APPDATA%\OceanMail\Desktop` (Windows). `Name`, `Vendor`, `ID` and
  `Version` are unchanged and no Mozilla file is edited (ADR-018). CI fails if
  a stock Thunderbird folder appears (`~/.thunderbird`, `~/.cache/thunderbird`,
  `%APPDATA%\Thunderbird`, `%LOCALAPPDATA%\Thunderbird`) and lists the
  OceanMail ones. On Linux and Windows it also requires Gecko's `Crash Reports` and
  `Pending Pings` folders under `~/.oceanmail-desktop` or
  `%APPDATA%\OceanMail\Desktop`. The Glean database there is noted but not
  required, because the stop in CI can come before Glean writes it
  (desktop #252, #256). Gecko's local (cache) folder moves with it, to
  `~/.cache/oceanmail-desktop` or `%LOCALAPPDATA%\OceanMail\Desktop`. On
  Windows that folder is also the parent of the mail profile `Profile`; a
  Gecko `Profiles` folder beside it would hold no mail, but don't confuse the
  two when cleaning up. A restart keeps the override: Gecko puts `-override`
  back into the restart and updater command (`nsAppRunner.cpp`), read from the
  source, not yet run. Not proved: the Wayland app id from `RemotingName`.
  Windows uninstall leaves `%APPDATA%\OceanMail\Desktop` behind (Gecko's
  markers and profile bookkeeping, no mail; delete it by hand if wanted),
  like the profile it keeps; Linux
  `uninstall.sh --purge` removes `~/.oceanmail-desktop` and
  `~/.cache/oceanmail-desktop`.
- Window titles, About dialog and process name still say Thunderbird.
  Rebranding the binary is out of scope without a project decision.
- Unsigned: Windows SmartScreen warns on first run; no code-signing
  certificate exists.
- Redistribution, trademark and source-offer mechanics for public release
  are open (Decision 0005: "must be handled explicitly before public
  distribution"). These are preview artifacts for the project only.
- Still provisions the lab accounts (`ship@`/`bob@station.test` on
  127.0.0.1) until real account setup exists.

Theme and 256 px app icon: adapted from branch
`claude/desktop-theme-icon-for-installers` (another OceanMail thread).
