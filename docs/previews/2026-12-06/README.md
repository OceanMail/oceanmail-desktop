# Desktop preview report, 2026-12-06

Written by the worker Claude session for Primary's review. It records what was built overnight on 2026-12-06, at what evidence level, and what is still open. Evidence classes follow `AGENTS.md`: STATIC/UNIT, INTEGRATION, LIVE/PRODUCT.

## 1. Lint warning ratchet (task A5): #28, merged

- Baseline on `main` @ `61ed073` was already green: lint 0 untolerated errors, 136/136 tests, last 3 `main` CI runs green.
- Added a lint warning ratchet (`desktop/scripts/lint.mjs`, `desktop/scripts/lint-baseline.json`) so a new warning fails CI; README test/lint text corrected.
- STATIC/UNIT: `npm run lint` exits 0 at baseline; an injected `innerHTML` template exits 1 (reverted); `npm test` 136/136; PR CI green.
- Accepted warnings (31): `MANIFEST_PERMISSIONS` ×4 and `UNSUPPORTED_API` ×19 (Firefox schema does not know Thunderbird APIs), `MISSING_DATA_COLLECTION_PERMISSIONS` ×1 (AMO only), `UNSAFE_VAR_ASSIGNMENT` ×7 (escaped `innerHTML` templates in Space views; converting them is UI work needing live QA).

## 2. Installable Linux and Windows preview packages: #30, merged

- Linux `.deb` and tarball; Windows per-user `setup.exe` and portable zip. Each bundles the pinned Thunderbird with an isolated OceanMail profile and the OceanMail theme and app icon (theme and icon adapted from the unmerged branch `claude/desktop-theme-icon-for-installers`, see #34).
- INTEGRATION: run 47633229386, green on ubuntu-24.04 and windows-2022: install, launch, check extension and theme active, uninstall. STATIC/UNIT 138/138.
- Not verified: no human has used the installed app.
- Known gaps: Gecko still writes `Crash Reports/` and `Pending Pings/` markers to `~/.thunderbird` and `%APPDATA%\Thunderbird`; window title, taskbar icon and About still say Thunderbird (#32). Unsigned, so SmartScreen warns. Still provisions the lab accounts on 127.0.0.1. Distribution is not settled (#33).

First run in CI (lab accounts, no mail):

| Linux | Windows |
|---|---|
| ![First run on Linux](first-run-linux.jpg) | ![First run on Windows](first-run-windows.jpg) |

## 3. Pairing with the Station (ADR-013 client side): #29, open

- CA trust in the OceanMail profile only (narrow Experiment), non-extractable Ed25519 device key, pair/challenge/token, Pair card on the Station page; Link and Evidence panels use the device client.
- STATIC/UNIT 167/167 (32 new). INTEGRATION against `oceanmail-station` `main` @ `0b76bfb` over its real TLS listener on 127.0.0.1, and the Experiment inside real headless Thunderbird 140.14.0esr over Marionette. That check found and fixed a real bug (`addCert` expects raw DER).
- Not verified: LIVE/PRODUCT, clicking the Pair card in a running Thunderbird.
- Design note: ADR-013 adds the Station CA as a TLS trust anchor in the OceanMail profile. Constraining it to the Station's own names is tracked in oceanmail-station #53.

## Merge record

#28 and #30 were merged on 2026-12-06 at 10:06 and 10:59 UTC through GitHub by the `Gordonfive` account, which the owner and every Claude session share, so the merge event alone does not say who clicked merge. The overnight worker sessions were told not to merge. What GitHub does show:

- All three of #28, #30 and oceanmail-station #47 were marked ready for review by that account within 3 seconds at 10:05 UTC.
- At 10:15 UTC a Claude session that is not one of the overnight worker sessions (`session_01NfR3zCSUWCwzBM9dC15aQY`, in the trailer of commit `144f3af`) pushed a fix to #30 and answered the Codex review there. The worker sessions were paused by a usage limit from about 10:07 to 12:50 UTC.

So #30 was most likely merged by that other session or by the owner, and #28 probably too. Primary or the owner should confirm.

## Open items for Primary

- #32 bundled Thunderbird application name (decision)
- #33 Desktop package distribution (decision)
- #34 leftover branch cleanup
- #29 review and live QA
