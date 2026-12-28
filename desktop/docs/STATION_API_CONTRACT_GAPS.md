# Station API Contract Gaps

Status: **current**, route sets read at Station `main` `a01f1f1` (desktop #20). Active tracker for the Station API capabilities and gaps Desktop runs into.

This is an implementation-tracking note for OceanMail Desktop, not a product decision. It
records which Station API capabilities the desktop client boundary
(`extension/station/station-client.js`) needs but that `oceanmail-station` does not expose
yet. Current baseline: Station main includes accepted Phase 4I, the merged Available/account-authorization foundation, and the merged Debian trixie/Dovecot 2.4 writable-IMAP compatibility proof recorded in the Station documentation. The linked foundation contract specifies required behavior, not capabilities already shipped.

## Available logical contract and ownership

The [Available manifest and account authorization boundary](https://github.com/OceanMail/oceanmail-station/blob/main/docs/AVAILABLE_MANIFEST_ACCOUNT_CONTRACT.md) is the merged Station contract . It defines logical operations/state only; endpoint URLs, authentication, wire encoding, concrete cryptography and synchronization/transport mapping remain separate design work. No Desktop production code changes in this foundation tranche.

Available is recipient-private metadata about content at another authoritative holder **before constrained-link payload transfer**. It is not an IMAP folder, already-downloaded mailbox content, outbound Postfix history, or client-side filtering. Client presents intent/approval. When a recipient Station exists, that Station authenticates principals, enforces account grants and durably owns recipient-visible availability, plans and local execution/progress. In accepted Station-less hosted/Lite direct-Internet operation, the hosted Server/service assumes the equivalent client-authentication, account-grant, durable-plan and hosted retrieval/synchronization responsibilities; Desktop must not invent a Station merely to fit one deployment model.

The remote holder is authoritative for existence/availability evidence **and** has a privacy obligation before disclosure: private sender/subject/component/representation metadata must be bound to the intended recipient/account and protected by holder-side authorization or equivalent end-to-end confidentiality before leaving the holder. Recipient-side authorization alone is insufficient if metadata was already disclosed to the wrong peer. The concrete peer/account cryptographic mechanism remains unselected.

Server remains authoritative for hosted mailbox/account availability, account/service policy and balances/credits; Internet ingress can originate hosted availability. A sender Station/native OMail holder can originate availability for decentralized boat-to-boat OMail without central infrastructure. Native availability must not depend on a central Server lookup and must not imply free/unlimited transfer or invented account grants.

Logical message ID, component ID and representation ID identify source-bound objects. Account ID is authorization scope. RFC Message-ID is correlation/interoperability evidence only; neither it, Thunderbird keys, email, subject, recipient, timing nor Postfix IDs grant access. The active recipient-side plan owner must authorize before returning sender/subject, component/representation sizes, availability, plan or budget metadata. Captain/Admin authority and Desktop filtering confer no personal mailbox access. Existing vessel-wide API reads must not bypass that boundary.

| Minimum logical operation | Missing foundation |
| --- | --- |
| List available manifest | Account-authorized and holder-protected metadata, provenance/freshness, logical identities and catalog revision; distinguish unknown/unavailable from authoritative empty. |
| Read current retrieval plan | Durable account-scoped body/component/representation choices, preferred order, hold/defer/resume, revision, eligibility/block reasons and approval state, owned by Station when present or hosted service in Station-less hosted mode. |
| Update retrieval plan | Account/object authorization, expected revision, current catalog/policy/budget validation, unique selected-work order, atomic durable acceptance and safe retries. Reject stale or unauthorized changes without partial mutation. |
| Read budget/accounting availability state | Known authoritative allowance/credit/policy and eventual local reservations/usage, or explicit unknown/unavailable; fail closed beyond known spend authorization. |

Message-level hold prevents new execution of body and selected components; component defer prevents that component's new execution. Resume revalidates grants/eligibility/spend. Durable accepted plans survive Desktop disconnect and the applicable plan-owner restart/failover model. Selection/order never proves actual retrieval, reservation, receipt or billing. Precise in-flight, reservation, source-trust, revocation and revision interactions remain prerequisites.

[Decision 0009](../../docs/decisions/0009-ordinary-mail-scheduling-and-importance.md) supersedes Station's older normal/Priority semantics: only Emergency and Ordinary exist. Important never affects RF/queue/relay precedence, gateway/path selection, quota/credits or automatic Available order. User payload order is a preference within Band 2's local-account share under [Project ADR-008](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-008-four-band-scheduling-and-channel-use.md); personal manifests/Available metadata, retrieval requests, ordinary receipts and reconciliation are Band 2 under [Project ADR-009](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-009-personal-traffic-and-encryption.md) (Band 1 is shared network coordination), and Emergency is Band 0. The four-band hierarchy supersedes the previous drafts. Capped control/route establishment, remaining-time ordinary local/relay service, unreserved broadcasts, negotiated channels, and byte/airtime accounting remain Station implementation work. Minimal Gateway keeps its name: ordinary fallback only for stranded/stalled traffic under Grid route/delay policy; Full normally offers ordinary third-party service, Off does not. Emergency remains eligible in all modes when technically, legally and operationally permitted. Reluctant relay uses Emergency, age/stall/failure and route/resource conditions.

A compact OceanMail control/synchronization mechanism must carry recipient-scoped metadata ahead of payload where the constrained path permits it while preserving the holder-side privacy boundary. No RFC-email-body manifest encoding or HERMES/Mercury/UUCP redesign is selected.

### Current Desktop limits remain explicit

All Available rows, representation sizes/times and budget inputs remain fixtures. Per-mount selections/holds/order/approval are in-memory. The planner is not a backend authorization or accounting service. [Planner hardening](AVAILABLE_PLANNER_HARDENING.md) now rejects malformed reorder permutations, includes attachment-only work, and clears all selected components on message hold. Local credit approval still neither reserves nor spends real allowance. Real operations require backend contract-driven implementation/validation, not promotion of fixture state to backend semantics. Do not invent balances or a proprietary Important field to replace fixture inputs.

### Station evidence dependencies

Phase 4I returned-receipt/Message-ID evidence is accepted on Station `main`; its `lab_peer_transport_unverified` receipt trust does not supply account authorization, holder identity, or remote manifest confidentiality. The merged Station compatibility work proves the post-transfer Debian trixie/Dovecot 2.4 authenticated writable-IMAP path, including a non-mutating `BODY.PEEK[]` retrieval followed by an explicit `\Seen` state transition. That post-transfer mailbox proof is not pre-transfer Available and does not satisfy the Available authorization model. A nondeterministic Phase 4I attempt-snapshot readiness race observed during compatibility reconciliation was corrected by bounded readiness-gate hardening and validated by a subsequent Phase 4I run. The correction preserves the accepted evidence semantics.

## What the Station exposes today (Station `main` at a01f1f1)

Route sets below are read from `oceanmail-station` at commit a01f1f1
("S0: radio turnarounds per session, checked against OCP-5's five (#331)
(#492)"), in `src/main.rs` and the routers it merges. Update the commit when
re-reading them. The API route set is the same as at the previous read
(9971fca); the only new route since then is the operator web UI asset
`/ui/messages.js`, which grants nothing.

### Loopback listener: health is public, diagnostics need `station_status_read`, the rest check their own permission

Checked against Station `main` at 2f12b45. Station #116 put a credential gate on
the loopback listener. `GET /api/v1/health` is the only public API route there.
Every loopback route sits behind the loopback Host/Origin guard (Station #11),
which is not authentication. The loopback diagnostics below need a credential
with `station_status_read` (a missing, unknown or expired credential is 401; one
without the permission is 403). They are gated as a group by
`require_station_status_read`: in `build_router` (`src/lib.rs`) for the first
three, and in `diagnostics` (`src/main.rs`) for the rest. The routes gated this
way:

- `GET /api/v1/station`
- `GET /api/v1/queues/outbound`
- `GET /api/v1/queues/outbound/history`
- `GET /api/v1/queues/outbound/observer`
- `GET /api/v1/security/storage`
- `GET /api/v1/status/summary` (Station #322: Internet, Radio, Grid, queued)

`station_status_read` is not needed for every other route. The loopback
listener also serves the authenticated route set listed below
(`authenticated_router` in `src/main.rs`, the same set as on the LAN listener),
and there each route checks its own permission, which is not always
`station_status_read`. For example: `GET /api/v1/auth/context` needs
`auth_context_read` (`src/auth.rs`); `link`, `link/airtime`, `link/attempts` and
the `link/outbound-queue` routes need `station_status_read`, while the
vessel-wide `messages/.../evidence` routes need `outbound_evidence_read`, and the
`accounts/{account_id}/...` routes need that account's own permission, such as
`sent_evidence_read` (`src/status_api.rs`); device management needs
`station_admin` (`admin()` in `src/devices.rs`). The pairing exchange
(`pair/start`, `pair/finish`) and a device's `challenge` and `token` take no
bearer credential: the code is proved, and the token needs the device key's
signature. The M0 operator web UI page and the Station display's pairing page
serve static files, which grant nothing. Loopback is not authorization: Desktop makes no unauthenticated
Station read as a data source (#110). `Implemented.health()` in
`extension/station/station-client.js` remains only for the Station page's
opt-in development panel. The panel's identity read (`GET /api/v1/station`)
was removed in #177, because since Station #116 it answers 401 without a
credential; the panel reads health only and states a refusal in words
("Station refused this computer (401)"), not as a Station error. Station's `capabilities.api_authentication` still reports `false` at
a01f1f1; Desktop does not read that flag as a claim either way.

### TLS LAN listener route set (at a01f1f1)

The LAN listener (`OCEANMAIL_LAN_TLS_BIND`) accepts paired-device tokens only
(ADR-013; Phase 4J runtime bearer credentials stay on loopback). None of the
loopback diagnostics above are mounted there. It serves:

- Public: `GET /api/v1/health`, and the crew-device pairing page (`/`,
  `/pair/...`).
- Auth context: `GET /api/v1/auth/context`,
  `GET /api/v1/accounts/{account_id}/auth/context`.
- Status and evidence: `GET /api/v1/link`, `GET /api/v1/link/attempts`,
  `GET /api/v1/link/outbound-queue`, `GET /api/v1/link/outbound-queue/summary`,
  `GET /api/v1/messages/evidence?message_id=`,
  `GET /api/v1/messages/{observation_id}/evidence`,
  `GET /api/v1/accounts/{account_id}/sent`,
  `GET /api/v1/accounts/{account_id}/messages/evidence`,
  `GET /api/v1/accounts/{account_id}/messages/{observation_id}/evidence`.
- Account grants: `GET|POST /api/v1/devices/self/accounts`,
  `DELETE /api/v1/devices/self/accounts/{account_id}`,
  `POST /api/v1/devices/self/accounts/{account_id}/grants`,
  `POST /api/v1/devices/self/accounts/{account_id}/grants/{device_id}/remove`,
  `GET|PUT /api/v1/accounts/departure-policy`,
  `GET|PUT|DELETE /api/v1/accounts/{account_id}/departure`.
- Delivery approvals: `GET /api/v1/accounts/{account_id}/approvals`,
  `POST .../approvals/{fingerprint}/approve`, `POST .../approvals/{fingerprint}/reject`,
  `GET .../approvals/{fingerprint}/evidence`,
  `GET|PUT /api/v1/accounts/{account_id}/approval-rules`.
- Devices: `GET /api/v1/devices`, `POST /api/v1/devices/pairings`,
  `GET|DELETE /api/v1/devices/pairings/{pairing_id}`, `GET /api/v1/devices/waiting`,
  `POST /api/v1/devices/{device_id}/approve`, `POST /api/v1/devices/{device_id}/refuse`,
  `POST /api/v1/devices/pair/start` and `.../pair/finish` (the code is proved,
  never sent), `GET|PUT|DELETE /api/v1/pairing/request` (a device that waits for
  approval, its own request only),
  `POST /api/v1/devices/{device_id}/challenge`,
  `POST /api/v1/devices/{device_id}/token`,
  `PUT /api/v1/devices/{device_id}/permissions`,
  `POST /api/v1/devices/{device_id}/revoke`.

Desktop's paired device client (`extension/station/device-pairing.js`) calls
pairing, token, `pairing/request`, `auth/context`, `link`, `link/attempts`,
`link/outbound-queue/summary`, `messages/evidence` and
`accounts/{account_id}/sent` (the account's own Sent status, #82) from this set, validated by `extension/station/status-parse.js`,
which drops sender/recipient addresses. The vessel-wide evidence trail must not
appear in a user's account-scoped Sent view; that needs the account-scoped
routes and a recorded submission-account binding (project ADR-013). Queue
cancel/retry and gateway/relay settings remain missing.

### Outbound queue summary (requested of the Station ship, now read)

Station #133 AC 6 asked the Station ship for a one-line outbound queue summary
for Desktop. At a01f1f1 the Station serves it as
`GET /api/v1/link/outbound-queue/summary` (`station_status_read`, OCP spool
`out` only, no peer names; added in Station #412). Desktop's paired device
client now reads it (`outboundQueueSummary()`, validated by
`parseOutboundQueueSummary` in `extension/station/status-parse.js`), and the
status bar's Queued field shows its item count. A count is "queued", not sent.
The field reads "unknown" when the Station could not read its queue, never 0,
and "not reported" when the read fails or is refused; no count is carried over
from an earlier read.

These are real Postfix-queue and OCP-spool observation/evidence endpoints. None
of them represent OceanMail-specific product concepts (Available/Manifest,
budgets) yet.

## Required and not yet available

| Capability | Needed by | Notes |
|---|---|---|
| Authenticated Station API access | all Station-backed capabilities below | Partly shipped: on loopback, health is public, the diagnostics routes need `station_status_read` (Station #116) and the authenticated routes check their own permission, and the LAN listener accepts paired-device tokens only (see above). Permission-scoped account authorization for the Available, budget and submission capabilities below is still missing; `design/client-connectivity.md` and `ARCHITECTURE.md` require a permission-scoped authenticated API before private/account-scoped Station capabilities can be real. Station-less hosted/Lite client authorization belongs to the hosted Server/service rather than a nonexistent Station. |
| Available OMail / retrieval manifest | `design/mail-transfer-and-retrieval.md` | See the logical contract above: holder-protected pre-transfer metadata with account grants, source-bound identities, components/representations and explicit unknown estimates. |
| Selective retrieval ordering | `design/mail-transfer-and-retrieval.md` | Read/update durable revision-protected account plans; selection, ordering, hold and representation intent are receive-side preferences, not a transport Priority class. |
| OMail compose submission (with transport class) | `design/client-user-experience.md` | Needs a submission endpoint distinct from raw SMTP where OceanMail-specific fields such as budget authorization must be preserved. `Important` is ordinary interoperable email metadata, not a proprietary OceanMail transport field. |
| Send/receive budget state | `design/scheduling-budgets-and-priority.md` | Server-authoritative hosted balances/policy, eventual Station reservations/usage where applicable, and explicit unknown/unavailable state; no fixture balances or unapproved spending. |
| Emergency submission | [Project ADR-030](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-030-oceanmail-emergency-separate-app.md) | Not a Desktop gap any more. The separate OceanMail Emergency app (2.0) needs it, not the mail client. |
| Grid state | `design/client-user-experience.md` (persistent status surface) | Link and radio status now ship (see "Shipped since the first version of this table" below). Grid does not: at a01f1f1 the Station has no GRID/CONTROL peer observation. Its only Grid value is the newest OCP custody record, named as a proxy, in `GET /api/v1/status/summary`, which is mounted on the loopback listener only and so is not served to a paired computer. The Dashboard's Grid tile reads "Grid: not reported". |
| Outbound queue mutation (cancel/hold/retry) | Sent-status view | No mutation route exists at a01f1f1, and `GET /api/v1/station` still reports `capabilities.queue_mutation: false`. Desktop no longer reads that flag (it was a loopback read, removed in #110/#177). The Sent-details view shows the next actions as disabled buttons titled "The Station cannot cancel queued mail yet." and never fakes them. |
| Native Sent-list column from per-message evidence | native "OceanMail Status" Sent-list column | The Station side has shipped: `GET /api/v1/accounts/{account_id}/sent` returns only that account's messages, bound at SMTP AUTH submission, each with its Message-ID and observation id (needs the account grant's `sent_evidence_read`). Desktop's Sent-details page reads it (#82), and since #221 so does the native column: the background reads each OceanMail account's list once a minute and the column matches a Sent message to it by Message-ID only, in the Sent-details wording. A message the list leaves out reads "Not reported by the Station"; an account with no usable read (not paired, 401/403, no answer, invalid response) reads "Status unavailable — no Station message correlation". Both readers ask for `?limit=500`, the most one read returns (the Station default is 50, newest first); the page says when the list is full, and when the list is full the column reads "Not checked — the Station lists only its newest 500 messages" for a message it leaves out, instead of "Not reported by the Station" (#262, #269). No gap remains on the Station side. Do not substitute subject matching or expose vessel-wide evidence. |
| Regional/operational dataset version | Dashboard | No registry/version endpoint exists yet; the Dashboard shows this as an explicit placeholder gap rather than a fabricated value. |
| Server/mailbox retention API (explicit "retained" flag, expiry/oldest-first cleanup policy) | Saved folder | OceanMail's product model requires ordinary mail cleanup under storage pressure while explicitly retained mail is exempt. Moving a message into the real `Saved` IMAP folder is the current client mechanism; the retention enforcement/guarantee remains Server/mailbox-infrastructure work. |

### Shipped since the first version of this table

Checked against Station `main` a01f1f1 and Desktop `main`. These rows were
moved out of the table above:

- **Link and radio status** (was "Station/Grid/link status beyond queue
  observer"): `GET /api/v1/link` (OCP spool, transport recorder, per-peer
  attempts, radio) and `GET /api/v1/link/attempts` on the LAN listener.
  Desktop's paired device client reads both, and the status bar and
  Dashboard show them. Grid stays in the table.
- **Per-account Sent evidence** (was "Per-account filtering of outbound queue
  history"): `GET /api/v1/accounts/{account_id}/sent` and
  `GET /api/v1/accounts/{account_id}/messages/evidence` are the
  account-scoped boundary that row asked for. Desktop's Sent-details view
  reads `accounts/{account_id}/sent` (#82) and rejects a response naming
  another account. `/api/v1/queues/outbound/history` is still vessel-wide and
  loopback only, and Desktop no longer reads it (#110).
- **Running OCP session** (station #810): `session` in `GET /api/v1/link`.
  The Dashboard's Active transfer card shows it (#229): items and bytes each
  way, an average rate and the time left at it. Outgoing progress counts only
  what the other Station reported; bytes handed to the modem are shown as not
  yet sent. A Station without the field reads "not reported by this Station".
- **Outbound queue summary**: `GET /api/v1/link/outbound-queue/summary`, see
  above.

**Superseded (see docs/MAIL_MODEL_CORRECTION.md):** the earlier user-initiated Normal/Priority reprioritization gap no longer applies. Emergency is a distinct submission path and ordinary traffic has no sender-selectable transport priority class.

## Why this file exists

`docs/OPEN-QUESTIONS.md` is for product/architecture questions, not implementation-tracking punch lists. This file is deliberately scoped to "what does `station-client.js` call today, and what is it blocked on" so the client bootstrap does not silently invent Station behavior. Update it as Station/Server capabilities become real, and remove entries only when the corresponding authenticated/authorized contract actually ships and the client calls it truthfully.
