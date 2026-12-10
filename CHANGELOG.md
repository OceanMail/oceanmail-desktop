# Changelog — OceanMail Desktop

All notable changes to this repository. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer 2.0.0](https://semver.org/) per [OceanMail ADR-021](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-021-versioning-and-compatibility.md) (`MAJOR.MINOR.PATCH+BUILD`; 0.x = prototype).

Rules: every PR that changes behaviour adds a line under **Unreleased** (Added / Changed / Fixed / Removed / Security). A release moves those lines under a new version heading, tags `vX.Y.Z`, publishes a GitHub Release with that section, and updates the compatibility table in `oceanmail-project` `docs/compatibility/COMPATIBILITY.md`.

## [Unreleased]

### Changed

- Saved folder ownership: OceanMail marks the Saved folder it creates (a `storage.local` entry keyed by account id plus folder path) and adopts only a marked folder. A user's own unmarked `Saved` is left alone; OceanMail creates and marks `OceanMail Saved` beside it. One-time migration per account: an existing unmarked `/Saved` is marked only in an account OceanMail created (recorded at provisioning; for profiles from earlier versions, an account found on a start after an earlier OceanMail start). The folder tree positions only the marked folder's row (#97, #20 part 2).

### Fixed

- Watch view reads the Station only through the paired device client: link state and recent link attempts from `/api/v1/link` and `/api/v1/link/attempts`; "Not paired" with no Station reads when unpaired; 401 (re-pair) and 403 (missing permission) shown as authorization problems, distinct from unreachable, a Station error or a local error; outbound queue shown as "not reported" (no unauthenticated loopback reads) (#81).

## [0.3.6] — baseline, 2026-12-07 (not tagged)

Version history starts here. Earlier changes are recorded in the git log and merged pull requests.
