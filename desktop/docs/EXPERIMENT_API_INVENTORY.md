# Experiment API inventory and upstream API requests

Status: draft, 2026-12-07. Owner decision: shrink OceanMail's Experiment
surface toward zero by getting public MailExtension APIs upstream.

## Why this matters

The extension declares two Experiment APIs. Experiments run with full,
unrestricted access, use Thunderbird internals that can change in any
release, and Thunderbird is disabling Experiment add-ons on the monthly
Release channel (planned for 153, reportedly moved to summer 2027). ESR
keeps them. Until every Experiment below is gone, OceanMail Desktop is
ESR-only and every ESR move needs a live re-check of these internals.

## Inventory

| Experiment | What it does | Thunderbird internals used | Public API today | Replacement path |
|---|---|---|---|---|
| `oceanmailAccounts.ensureAccount` (`experiment/implementation.js`) | Creates the one OceanMail IMAP + SMTP account if missing | `accountcreation/AccountConfig.sys.mjs`, `CreateInBackend.sys.mjs`, `MailServices` | `accounts` is read-only (`get`, `getDefault`, `list`, `onCreated`); no create | **Local, no upstream needed:** define the account through `mail.account.*` / `mail.server.*` / `mail.identity.*` / `mail.smtpserver.*` prefs in the launcher's `user.js`, which the launcher already writes on every start. Upstream request A is still worth filing for the general case. |
| `oceanmailMailFolders.syncFolders` (`experiment/mail-folders.js`): Available row | Inserts an "Available" pseudo-row under each OceanMail account in the folder pane and swaps the 3-pane to an extension page when selected | `about:3pane` DOM (`#folderTree`, `selectedRow`), `about3Pane.css` grid, `folderPane` object | None: `mailTabs` / `folders` cannot add a non-folder row | Upstream request B |
| same: Saved row position | Moves the real Saved folder row directly after Available | `#folderTree` DOM | None: no folder ordering API | Upstream request B (ordering), or accept Thunderbird's native order |
| same: Local Folders hiding | Hides Local Folders while OceanMail is active | `folderPane.hideLocalFolders`, XULStore `folderPaneLocalFolders` | None | Upstream request C, or a `user.js` pref if one exists in the pinned build (check) |
| same: "OceanMail Status" Sent column | Adds a native message-list column with Station-derived evidence, only in OceanMail Sent folders | `ThreadPaneColumns.addCustomColumn`, `about3Pane.js` column-state restore | None stable. Upstream bug 1615801 (columns API) is open; Thunderbird added the internal column hook (bug 1817682) and lets add-ons use it through Experiments | Upstream request D: push bug 1615801 to land, with per-folder scoping |

## Upstream requests (for the owner to file on Bugzilla; Claude does not post outside the project)

A. **`accounts.create()` for IMAP/SMTP accounts**: create an account with
one identity and one SMTP server from a config object (same fields as the
Account Hub). Optional permission `accountsCreate`. Use case: provisioning a
managed account in a distribution build without Experiments.

B. **Extension-defined folder-pane entries**: let an extension add a
non-folder entry under an account (label, icon, position), and open an
extension page in the 3-pane content area when the entry is selected.
Also allow ordering of an account's real folders. Use case: a per-account
view backed by an external service (OceanMail "Available": mail announced
by a remote station, waiting for the user's approval to download).

C. **Folder-pane display options**: expose `hideLocalFolders` and the
folder-pane modes as a `folderPane` (or `mailTabs`) setting.

D. **Message-list custom columns (bug 1615801)**: finish the
`messageList` columns API with (1) scoping a column to chosen folders,
(2) a way for the extension to push a value change and refresh the row,
(3) default visibility per folder.

## Next steps

1. Move account provisioning to `user.js` prefs and delete
   `oceanmailAccounts` (no upstream dependency). Needs a live check on the
   pinned build.
2. Owner files A–D (or adds to existing bugs, D first).
3. Re-run this inventory on every ESR move.
