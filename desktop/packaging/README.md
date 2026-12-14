# OceanMail Desktop packages (development preview)

Builds installable OceanMail Desktop packages for Linux x86_64 and Windows
x64, following Decision 0005/0006: an OceanMail-controlled package carrying
its own pinned Thunderbird base plus the mandatory extension, with its own
launcher, profile, shortcuts and uninstall, side by side with any stock
Thunderbird.

| Platform | Output | Install |
|---|---|---|
| Linux | `oceanmail-desktop-<v>-linux-x86_64.tar.gz` | unpack, `./install.sh` (per user, `~/.local`); `uninstall.sh [--purge]` |
| Windows | `OceanMail-Desktop-<v>-windows-x64-setup.exe` | per user, no admin; `%LOCALAPPDATA%\Programs\OceanMail Desktop` |
| Windows | `OceanMail-Desktop-<v>-windows-x64.zip` | portable folder; run `OceanMail.exe` |

CI (`.github/workflows/desktop-packages.yml`) builds all three, installs each
one, launches it headless, checks `extensions.json` (extension and theme
active), takes a screenshot of a real window, uninstalls, and uploads the
packages and screenshots as workflow artifacts. Nothing is published.

Local builds: `packaging/build-linux.sh` and `packaging/build-windows.sh`
(both run on Linux; see each script's header for the tools they need).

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
  the bundled Thunderbird with `-no-remote -profile <OceanMail profile>`.

Profiles: Linux `~/.local/share/oceanmail-desktop/profile`, Windows
`%LOCALAPPDATA%\OceanMail\Desktop\Profile`. Uninstall keeps the profile
(it holds mail) unless the user removes it.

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
It does not build the `.xpi`, upload anything or touch the update server.
Tests: `packaging/make-extension-updates.test.js`, with the hash checked
against `packaging/fixtures/fixture.xpi`.

## Choices made here (minor, reversible)

- Profile-scoped `user.js` + proxy files, the mechanism already proven by
  `dev-launch.sh`, rather than `distribution/extensions` or
  `defaults/pref` in the app directory.
- `policies.json` only inside OceanMail's own Thunderbird copy (never
  machine-wide or in the registry). `THUNDERBIRD_BASELINE.md` avoided
  `policies.json` for account setup in development because the dev setup
  shares no app directory; in a package the copy is OceanMail's alone.
- Per-user Windows install (no admin rights), HKCU uninstall entry only.
- New profiles start with the OceanMail theme: the extension enables it
  once through `management.setEnabled` (Thunderbird installs a sideloaded
  theme disabled, and `extensions.activeThemeID` did not change that in
  CI). The user can change themes afterwards.

## Known gaps

- Gecko still writes crash-report and ping markers (`Crash Reports/`,
  `Pending Pings/`) under `~/.thunderbird` (Windows: `%APPDATA%\Thunderbird`)
  regardless of `-profile`; CI prints them as a warning. No profile, mail or
  settings are touched. This is the known isolation gap in
  `docs/THUNDERBIRD_BASELINE.md`. A possible fix is giving OceanMail's copy
  its own application name in `application.ini`; that changes the app's
  identity and needs a decision.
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
