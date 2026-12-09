# Changelog — OceanMail Desktop

All notable changes to this repository. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer 2.0.0](https://semver.org/) per [OceanMail ADR-021](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-021-versioning-and-compatibility.md) (`MAJOR.MINOR.PATCH+BUILD`; 0.x = prototype).

Rules: every PR that changes behaviour adds a line under **Unreleased** (Added / Changed / Fixed / Removed / Security). A release moves those lines under a new version heading, tags `vX.Y.Z`, publishes a GitHub Release with that section, and updates the compatibility table in `oceanmail-project` `docs/compatibility/COMPATIBILITY.md`.

## [Unreleased]

### Fixed

- Dashboard reads a current Station through the paired device client (health and link/radio on the paired origin) instead of unauthenticated loopback; says when it is not paired, shows 401/403 as an authorization problem, and marks tiles the LAN API does not serve as not reported (#80).

## [0.3.6] — baseline, 2026-12-07 (not tagged)

Version history starts here. Earlier changes are recorded in the git log and merged pull requests.
