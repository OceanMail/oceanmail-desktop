# Coexistence, cleanup, accessibility and render-race acceptance (#14)

Status: **current**, evidence at main `7fede59` (2026-12-14). This note records
what is proved and what is still open for the four acceptance areas in Desktop
#14 (reconciliation reference M-12 / DT-04). It is an evidence record, not a
completion claim, and it authorizes nothing (no deployment, settings change,
archive deletion or radio work).

Evidence is split as `AGENTS.md` requires:

- **STATIC / UNIT**: Node tests, source reads and DOM doubles. They prove the
  code's logic, not how the native application behaves.
- **INTEGRATION**: CI package jobs that install and launch a real build.
- **LIVE / PRODUCT**: a person or a session driving the pinned Thunderbird by
  hand. Only this closes a #14 box.

Pinned build: Thunderbird `153.9.0esr` (see
[`THUNDERBIRD_BASELINE.md`](THUNDERBIRD_BASELINE.md)). Earlier live passes ran
on `140.14.0esr`. They are kept below as recorded passes and are not
reclassified as never tested, but they do not count as passes on 153.

Checks at `7fede59`: `npm test` 769/769, `npm run lint` 0 untolerated errors
(2 tolerated, 37 warnings, the main baseline).

## Summary

| #14 box | STATIC / UNIT | INTEGRATION | LIVE / PRODUCT |
|---|---|---|---|
| 1. Unrelated-account coexistence, disable/reload/uninstall cleanup | Covered (#109, #11, #97) | Package install, launch and uninstall in CI (#126); the mail pane with an unrelated account, and disable/enable, in the pinned build (#365) | Recorded on 140 for restart only. Open on 153 |
| 2. Icons, keyboard, screen reader | Partial: attributes and two keyboard paths | None | Never recorded. Open |
| 3. Repeated Dashboard/Watch toggles against the race fix | Covered (#104) | None | Never recorded. Open |
| 4. Sanitized record, coordination with #9 | This note | | Waits on boxes 1 to 3 |

## 1. Coexistence and cleanup

### What is checked in CI (INTEGRATION)

`scripts/mail-pane-live.mjs` (#365, workflow `desktop-mail-pane.yml`) runs the
extension in the pinned Thunderbird, headless, with two OceanMail accounts and
one unrelated IMAP account. It covers the folder rows and their order,
Available for each account, `accountLogin` in the Sent details address, the
columns in Table view, Local Folders, and what is left after disable and after
enable. It works the page from inside Thunderbird; it is not a person at a
desktop, so it does not close a #14 box.

`scripts/station-pairing-live.mjs` pairs on the extension's Station page in
the pinned Thunderbird, workflow `desktop-station-pairing.yml`. On Linux it
runs against a real Station built from oceanmail-station main. On Windows
(#367, job `pairing-windows`) it runs in the installed package: the
`windows-2025` runner installs the setup program, starts that package's
Thunderbird with a fresh profile, and installs the extension from the
install folder. Thunderbird, the packaged extension, the CA-trust
Experiment, Thunderbird's permission prompt and the Windows paths are real
there. The Station is not: it does not build on Windows, because its Postfix
policy socket is a Unix socket. Its side is `scripts/lab-station.mjs`, a Node
stand-in with its own CA. The Linux job runs the same integration checks
(`station-pairing-integration.mjs`) against the real Station and the
stand-in, and pairs in Thunderbird against both, so the stand-in is held to
the Station's answers. The Windows job is informational, not a required
check. The mail pane check does not run on Windows, because Dovecot has no
Windows build.

### What is proved (STATIC / UNIT)

- **Unrelated accounts are left alone.** `background.test.js` starts the
  extension with an unrelated Gmail account and Local Folders in the profile:
  only the OceanMail accounts are provisioned, Saved is queried and created
  only under them, and every folder sync gets only their ids (#109, `1548c1a`).
  The Experiment folder sync adds no row, column state or Sent change under
  an unrelated account.
- **Saved is never taken from the user.** OceanMail adopts only a Saved folder
  carrying its own marker (account id plus path). An unmarked folder named
  Saved, or a nested one, is not adopted (#97, `0727278`).
- **Local Folders is hidden only in a profile with OceanMail accounts** (#11,
  `d342b26`), and its prior visibility is recorded so cleanup can give it
  back.
- **Disable, reload and uninstall** (`onShutdown(false)` in
  `experiment/mail-folders.js`): the test runs the real Experiment in
  `node:vm` against a fake `about:3pane` and checks that it removes every
  listener it added, the Available rows, the overlay, the Sent banner, the
  style element, the body class, the Status column and each OceanMail
  account's Sent column entry, and restores Local Folders visibility. A
  reload wires exactly one listener again. On application quit
  (`onShutdown(true)`) the UI is left alone. Mutation check: dropping the
  folder-tree `removeEventListener` fails the test.
- **Background listeners** are all on the extension's own `browser.*` events,
  one per event and none on a global target, so Thunderbird unregisters them
  when the background unloads.
- **Station trust** changes stay in the OceanMail profile's own `cert9.db`
  and are journaled, so an interrupted pairing is undone at the next start
  (`experiment/station-trust.js`).

### What is proved (INTEGRATION)

- The package jobs in `desktop-packages.yml` install each package, launch it
  headless, check `extensions.json`, take a screenshot and uninstall. The
  Windows job checks that the uninstaller removes `oceanmail-app.ini` (#126
  part 1, `7fede59`). These show the package's own files go, not the
  extension's UI cleanup inside a running Thunderbird.

### By design, not residue

- Uninstall keeps the mail profile and the account's real Saved IMAP folder,
  because they hold mail (`packaging/README.md`).
- Windows uninstall leaves `%APPDATA%\OceanMail\Desktop` (Gecko markers, no
  mail). Linux `uninstall.sh --purge` removes `~/.oceanmail-desktop` and
  `~/.cache/oceanmail-desktop`.

### Recorded live pass (historical)

- 2026-09-10, Thunderbird `140.14.0esr`, HEAD `0812a99`
  ([`ui-review/README.md`](ui-review/README.md)): cold launch and restart
  with no duplicate Spaces, Available rows or Status column, and Local Folders
  hidden. It did not cover an unrelated account, disable, reload or
  uninstall.

### Still open (LIVE / PRODUCT, lab items)

On the pinned 153 build and a current commit:

1. A profile with OceanMail accounts plus an unrelated IMAP account: the
   unrelated account shows no Available row, no Saved, no Status column and
   no Sent banner.
2. A stock Thunderbird profile beside the OceanMail package, run at the same
   time: separate windows and taskbar entries, and no change to the stock
   profile (this also covers the #126 window-grouping check).
3. Disable OceanMail in Add-ons Manager: the Available rows, overlay, Sent
   banner and Status column go at once, Local Folders comes back if it was
   visible before, and the Station and Emergency Spaces go. No test covers
   the Spaces: the extension has no Space cleanup of its own and relies on
   Thunderbird removing an extension's Spaces, which nobody has checked.
4. Enable it again, and reload it from `about:debugging`: one Available row
   per account and one select listener (no double page loads).
5. Remove the extension, restart, and check the Sent folder's saved column
   layout has no OceanMail entry.

## 2. Icons, keyboard and screen reader

### What is proved (STATIC / UNIT)

- **Names and states.** The Space views set `aria-label`, `aria-pressed`,
  `aria-live`, `aria-describedby` and roles on the controls they build
  (Watch/Dashboard toggle, Dashboard meters with `aria-valuenow`/`min`/`max`,
  Available rows and pickers, notification settings). Several view tests read
  these attributes.
- **Keyboard paths with tests.** The status bar moves focus to the Dashboard
  heading without changing tab order (`status-bar-nav.test.js`). The Station
  preview switches screens with the arrow keys
  (`station-preview-view.test.js`). Background refresh never takes focus or
  raises a window (`background-focus.test.js`). The Available and
  Sent-details overlay (#16, `mail-folders-overlay-keyboard.test.js`): Sent
  details moves focus to the overlay's Close button. Escape inside the overlay
  closes it like Close does, and either one gives focus back to the control
  that opened it, or to the folder tree if that control is gone. Selecting the
  Available row leaves focus in the folder tree, as a native folder does.
- **Native rows.** The Available row is a native `folder-tree-row`, so it
  should get the folder tree's own keyboard and accessibility handling. Its
  icon has an empty `alt` because the row label names it.

### Not covered by any test

- Icons: the Space icons have light and dark variants with fixed fills, and
  the compose Important icon has fixed fills. Nobody has checked them in
  high-contrast mode, on a dark theme with the folder icon, or at 200%
  scaling.
- The overlay's Escape key is tested on a DOM model only. Whether Thunderbird
  passes Escape pressed inside the overlay's content browser up to the overlay
  still needs a check on the pinned build (lab item 1 below).
- No screen reader (Orca on Linux, NVDA on Windows) has been used on any
  OceanMail surface.

### Still open (LIVE / PRODUCT, lab items)

On the pinned 153 build:

1. Reach and use by keyboard only: the Station and Emergency Spaces, the
   Watch/Dashboard toggle, the Available row and page (select, order, Hold,
   Resume), the overlay Close button, the Sent-details path and the compose
   Important toggle.
   The status bar from another page with the Station tab closed: Station
   opens at the Dashboard heading, not the top (#29, unit-tested only).
   The overlay's Escape key with focus inside the loaded Available or Sent
   page: that page is a remote content browser, so this is a remote key
   event, which the unit tests only model (#16).
2. With Orca (Linux) or NVDA (Windows): each of those controls has a name and
   state; the Available row is read as a folder; the Watch and Dashboard
   loading, answer and refusal states are announced.
3. Icons in light, dark and high-contrast themes and at 200% scaling.

## 3. Dashboard/Watch render race

### What is proved (STATIC / UNIT)

- **The fix** (`5d4df67`, 2026-09-26; extended to the Station page in
  `d2fd6bc`): `renderStationDashboardSection()` in `space/space.js` keeps a
  generation counter and passes `isCurrent()` to `mountWatchView()` and
  `mountDashboardView()`. Each view checks it after its Station read resolves
  and drops a superseded render.
- **Regression tests** (#104, `6d46da4`): two overlapping reads resolved out
  of order and in order (answer and refusal both ways round) render only the
  newer one; a late Watch read never replaces the Dashboard after a toggle; a
  late read through a previous pairing never replaces the new pairing; a
  superseded sample-preview re-render stays out. Dropping the post-read
  `isCurrent` check fails every new test of that view (9 of 9).

### Still open (LIVE / PRODUCT, lab item)

The tests drive each view with the same generation check, but not the real
click handler in a running Space. On the pinned 153 build, against the mail
lab Station with a slow read (for example a delayed status response):

1. Click Watch and Dashboard back and forth quickly, ten times or more. The
   page ends on the last choice, with no flash of the other view and no
   doubled content.
2. Leave the Station Space and come back during a read, and open the
   Dashboard from the status bar during a read. The same holds.
3. Re-pair during a read. Nothing from the old pairing appears.

## 4. Record and coordination with #9

- **Planner pass.** A live Available planner pass is recorded for 2026-09-21
  on `140.14.0esr` at `486f06a` (Hold/Resume, attachment-only ordering,
  partial removal, the disabled picker while held). That record, and the #9
  two-account and remount items, belong in
  [`AVAILABLE_PLANNER_HARDENING.md`](AVAILABLE_PLANNER_HARDENING.md) through
  #9. This note does not repeat or reclassify them. The two-account Available
  check in #9 and box 1 item 1 above can run in the same lab session.
- **Dependencies.** #11 still needs its live-profile evidence for the Local
  Folders change. #13 regression coverage merged (#198, `5b4a499`).
- **What a lab run should keep.** For each item: the Desktop commit, the
  Thunderbird version and platform, the steps, pass or fail, and any defect
  filed. Keep it as text here, or screenshots tied to a named commit
  ([`ui-review/README.md`](ui-review/README.md) policy). Leave out
  workstation names, home paths, account passwords and real addresses.

When a lab run closes an item, add a dated entry under that section and tick
the #14 box. Keep the open items above until then.
