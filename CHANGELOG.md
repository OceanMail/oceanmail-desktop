# Changelog — OceanMail Desktop

All notable changes to this repository. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer 2.0.0](https://semver.org/) per [OceanMail ADR-021](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-021-versioning-and-compatibility.md) (`MAJOR.MINOR.PATCH+BUILD`; 0.x = prototype).

Rules: every PR that changes behaviour adds a line under **Unreleased** (Added / Changed / Fixed / Removed / Security). A release moves those lines under a new version heading, tags `vX.Y.Z`, publishes a GitHub Release with that section, and updates the compatibility table in `oceanmail-project` `docs/compatibility/COMPATIBILITY.md`.

## [Unreleased]

### Added

- Only Emergency interrupts (DT-14). OceanMail notices go through one notifier: a notice the Station reports as Emergency raises a system notification (new `notifications` permission); every other notice (mail arrival, Grid status, anything unrecognised) is kept quietly for a view and raises no alert. An Emergency that cannot raise a system notification (no notifications API, or the notification fails) is kept with the quiet notices, never dropped. Important never changes this. Emergency weather notices stay quiet until owner question Q21 is answered. The OceanMail profile turns off Thunderbird's new-mail alert pop-up and sound (`mail.biff.show_alert`, `mail.biff.play_sound`), so an ordinary arrival shows only as the unread count, badge and tray icon. The Station serves no notice feed yet, so nothing raises a notice today.
- Compose shows a live encoded-size estimate for OceanMail accounts: a "≈1.2K" badge on the compose toolbar button and, in its tooltip, the UTF-8 encoded byte count before compression and an approximate time at a nominal rate, labelled "estimate". Bytes are counted encoded, not as characters. Grid cost and send budget are not shown yet.
- Link status bar (DT-01): Internet, Radio, Grid and queued count, each stated in words with a matching dot, as one control that opens Station. Radio comes from the paired device client's `/api/v1/link` read. Grid and Queued read "not reported": the Station serves no Grid freshness field, and the outbound queue needs a credential, so the bar no longer makes the unauthenticated `/api/v1/queues/outbound` read.
- Desktop preview shell (`?page=preview`): one page-local list of links reaching every preview screen (Welcome, Dashboard, Available and Sent status for a sample account, Emergency draft, and the Station preview screens when the build includes them, through a guarded import). Each screen states its data source; keyboard and screen-reader navigation (labelled nav landmark, `aria-current`, skip link, focus moves to the screen heading). Reached from a link on the Station page, not from the native Spaces toolbar. `npm run preview` serves the extension on 127.0.0.1 for viewing in an ordinary browser.
- Station preview answers the operator's questions first (DT-18): an "At a glance" block above the tabs (and at the top of the Link and radio screen in the preview shell) says whether mail is moving (time of the newest OCP custody record, outgoing and incoming, with stored counts, and the last hand-off to the Station's mail server, which is local and not counted as a link record; never "yes", never "stored" for a record that may be a refusal; a stored copy at the next hop is not delivery), Grid ("Not reported": the Station serves no Grid field) and what's waiting (approvals to make, approved mail not yet over the link; outgoing queue not reported). Radio and OCP detail follow. Sample data only.
- Desktop preview: Station screens for link/radio status, the per-message evidence trail and mail waiting for approval before transit, on clearly marked sample data only (`?page=station-preview`, `#link`, `#evidence`, `#approvals`). Nothing is read from or sent to a Station; approve, decline and rule controls are disabled. The evidence screen reads trails in the shape Desktop's validator returns (no sender or recipients; spool-only trails show the queue state as not recorded) and uses the same step labels as the text renderer.
- Emergency disclaimer on every Emergency surface (DT-21): the Emergency view's safety banner opens with "OceanMail is not a replacement for official distress systems.", and the same sentence is in every local Emergency draft and in the body of the ordinary-email fallback compose window. One shared string, with tests on each surface.

### Changed

- Background work never steals focus (DT-13). The status bar refresh, the Mail folder sync and the compose estimate refresh make no focus() call, raise no window and switch no tab or Space; the status bar is rewritten in place, so keyboard focus on it survives a refresh. The status bar refresh moved from `space.js` to `space/lib/status-bar-refresh.js` so tests can drive it, and a source check covers the privileged folder-sync script that Node cannot run.
- Link status bar opens the Dashboard (DT-02), not just the Station space. On the Station page, Enter or a click moves focus to the Dashboard heading. On other OceanMail pages it opens the Station space and asks it to show the Dashboard. The accessible name now ends "Open Dashboard". Watch mode is left as the operator set it.

### Fixed

- Sent status: a message the Station has accepted reads "Queued at Station" (was "Waiting"); no state reads "Sent", and only delivery evidence reads "Delivered". Compose button wording is unchanged.

- Station evidence trail: the parser follows the Station's current nine-step trail (OCP custody and hand-off steps; `uucp_job_created` and `queued_at_transport_attempt_start` removed; remote mailbox receipt and returned receipt now have no recorder) and accepts the vessel-wide `ocp-spool-only` trail, instead of rejecting every current Station response. OCP records are checked: only a stored, non-conflicting record fills a step (#130).

- Watch view reads the Station only through the paired device client: link state and recent link attempts from `/api/v1/link` and `/api/v1/link/attempts`; "Not paired" with no Station reads when unpaired; 401 (re-pair) and 403 (missing permission) shown as authorization problems, distinct from unreachable, a Station error or a local error; outbound queue shown as "not reported" (no unauthenticated loopback reads) (#81).

- Station link status: the link parser reads and validates the Station's `ocp_spool` counts (custody given, handed to Postfix, custody received; stored, unreadable lines, read-cap truncation) and `warnings`, and the link status view shows both. A Station that sends neither shows them as not reported, never as zero or "no warnings". The UUCP caller wording is gone (#132).

## [0.3.6] — baseline, 2026-12-07 (not tagged)

Version history starts here. Earlier changes are recorded in the git log and merged pull requests.
