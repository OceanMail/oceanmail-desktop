# Phase 4J laboratory Station client integration

Status: **current**. The opt-in laboratory Station client adapter (`createLabAuthClient`); not a production login mechanism.

This is an opt-in development adapter for the actual context endpoints in
Station, not a
production login mechanism. It is not enabled in the normal Thunderbird UI and
does not replace Available fixtures, authorize account provisioning, or expose
private Station evidence.

`createLabAuthClient`, exported from `extension/station/station-client.js`, takes
explicit `laboratoryOnly: true`, a literal `127.0.0.1` HTTP base URL, an in-memory
runtime token, and expected `stationId`, `userId`, and `deviceId` supplied by the
lab provisioner. IPv6/localhost names are intentionally rejected because the
only loopback host permission the extension can hold is the IPv4 one.

Loopback access is optional (#111): `http://127.0.0.1/*` is in the manifest's
`optional_host_permissions`, not `host_permissions`, so a packaged extension
cannot reach loopback until a developer opts in. Call
`client.requestLoopbackPermission()` (or `requestLoopbackPermission()` from
`station-client.js`) directly in the developer's click, since the prompt needs
a user gesture. It rejects with `loopback_permission_refused` when declined and
`loopback_permission_unavailable` when there is no permissions API or the
request fails. In an extension page every read first checks the grant and
fails with `loopback_permission_required`, without calling fetch, when it is
missing or was revoked. Node lab scripts have no permissions API and are
unaffected. `context()`
reads `/api/v1/auth/context`; `accountContext(id)`
reads `/api/v1/accounts/{id}/auth/context` and requires that exact account scope.
No token is stored in browser preferences/local storage or exposed as a client
object property. Do not pass real mailbox credentials or send these tokens over
radio, a LAN, or a remotely accessible proxy.

The adapter rejects non-loopback/credential-bearing/query/path base URLs, follows
no redirects, sends no cookies/referrers, disables caching and bounds requests
to five seconds. Errors expose only stable codes, not response bodies or raw
network exceptions. Successful responses are checked against the expected
principal/Station/device, expiry, role/permission vocabulary and exact requested
account scope. Unknown response fields are discarded and output is immutable.
These client checks do not replace Station-side authorization.

The adapter also reads the Station's read-only status routes: `link()`,
`linkAttempts({ remoteSystem, limit })` and `messageEvidenceByMessageId(id)`
(see [STATION_API_CONTRACT_GAPS.md](STATION_API_CONTRACT_GAPS.md)). Responses
pass the allow-list in `extension/station/status-parse.js`, which follows the
Station's nine-step trail (OCP custody given, handed to Postfix, accepted into
Postfix, left Postfix, sent over link, OCP custody received by the next hop,
remote mailbox receipt, returned receipt, read) and also accepts the
vessel-wide `ocp-spool-only` trail (the three OCP steps only). Inconsistent
evidence (a step marked recorded without rows, steps out of order, a
recorded step with no recorder, an OCP step filled only by a refused,
mismatched or Message-ID-conflicting record) is rejected rather than shown.
`scripts/station-status-integration.mjs` exercises these against a built
Station binary, with OCP spool files in the format `oceanmail-ocp` writes.

Route list checked against Station `main` a01f1f1 (desktop #20). This lab
adapter reads only `auth/context`, `accounts/{id}/auth/context`, `link`,
`link/attempts` and `messages/evidence` over loopback. Production reads do not
go through it: the paired device client (`extension/station/device-pairing.js`,
ADR-013) reads the same status routes over the Station's TLS LAN listener,
plus `link/outbound-queue/summary` and the account-scoped
`accounts/{account_id}/sent` (#82), which this adapter does not offer. The
full route sets per listener are in
[STATION_API_CONTRACT_GAPS.md](STATION_API_CONTRACT_GAPS.md).

`Implemented` keeps only the health read, for the opt-in development panel
(#110, #177); the queue, queue history, queue observer and storage security
reads were removed, and so was the Station identity read, which answers 401
without a credential since Station #116. Production `NotYetAvailable.authenticate`,
Available, budget and Emergency methods still fail explicitly. Since Station
#116, every loopback route but health needs a `station_status_read` credential,
even though Station's `capabilities.api_authentication` still reports `false`
(see [STATION_API_CONTRACT_GAPS.md](STATION_API_CONTRACT_GAPS.md)).

STATIC / UNIT: Node tests exercise request restrictions, identity/scoping,
redacted errors, schema rejection, immutable results and no stale auth fallback.
INTEGRATION: the opt-in process harness in `scripts/station-auth-integration.mjs`
exercises this adapter against a real, built Station binary over a real loopback
HTTP connection — two synthetic users/accounts (`alice`, `admin`) with
freshly-generated ephemeral tokens, covering allowed vs. denied account scope,
an unknown token, an already-expired token, restart with identity preserved,
laboratory auth left entirely unconfigured (env var absent — Station starts
with zero credentials, still unauthorized), the configured credential file
itself missing from disk (reprovision/misconfiguration — Station refuses to
start at all; these are two different Station code paths and the harness
exercises both separately rather than treating "unset" and "missing" as the
same scenario), the service becoming unavailable (Station stopped, a real
closed loopback port), and no token ever appearing in the child process's
logs or any file it wrote. Set `OCEANMAIL_STATION_BINARY` to a built Station
binary and run that script with Node; set `OCEANMAIL_STATION_REPO` to a
Station checkout as well so the run prints the exact Station commit tested
alongside Desktop's own (`git rev-parse HEAD` in this repo, flagged loudly if
that checkout has uncommitted changes). Neither commit line is independently
verified against what actually ran: Desktop's is read from the checkout the
script itself lives in, and Station's is only what `OCEANMAIL_STATION_REPO`
asserts — nothing here rebuilds the binary from that checkout to prove the
pairing, though the script does refuse to proceed when the binary predates
the asserted commit, since it cannot have been built from a commit that did
not exist yet. A passing run is reproducible evidence only to that extent,
not an independently-verified guarantee. "Malformed responses" from Station
are not separately exercised here: Station's real HTTP layer only speaks
well-formed JSON, so client-side schema rejection is a STATIC/UNIT concern
(above) rather than something a real, correctly-behaving Station process can
be made to produce in this integration harness.
LIVE / PRODUCT: no Thunderbird GUI or production enrollment claim.

Real Available integration remains blocked on accepted holder-authorized
metadata, account-bound logical identities, protected durable intent and
revocation/expiry semantics. Unknown accounting is unavailable, not zero or
unlimited credit. The fixture planner remains non-authoritative.
