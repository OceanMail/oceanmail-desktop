# OceanMail Desktop — Bootstrap Spike

Implementation of Decision 0005 (`docs/decisions/0005-thunderbird-client-foundation.md`):
OceanMail Desktop as a mandatory Thunderbird MailExtension providing an
OceanMail-owned Space, isolated from any other Thunderbird installation on
the machine.

This is a bootstrap/spike, not a packaged product. See
`docs/STATION_API_CONTRACT_GAPS.md` and the Phase 4 desktop handoff for what
is real versus placeholder.

## What the extension does

The manifest `description` is capped at AMO's 250-character limit, so the
full feature overview lives here instead:

OceanMail Desktop alpha transforms Thunderbird's native shell into OceanMail —
reliable cold-start initialization (Station, Emergency, Available, and Sent
integration are present before any user interaction), native Mail with an
account-scoped Available pseudo-folder (explicit accessible reorder controls),
a real per-account Saved folder positioned after Available, native Sent
augmented with a native OceanMail Status delivery column (truthful for real
messages, hidden outside OceanMail accounts) and a view-mode-aware
Sent-details banner, a compose-time Important toggle backed by native
message-priority metadata, native Local Folders hidden from the folder pane,
plus native Spaces-toolbar destinations for Station and Emergency — scoped
only to explicitly provisioned OceanMail accounts, with the Station API
integration boundary.

## Layout

```text
desktop/
  extension/            mandatory OceanMail MailExtension (manifest_version 3)
    background.js        creates the OceanMail Space, provisions the OceanMail account
    experiment/            oceanmailAccounts Experiment API (native account provisioning)
    space/                OceanMail Space UI (Inbox/Available/Outbox/Sent/Compose/Manifest/Station/Emergency)
    station/               Station API client boundary (station-client.js + station-client.test.js)
  lab/
    mail-lab/Dockerfile   self-contained stock Postfix+Dovecot lab, independent of oceanmail-station
  scripts/
    fetch-thunderbird.sh  downloads + checksum-verifies the pinned Thunderbird build
    dev-launch.sh          launches an isolated OceanMail dev profile against the vendored build
    start-mail-lab.sh      builds/starts the self-contained mail lab container
    stop-mail-lab.sh       stops/removes it
    lint.mjs               web-ext lint wrapper (see "Test / lint" below)
    lint-baseline.json     accepted lint warning counts (ratchet)
  docs/
    THUNDERBIRD_BASELINE.md      pinned version, isolation notes, Experiment API findings
    STATION_API_CONTRACT_GAPS.md  Station endpoints this client needs but the Station doesn't expose yet
    TRANCHE2_PROGRESS.md          working save-state log for the account-bootstrap tranche
```

## Setup

```bash
cd desktop
npm ci
./scripts/fetch-thunderbird.sh
```

`npm ci` installs the pinned, exact-versioned `web-ext` from the committed
`package-lock.json` — reproducible, not "whatever npx happens to resolve."

`fetch-thunderbird.sh` downloads `153.9.0esr` into `desktop/.vendor/`
(gitignored), verified against Mozilla's published SHA256 checksum. It needs
network access once; re-running is a no-op if already fetched. It never uses
any system-installed Thunderbird.

## Run

```bash
cd desktop
./scripts/start-mail-lab.sh   # self-contained Postfix+Dovecot lab (127.0.0.1:2525/2143)
./scripts/dev-launch.sh
```

`dev-launch.sh` creates (or reuses) an isolated profile at
`desktop/.dev-profile` (gitignored), loads the OceanMail extension from
`extension/` via a profile-scoped extension-proxy file, and launches the
vendored Thunderbird with `-no-remote -profile desktop/.dev-profile`. This
never touches `~/.thunderbird` or any other profile, and can run at the
same time as a separately installed Thunderbird — both were verified
during this bootstrap (see the handoff).

