# macOS: OceanMail's icon and name in the Dock (desktop #292)

## The gap

On macOS the running process is Mozilla's nested
`OceanMail Desktop.app/Contents/Resources/Thunderbird.app`. The Dock, the
menu bar, Cmd-Tab and notifications take their icon and name from that
bundle, so they show Thunderbird's blue bird and "Thunderbird" while
OceanMail runs. The launcher bundle's `oceanmail.icns` shows only in Finder
and Launchpad. Evidence: the Dock crop in the `screenshot-macos` artifact
(desktop #286, #125), for example main a4411f4, run 50632671410.

ADR-018 rules out editing Mozilla's files, and any change inside the nested
bundle also breaks its signature (#227).

## Options

| Option | Dock icon | Menu bar name, Cmd-Tab, notifications | Works on 153 ESR? | Cost |
| --- | --- | --- | --- | --- |
| A. Set the app icon at run time from the extension's experiment (js-ctypes, `[NSApp setApplicationIconImage:]`) | OceanMail's, from a second or so after start; Thunderbird's before that | Cmd-Tab should follow the Dock icon (not checked). Menu bar name stays "Thunderbird". Notifications keep Thunderbird's icon (they read the bundle) | Yes: the `macos` CI trial on 153.9.0esr shows OceanMail's icon in the Dock, see below | A few dozen lines in the experiment, macOS only; js-ctypes and the Objective-C runtime are a native call path that must be kept working on each ESR |
| B. `nsIMacDockSupport` | Badge only | Unchanged | Yes, but no fit | `setBadgeImage` draws a 12x12 badge in the tile's corner (`nsMacDockSupport.mm`, `BuildDockTile`); the interface has no call to replace the icon |
| C. A launcher that stays the foreground app | Two Dock icons: the launcher's and Thunderbird's | Unchanged for the window that matters | Not tried | Needs a native launcher that owns a Dock tile while Thunderbird runs; the mail windows still belong to Thunderbird's tile |
| D. A profile pref | n/a | n/a | No | There is no pref for the app icon or name |
| E. A custom Finder icon on the nested bundle (`NSWorkspace setIcon:forFile:`) | Possibly | Unchanged | Not tried | Writes `Icon\r` and an extended attribute into Mozilla's bundle: edits Mozilla's files and breaks the signature, so ruled out |
| F. Own `Info.plist` and icon in a re-signed copy of Thunderbird.app | OceanMail's from launch | All OceanMail's | n/a | Edits Mozilla's files, which ADR-018 rules out; it would also need OceanMail's own signing and notarization (#227) |

## Trial of option A

`desktop/scripts/macos-dock-icon-trial.mjs` (removed again with #303) ran in the `macos` job after the
smoke launches. It starts OceanMail Desktop with `-marionette
-remote-allow-system-access`, and in the
chrome context calls, through js-ctypes and the Objective-C runtime:

```
[[NSApplication sharedApplication] setApplicationIconImage:
    [[NSImage alloc] initWithContentsOfFile:<launcher>/Contents/Resources/oceanmail.icns]]
```

That is the call a privileged experiment in the extension would make; only
the way in (Marionette) is test-only. The job saves Dock crops before and
after the call as `oceanmail-dock-trial-before.png` and
`oceanmail-dock-trial-after.png` in the `screenshot-macos` artifact, and its
notice says whether the image loaded and the call ran. Nothing in the trial
fails the job.

Result (PR #298, commit c0d5731, run 50732849610): the call returned
`icon-set`, and the running app's Dock tile changed from Thunderbird's blue
bird (`oceanmail-dock-trial-before.png`) to OceanMail's emblem
(`oceanmail-dock-trial-after.png`). The first attempt needed
`-remote-allow-system-access`, which Gecko 153 requires for Marionette's
chrome context; the product would not use Marionette at all, only the
experiment's own privileged code.

## Recommendation

Option A. Set the Dock icon from the extension's experiment at startup on
macOS, with the launcher bundle's `oceanmail.icns`. The Dock (and, it should
follow, Cmd-Tab) then shows OceanMail's icon a moment after start. What
stays Thunderbird's is recorded in the README: the icon for the first moment
after start, the menu bar name and notifications. Only F gets the menu bar
name right, and F needs the owner to revisit ADR-018 together with signing
(#227).

Implemented in #303: the extension's `oceanmailDockIcon` Experiment
(`experiment/dock-icon.js`) makes the call at startup, and the trial step is
gone. The `macos` job's normal `oceanmail-dock.png` is the evidence. Until
Desktop 0.9 (#330) that job runs only when "Desktop packages" is started by
hand ("Run workflow"), not on pull requests or pushes (#341), so the crop
comes from a run started by hand. The last main run that produced it is run
51257974473 (main ee7dae9, 2026-12-23), before that change.
