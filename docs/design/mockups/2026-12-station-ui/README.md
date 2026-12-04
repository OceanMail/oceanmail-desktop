# Station UI mockups (2026-12-04)

- **Status:** Exploratory mockups. Not accepted design, not implementation evidence. Accepted semantics remain in [`../../station-management-and-dashboard.md`](../../station-management-and-dashboard.md), [`../../mail-lifecycle-and-receipts.md`](../../mail-lifecycle-and-receipts.md) and the project ADRs.
- **Live canvas (owner-private):** https://claude.ai/artifact/9yZn3g98ao8Vb93gkKio8f
- **Source snapshot:** [`source/`](source/) — `canvas.json` plus one `.dc.html` file per screen, the design-canvas format. Open the canvas to view; the files are kept so the mockups and their review notes live in git.

## Screens

| Screen | File | Shows |
|---|---|---|
| Station web · Overview | `source/Main.dc.html` | Station/radio/Internet/Grid status, current radio session and lease split, waiting work by Band 0–3, outbound mail at strongest evidence rung, gateway/relay policy, queue observer, storage security, hardware |
| Station web · Evidence trail | `source/Evidence.dc.html` | One message, seven evidence rungs, each with what it proves and does not prove; missing rungs shown as gaps |
| Thunderbird · Station space | `source/DesktopStation.dc.html` | Today's Station/Dashboard cards plus proposed radio and account-scoped cards; link to the Station web UI |
| Thunderbird · Sent folder | `source/DesktopSent.dc.html` | Native Sent with the OceanMail Status column (labels from `sent-status-view.js`), proposed per-message evidence strip, proposed persistent status bar |

## Provenance tags used on every panel

- **API** — field exists in `oceanmail-station` HTTP today (`/api/v1/health`, `/station`, `/queues/outbound`, `/queues/outbound/history`, `/queues/outbound/observer`, `/security/storage`). Loopback-only, unauthenticated.
- **LAB** — evidence exists only in lab tooling (`oceanmail-uucp-evidence`, Phase 4G Mercury progress, Phase 4I returned receipts at `lab_peer_transport_unverified`), not in the HTTP API.
- **IN CODE** — Desktop UI present in this repository today.
- **DESIGN** — specified in design docs/ADRs, no code.
- **MOCK / PROPOSED** — invented for the mockup. All names, peers and numbers are sample data.

## Evidence ladder drawn

1 Queued at Station → 2 Left Postfix queue → 3 Handed to UUCP → 4 Bytes moved over radio → 5 Accepted by next hop → 6 Delivered (destination receipt) → 7 Read (separate, optional). Each rung proves only itself; a later rung never fills an earlier gap.

## What the mockups expose as missing

The Station has no web UI. Link/radio state, Grid freshness, per-account evidence correlation, queue mutation, gateway/relay policy and budgets have no API. See [`../../../../desktop/docs/STATION_API_CONTRACT_GAPS.md`](../../../../desktop/docs/STATION_API_CONTRACT_GAPS.md).

Not yet drawn: Emergency space, phone/tablet layouts, Station Users & devices, Radio configuration, Storage, System pages.

## Review notes

<!-- Owner review notes. Date each entry. -->