On every startup the extension provisions a native OceanMail IMAP/SMTP
account (`bob@station.test`, pointed at the mail lab above) via
`extension/experiment/` — no account wizard is shown, and restarting
without wiping the profile does not create a duplicate account. Click the
OceanMail icon in the spaces toolbar (left edge) to open the OceanMail
Space; its Inbox panel has buttons that open Thunderbird's own native mail
tab and compose window against that account. Use
`OCEANMAIL_DEV_PROFILE=/some/other/dir ./scripts/dev-launch.sh` to run a
second, independent instance concurrently. Stop the lab with
`./scripts/stop-mail-lab.sh` when done.

To point the Station panel at a running `oceanmail-station` instance, start
one from the `oceanmail-station` repo (see its `scripts/phase4a-station-service.sh`
or run the daemon directly) and use the "Check Station connection" button —
it calls the real `/api/v1/health` endpoint, the only one a Station answers
without a credential (Station #116). For the Station's identity and status,
pair this computer with the Station instead.

## Desktop preview

The Desktop preview is one page, `space/index.html?page=preview`, that
reaches every preview screen from a single list of links. It lets a
reviewer walk the Desktop screens without a Station or a configured
account. It is a page-local table of contents, not a second application
shell: Thunderbird's native Spaces toolbar stays the only primary
navigation (Decision 0007), and the real destinations still open from it.

### Real versus placeholder

| Screen | Status | Where the data comes from |
| --- | --- | --- |
| Welcome | Real | Static first-run text; no data. |
| Dashboard | Real, with gaps | Reads the Station only through this computer's pairing (`/api/v1/link`, for the Station tile); not paired, it reads nothing. No unauthenticated loopback reads (DT-25). Anything the Station does not report says so. Its "Show sample preview" switch fills the rest with marked demo values. |
| Station: link and radio | Placeholder (sample data) | Invented values shaped like the Station link status API. Shown only when the build includes `views/station-preview-view.js`. |
| Station: evidence trail | Placeholder (sample data) | Invented nine-step trails. Same condition. |
| Station: waiting for approval | Placeholder (sample data) | Invented approval items and rules; every control is disabled. Same condition. |
| Available | Placeholder (demo data) | Fixture rows for a sample account (`preview@example.test`). The Station has no Available/manifest API yet. The reorder and selection controls work on the fixture rows only. |
| Sent status | Placeholder here (demo data) | In the preview, fixture rows for the sample account. The real Sent page, opened for an OceanMail account, reads that account's own rows through this computer's pairing (`GET /api/v1/accounts/{account_id}/sent`, #82) and shows marked demo rows only when that read isn't possible (not paired, refused, no answer). |
| Notifications | Preview only | The real Notifications page (`?page=settings`) saves to preferences on this computer. In the preview each visit gets a fresh in-memory store, so changes are not saved. |
| Emergency draft | Real, local only | Builds a read-only draft on this computer. It does not send Emergency OMail; the separate ordinary-mail fallback opens native compose in Thunderbird only. |

Outside the preview, the native "OceanMail Status" column in an OceanMail
account's Sent folder is real (#221, #237). It matches each message by
Message-ID to that account's own Station read through the pairing, at start,
once a minute and right after a pairing change. A message the Station doesn't
list reads "Not reported by the Station". With no usable read, every message
reads "Status unavailable — no Station message correlation".

Every screen shows its data source above the view (Sample data, Reads the
paired Station, Local only, Static text). When the Station preview screens
are not in the build, the list shows one "Link, evidence and approvals"
entry marked **Not in this build** and every other screen still works.

### Install

```bash
cd desktop
npm ci
./scripts/fetch-thunderbird.sh   # only for the Thunderbird path below
```

### Build and run

There is no build step; the extension runs from `desktop/extension/` as is.

In the pinned Thunderbird (the product path):

```bash
cd desktop
./scripts/dev-launch.sh
```

Open **Station** in the left Spaces toolbar and choose **Open the Desktop
preview** at the bottom of the page. The preview opens in a new tab.

In an ordinary browser (layout and keyboard review only):

```bash
cd desktop
npm run preview   # prints http://127.0.0.1:8765/space/index.html?page=preview
```

Outside Thunderbird there is no `browser` API: the night-mode choice is
not kept, the ordinary-mail fallback in Emergency does nothing, and the
status pill reads "not reported" and the Dashboard shows "Not paired".
Add `#<screen>` to open one screen directly, for example
`#available` or `#station-evidence`.

### Keyboard and screen readers

The list of screens is a navigation landmark named "Preview screens", with
one labelled list per group. The current screen's link carries
`aria-current="page"`. Choosing a screen moves focus to its heading, and a
"Skip to screen" link is the first stop in the page. The links are plain
links, so Tab, Shift+Tab and Enter work as usual.

### Known blockers

- The Station has no Available/manifest endpoint yet, only the merged
  contract (see `docs/STATION_API_CONTRACT_GAPS.md`), so Available stays on
  demo data.
- The Station preview screens (link and radio, evidence trail, approvals)
  use sample data by design. On request, the live Station page reads the
  paired Station's link status, with OCP spool and warnings, and a
  message's evidence trail by Message-ID (#130 and #132 are closed).
- The preview has been checked in headless Chromium only. It still needs a
  pass in the pinned Thunderbird build, including focus behaviour inside a
  Thunderbird tab.

## Test / lint

```bash
cd desktop
npm run lint
npm test
```

`npm run lint` runs `scripts/lint.mjs`, a thin wrapper around `web-ext lint
--source-dir=extension` (pinned local install from `npm ci`, not whatever
`npx` would resolve). It re-emits every warning/error `web-ext` reports, but
only fails the build on an error other than exactly one tolerated false
positive: `MANIFEST_FIELD_PRIVILEGED` on `/experiment_apis`. `web-ext`'s
linter assumes `experiment_apis` requires AMO privileged-extension signing;
that's true for extensions distributed through addons.mozilla.org, but not
for OceanMail Desktop's mandatory, self-distributed extension on this
pinned Thunderbird build, which allows `experiment_apis` unsigned because
`extensions.experiments.enabled` defaults to `true` (Thunderbird doesn't
require add-on signing the way Firefox does — see
`docs/THUNDERBIRD_BASELINE.md`). Passing `--privileged` to `web-ext`
instead trades this one tolerated error for two different ones about AMO
submission requirements that don't apply here either — confirmed by
testing both paths, not assumed.

Unit-test files (`*.test.js`) sit beside the code under `extension/` but are
excluded from addon linting (`--ignore-files=**/*.test.js`).

Warnings are ratcheted, not ignored. `scripts/lint-baseline.json` records the
accepted count of each warning code per file; lint fails if any count rises
or a new code/file pair appears. After removing warnings, lower the baseline
with `npm run lint -- --update-baseline` and commit the result. As of the
baseline commit there are 31 accepted warnings:

- `MANIFEST_PERMISSIONS` (4) and `UNSUPPORTED_API` (19): false positives
  from linting against Firefox's schema set, which does not know the
  Thunderbird-only `spaces`/`compose`/`accountsRead`/`accountsFolders`
  permissions, the Thunderbird `spaces`/`accounts`/`folders`/`compose`/
  `composeAction` APIs, or this extension's own Experiment namespaces
  (confirmed against the pinned build's `omni.ja`; see
  `docs/THUNDERBIRD_BASELINE.md`).
- `MISSING_DATA_COLLECTION_PERMISSIONS` (1): an AMO-listing requirement,
  irrelevant to a mandatory extension bundled with its own installer.
- `UNSAFE_VAR_ASSIGNMENT` (7): template-literal `innerHTML` assignments in
  the Space views. Interpolated values pass through each view's
  `escapeHtml()` or are numbers, fixed labels, or formatted values;
  converting them to DOM
  construction is a UI-affecting change left for a task with live
  Thunderbird visual QA.

There is no Thunderbird-aware extension linter as of this writing; `web-ext
lint` is still useful for catching real manifest/JS mistakes, just not a
clean pass/fail signal on its own.

`npm test` runs Node's built-in test runner (`node --test`, no extra
dependency), which discovers every `*.test.js` under `extension/`: Station
client/parsers, Space view models and views (against a minimal DOM test
double, not a live Thunderbird UI), the Experiment folder logic, and the
background script.
