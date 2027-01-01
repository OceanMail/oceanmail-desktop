# Experiment API inventory

Status: 2026-12-07. Owner decision (2026-12-07): OceanMail makes no
upstream API requests to Thunderbird. While Desktop stays on Thunderbird,
it uses what Thunderbird ships and adjusts on each ESR move. This file is
the checklist for that adjustment.

## Why this matters

The extension declares five Experiment APIs. Experiments run with full,
unrestricted access, use Thunderbird internals that can change in any
release, and Thunderbird is disabling Experiment add-ons on the monthly
Release channel (planned for 153, reportedly moved to summer 2027). ESR
keeps them. Until every Experiment below is gone, OceanMail Desktop is
ESR-only and every ESR move needs a live re-check of these internals.

## Inventory

| Experiment | What it does | Thunderbird internals used | Public API today | Plan |
|---|---|---|---|---|
| `oceanmailAccounts.ensureAccount` (`experiment/implementation.js`) | Creates the one OceanMail IMAP + SMTP account if missing | `accountcreation/AccountConfig.sys.mjs`, `CreateInBackend.sys.mjs`, `MailServices` | `accounts` is read-only (`get`, `getDefault`, `list`, `onCreated`); no create | **Local, no upstream needed:** define the account through `mail.account.*` / `mail.server.*` / `mail.identity.*` / `mail.smtpserver.*` prefs in the launcher's `user.js`, which the launcher already writes on every start. |
| `oceanmailMailFolders.syncFolders` (`experiment/mail-folders.js`): Available row | Inserts an "Available" pseudo-row under each OceanMail account in the folder pane and swaps the 3-pane to an extension page when selected | `about:3pane` DOM (`#folderTree`, `selectedRow`), `about3Pane.css` grid, `folderPane` object | None: `mailTabs` / `folders` cannot add a non-folder row | Keep; re-check on each ESR move |
| same: Saved row position | Moves the real Saved folder row directly after Available | `#folderTree` DOM | None: no folder ordering API | Keep, or accept Thunderbird's native order if it breaks |
| same: Local Folders hiding | Hides Local Folders while OceanMail is active | `folderPane.hideLocalFolders`, XULStore `folderPaneLocalFolders` | None | Use a `user.js` pref if the pinned build has one (check); otherwise keep |
| same: "OceanMail Status" Sent column | Adds a native message-list column with Station-derived evidence, only in OceanMail Sent folders | `ThreadPaneColumns.addCustomColumn`, `about3Pane.js` column-state restore | None stable. Upstream bug 1615801 (columns API) is open; Thunderbird added the internal column hook (bug 1817682) and lets add-ons use it through Experiments | Keep; switch to Thunderbird's public columns API if one ships (bug 1615801) |
| `oceanmailStationTrust` (`experiment/station-trust.js`) | Trusts or restores the pinned Station CA during pairing. Checks the profile trust store and journals pending trust changes until released or rolled back. | `nsIX509CertDB`, `nsIX509Cert`, TLS certificate chains and `NetUtil` channels, profile preferences | No MailExtension API for managing the profile certificate database | Keep. Run `scripts/station-pairing-integration.mjs` on the new ESR and verify fingerprint and hostname rejection, successful pairing, and trust restoration or removal. |
| `oceanmailDockIcon.applyDockIcon` (`experiment/dock-icon.js`) | macOS only: sets the running app's Dock icon to the launcher bundle's `oceanmail.icns` at startup (desktop #303) | js-ctypes (`resource://gre/modules/ctypes.sys.mjs`) calling the Objective-C runtime (`libobjc`: `NSApplication setApplicationIconImage:`), `XREExeF` from the directory service | None: no MailExtension API sets the app icon | Keep. On each ESR move check that `ctypes.sys.mjs` still exists and that the `macos` CI job's `oceanmail-dock.png` shows OceanMail's icon. Until #330 that job runs only when "Desktop packages" is started by hand ("Run workflow"), so start one for the check (#341). |
| `oceanmailNotifyAppName.applyNotificationAppName` (`experiment/notify-app-name.js`) | Linux only: sets libnotify's app name in OceanMail's process to `OceanMail Desktop` at startup, so desktop notifications stop carrying `Thunderbird` (desktop #320) | js-ctypes calling `libnotify.so.4` (`notify_is_initted`, `notify_init`, `notify_set_app_name`, `notify_get_app_name`), and Gecko's use of libnotify for alerts | None: no MailExtension API sets the notification app name | Keep. On each ESR move check that Gecko still sends Linux alerts through libnotify and that the `linux` CI job's notification record (desktop #305) shows `app_name` `OceanMail Desktop`. |
| Theme stylesheet (`packaging/theme/light-surfaces.css`, `theme_experiment`) | Light theme only: keeps everything inside the navy frame light, and gives the message header, quick filter and compose header the toolbar's text colour | `LightweightThemeConsumer.sys.mjs` (`lwt-toolbar`, `--toolbar-text-color`, `--lwt-text-color`), the ids it names in `messenger.xhtml`, `about:3pane`, `about:message` and the compose window | None: `theme.colors` has one text colour, `tab_background_text`, for the frame and for these surfaces | Keep while the frame is navy. Run `scripts/theme-live.mjs` on each ESR move, and look at the compose window. If Thunderbird refuses theme experiments, the theme does not load at all. |

## Next steps

1. Move account provisioning to `user.js` prefs and delete
   `oceanmailAccounts` (no upstream dependency). Needs a live check on the
   pinned build.
2. On every ESR move, re-check each internal listed above (omni.ja grep
   plus a live run) and update this table.
3. Check each new ESR's MailExtension API list for anything that replaces
   an Experiment, and switch when it does.
