// Crew-device pairing and device-key access for the Station LAN API
// (project ADR-013, accepted; Station docs/DEVICE_PAIRING.md).
//
// Flow, as the Station implements it:
//   1. Someone starts pairing at the Station, which shows a one-time code
//      (XXXXX-XXXXX, 5 minutes, single use) and the SHA-256 of the Station
//      CA certificate. The code carries no permissions.
//   2. This device trusts that CA in the OceanMail profile only (see
//      experiment/station-trust.js), generates an Ed25519 key pair whose
//      private key never leaves the device, and pairs over TLS in two
//      steps, /api/v1/devices/pair/start and .../finish. The code itself is
//      never sent: each side proves that it knows it, and that it sees the
//      same CA and device key (pairing-exchange.js).
//   3. For access it asks for a challenge, signs
//      "oceanmail-station-device-token-v1\0" || station_id || "\0" ||
//      device_id || "\0" || challenge, and exchanges it for a 1-hour bearer
//      token held only in memory here.
//
//   4. A new device waits for an admin's approval (ADR-013 owner amendment
//      2026-12-23). Until then it can only read, change or withdraw its own
//      access request (/api/v1/pairing/request); the Station answers every
//      other read with 401. The admin sets what it may do.
//
// The Station enforces all of that. Nothing here is authorization:
// client-side checks only validate what the Station returns.

import {
  ACCOUNT_SENT_MAX, parseAccountGrants, parseAccountSent, parseApprovalItem, parseApprovals, parseAttempts,
  parseEvidenceTrail, parseLinkSummary, parseOutboundQueueSummary
} from "./status-parse.js";
import { failure } from "./pairing-code.js";
import { startPairingExchange } from "./pairing-exchange.js";

export { failure, normalizePairingCode } from "./pairing-code.js";

const TOKEN_DOMAIN = "oceanmail-station-device-token-v1\0";
const REQUEST_TIMEOUT_MS = 5000;
// An account sign-in waits for the Station's own IMAP login, which it gives
// 15 s (account_grants.rs IMAP_TIMEOUT); a mail store delays a wrong password.
const SIGN_IN_TIMEOUT_MS = 20_000;
// Refresh a token this many seconds before the Station says it expires.
const TOKEN_REFRESH_MARGIN_S = 60;
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^[0-9a-f]{32}$/;

export const KNOWN_STATION_PERMISSIONS = Object.freeze([
  "auth_context_read", "station_status_read", "outbound_evidence_read", "station_admin"
]);

// What this app offers to ask for. Station administration is left out: only
// an admin gives it, unasked.
export const REQUESTABLE_PERMISSIONS = Object.freeze([
  "auth_context_read", "station_status_read", "outbound_evidence_read"
]);

// SHA-256 of the CA certificate DER as the Station prints it (64 hex). Also
// accepts the colon-separated form certificate viewers use.
export function normalizeCaFingerprint(input) {
  if (typeof input !== "string") throw failure("invalid_fingerprint");
  const value = input.replace(/[:\s]/g, "").toLowerCase();
  if (!HEX64.test(value)) throw failure("invalid_fingerprint");
  return value;
}

// The Station's TLS LAN listener address, e.g. "192.168.4.1:8443" or
// "https://oceanmail-station.boat:8443". HTTPS only, explicit port, no
// path, credentials, query or fragment.
// The URL parser drops the default HTTPS port, so an explicit ":443" is
// detected in the text itself. A stored origin (`url.origin`) never carries
// ":443"; parseStoredPairing passes { storedOrigin: true } to accept that.
const EXPLICIT_443 = /^https:\/\/(?:\[[^\]/]*\]|[^/?#@:\[\]]+):443(?:[/?#]|$)/i;

export function parseStationAddress(input, { storedOrigin = false } = {}) {
  if (typeof input !== "string" || !input.trim()) throw failure("invalid_address");
  let text = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try { url = new URL(text); } catch { throw failure("invalid_address"); }
  const port443 = url.port === "" && (EXPLICIT_443.test(text) || storedOrigin);
  if (url.protocol !== "https:" || !url.hostname || (!url.port && !port443) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw failure("invalid_address");
  }
  return Object.freeze({
    origin: url.origin,
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: port443 ? 443 : Number(url.port),
    // WebExtension match patterns carry no port.
    permissionPattern: `https://${url.hostname}/*`
  });
}

export function validDeviceLabel(label) {
  return typeof label === "string" && label.trim().length > 0 && label.length <= 64 &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(label);
}

function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(text) {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function tokenMessage(stationId, deviceId, challenge) {
  const encoder = new TextEncoder();
  const parts = [encoder.encode(TOKEN_DOMAIN), encoder.encode(stationId), new Uint8Array([0]),
    encoder.encode(deviceId), new Uint8Array([0]), challenge];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

// The private key is created non-extractable: it can sign, but its bytes
// can never be read back out, so it cannot be copied off this profile.
export async function generateDeviceKeyPair(subtle = globalThis.crypto.subtle) {
  return subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
}

export async function publicKeyHex(keyPair, subtle = globalThis.crypto.subtle) {
  return hex(new Uint8Array(await subtle.exportKey("raw", keyPair.publicKey)));
}

// This device's key as people compare it, the same text as the Station's
// `key_fingerprint`: SHA-256 of the raw public key, in groups of four digits.
export async function keyFingerprint(publicKey, subtle = globalThis.crypto.subtle) {
  const raw = await subtle.exportKey("raw", publicKey);
  return hex(new Uint8Array(await subtle.digest("SHA-256", raw))).match(/.{4}/g).join(" ");
}

async function request(fetchImpl, origin, path,
  { method = "GET", body, token, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetchImpl(`${origin}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    // Raw network errors can embed URLs/headers. Never propagate them.
    throw failure("connection_failed");
  }
  let value = null;
  try { value = await response.json(); } catch { value = null; }
  return { status: response.status, ok: response.ok, value };
}

function statusFailure(status) {
  if (status === 401) return failure("unauthorized");
  if (status === 403) return failure("forbidden");
  if (status === 404) return failure("not_found");
  if (status === 429) return failure("rate_limited");
  return failure("unavailable");
}

function parsePermissions(value) {
  if (!Array.isArray(value) || !value.every((p) => typeof p === "string")) {
    throw failure("invalid_response");
  }
  // Unknown future permissions are kept out of the client's view rather than
  // failing the whole pairing; the Station remains the authority.
  return Object.freeze(value.filter((p) => KNOWN_STATION_PERMISSIONS.includes(p)));
}

// Registers this device with the Station. `caSha256` is the CA that this
// device checked the Station's certificate against, never a hash the Station
// sends. Returns the identifiers to keep, and only after the Station has
// proved that it knows the code; otherwise it throws `exchange_refused`, and
// the caller must undo its trust in that CA.
export async function pairDevice({ origin, code, label, caSha256, keyPair, fetchImpl = globalThis.fetch,
  subtle = globalThis.crypto.subtle } = {}) {
  if (!validDeviceLabel(label)) throw failure("invalid_label");
  const name = label.trim();
  const publicKey = await publicKeyHex(keyPair, subtle);
  const exchange = await startPairingExchange({ code, label: name, deviceKey: unhex(publicKey),
    caSha256: unhex(normalizeCaFingerprint(caSha256)), subtle });
  const post = async (step, body) => {
    const answer = await request(fetchImpl, origin, `/api/v1/devices/pair/${step}`, { method: "POST", body });
    if (answer.status === 403) throw failure("pairing_rejected");
    if (answer.status === 400) throw failure("invalid_request");
    // The code stays usable: the Station has too many devices waiting.
    if (answer.status === 429 && answer.value?.error === "too_many_waiting_devices") {
      throw failure("too_many_waiting");
    }
    return answer;
  };
  const started = await post("start",
    { slot: exchange.slot, public_key: publicKey, label: name, pA: exchange.share });
  // A Station from before the exchange has no such route.
  if (started.status === 404) throw failure("station_too_old");
  if (!started.ok) throw statusFailure(started.status);
  if (!ID.test(started.value?.pairing_id ?? "") || !ID.test(started.value.exchange_id ?? "")) {
    throw failure("invalid_response");
  }
  const { confirmation, check } = await exchange.confirm(
    { pairingId: started.value.pairing_id, share: started.value.pB });
  const response = await post("finish", { exchange_id: started.value.exchange_id, cA: confirmation });
  if (response.status !== 201) throw statusFailure(response.status);
  const value = response.value;
  check(value?.cB);
  if (!ID.test(value.device_id ?? "") || !ID.test(value.station_id ?? "")) {
    throw failure("invalid_response");
  }
  return Object.freeze({
    deviceId: value.device_id,
    stationId: value.station_id,
    permissions: parsePermissions(value.permissions)
  });
}

// The Station's answer about this device's own access request.
function parseAccessRequest(value, expected) {
  if (!value || typeof value !== "object" || value.state !== "waiting_for_approval" ||
      value.device_id !== expected.deviceId || !Number.isSafeInteger(value.removed_at_unix)) {
    throw failure("invalid_response");
  }
  return Object.freeze({
    requested: parsePermissions(value.requested_permissions),
    removedAtUnix: value.removed_at_unix
  });
}

function parseDeviceContext(value, expected) {
  if (!value || typeof value !== "object" ||
      value.authentication !== "device_key_token" ||
      value.station_id !== expected.stationId || value.device_id !== expected.deviceId ||
      value.user_id !== `device:${expected.deviceId}` ||
      !Number.isSafeInteger(value.expires_at_unix)) {
    throw failure("invalid_context");
  }
  let permissions;
  try { permissions = parsePermissions(value.permissions); } catch { throw failure("invalid_context"); }
  return Object.freeze({
    authentication: value.authentication,
    station_id: value.station_id,
    device_id: value.device_id,
    user_id: value.user_id,
    permissions,
    expires_at_unix: value.expires_at_unix
  });
}

// Station account_grants.rs valid_account_id: 1-128 of [A-Za-z0-9._+@-].
export function validAccountId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._+@-]{1,128}$/.test(value);
}

// Authenticated Station client for a paired device. Exposes the same
// read-only methods as the laboratory adapter (link, linkAttempts,
// messageEvidenceByMessageId), so the Station view can use either, plus
// outboundQueueSummary for the status bar's Queued count.
export function createDeviceClient({ origin, stationId, deviceId, privateKey,
  fetchImpl = globalThis.fetch, subtle = globalThis.crypto.subtle,
  nowUnix = () => Math.floor(Date.now() / 1000) } = {}) {
  if (typeof origin !== "string" || !origin.startsWith("https://") ||
      !ID.test(stationId ?? "") || !ID.test(deviceId ?? "") || !privateKey) {
    throw failure("invalid_configuration");
  }
  const expected = { stationId, deviceId };
  const devicePath = `/api/v1/devices/${encodeURIComponent(deviceId)}`;
  let token = null;
  let tokenExpires = 0;
  let pendingToken = null;

  async function obtainToken() {
    const challengeResponse = await request(fetchImpl, origin, `${devicePath}/challenge`, { method: "POST" });
    if (!challengeResponse.ok) throw statusFailure(challengeResponse.status);
    const challengeHex = String(challengeResponse.value?.challenge ?? "").toLowerCase();
    if (!HEX64.test(challengeHex)) throw failure("invalid_response");
    const challenge = unhex(challengeHex);
    const signature = new Uint8Array(
      await subtle.sign({ name: "Ed25519" }, privateKey, tokenMessage(stationId, deviceId, challenge))
    );
    const tokenResponse = await request(fetchImpl, origin, `${devicePath}/token`, {
      method: "POST", body: { challenge: challengeHex, signature: hex(signature) }
    });
    if (!tokenResponse.ok) throw statusFailure(tokenResponse.status);
    const value = tokenResponse.value;
    const accessToken = String(value?.access_token ?? "").toLowerCase();
    if (!HEX64.test(accessToken) || value.token_type !== "Bearer" ||
        !Number.isSafeInteger(value.expires_at_unix)) {
      throw failure("invalid_response");
    }
    token = accessToken;
    tokenExpires = value.expires_at_unix;
  }

  async function currentToken() {
    if (token && tokenExpires - TOKEN_REFRESH_MARGIN_S > nowUnix()) return token;
    // One login at a time: parallel reads share the same challenge round trip.
    pendingToken ??= obtainToken().finally(() => { pendingToken = null; });
    await pendingToken;
    return token;
  }

  // One call with this device's token. `refused` names the failures that mean
  // something of their own on this route, by status and the Station's code.
  async function authed(path, { method, body, timeoutMs, refused } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await request(fetchImpl, origin, path, { method, body, timeoutMs, token: await currentToken() });
      // A Station restart drops all tokens; re-prove possession once.
      if (response.status === 401 && attempt === 0) { token = null; continue; }
      // The Station has just taken this device's key and still refuses the
      // read: the device waits for an admin's approval. A removed or revoked
      // device fails in currentToken() instead, as "unauthorized".
      if (response.status === 401) throw failure("waiting_for_approval");
      if (!response.ok) throw refused?.(response) ?? statusFailure(response.status);
      if (response.value === null) throw failure("invalid_response");
      return response.value;
    }
    throw failure("unauthorized");
  }
  const authedGet = (path) => authed(path);

  // This device's own access request. Returns null once the device no longer
  // waits, which means approved: a refused, withdrawn or expired device can't
  // log in, so it fails in currentToken() as "unauthorized".
  async function ownRequest(method, body) {
    const send = (bearer) => request(fetchImpl, origin, "/api/v1/pairing/request", { method, body, token: bearer });
    const before = token;
    const used = await currentToken();
    let response = await send(used);
    // A token from before this call may be stale, so the key is proved again,
    // once. One made for this call is not, and an approved device always gets
    // this 401 (#362).
    if (response.status === 401 && used === before) {
      if (token === used) token = null;
      response = await send(await currentToken());
    }
    if (response.status === 401) return null;
    if (!response.ok) throw statusFailure(response.status);
    return response.value ?? {};
  }

  async function readRequest(method, body) {
    const value = await ownRequest(method, body);
    return value === null ? null : parseAccessRequest(value, expected);
  }

  async function readStatus(path, parse, options) {
    const value = await authed(path, options);
    try { return parse(value); } catch { throw failure("invalid_response"); }
  }

  const accountPath = (accountId) => `/api/v1/accounts/${encodeURIComponent(accountId)}`;

  // Approves or declines one waiting message. 409: it is no longer in a state
  // that allows this (approved, downloading or declined meanwhile).
  function decide(accountId, fingerprint, decision) {
    if (!validAccountId(accountId) || !FINGERPRINT.test(fingerprint ?? "")) {
      return Promise.reject(failure("invalid_argument"));
    }
    return readStatus(`${accountPath(accountId)}/approvals/${fingerprint}/${decision}`,
      (value) => parseApprovalItem(value, accountId, fingerprint),
      { method: "POST", refused: ({ status }) => (status === 409 ? failure("already_changed") : null) });
  }

  return Object.freeze({
    context: async () => parseDeviceContext(await authedGet("/api/v1/auth/context"), expected),
    // While this device waits for approval: { requested, removedAtUnix }.
    // Null once it is approved.
    accessRequest: () => readRequest("GET"),
    // Names or changes the access to ask for. It grants nothing by itself.
    requestAccess: (permissions) => {
      if (!Array.isArray(permissions) || !permissions.every((p) => REQUESTABLE_PERMISSIONS.includes(p))) {
        return Promise.reject(failure("invalid_argument"));
      }
      return readRequest("PUT", { permissions });
    },
    // Withdraws a waiting pairing: the Station removes this device. False
    // when it is approved already, and then nothing changed.
    withdrawPairing: async () => {
      if (await ownRequest("DELETE") === null) return false;
      token = null;
      return true;
    },
    // Needs station_status_read.
    link: () => readStatus("/api/v1/link", parseLinkSummary),
    // Needs station_status_read. Queued, not sent: no delivery claim.
    outboundQueueSummary: () => readStatus("/api/v1/link/outbound-queue/summary", parseOutboundQueueSummary),
    linkAttempts: ({ remoteSystem, limit } = {}) => {
      const query = new URLSearchParams();
      if (remoteSystem !== undefined) {
        if (typeof remoteSystem !== "string" || !remoteSystem || remoteSystem.length > 512) {
          return Promise.reject(failure("invalid_argument"));
        }
        query.set("remote_system", remoteSystem);
      }
      if (limit !== undefined) {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
          return Promise.reject(failure("invalid_argument"));
        }
        query.set("limit", String(limit));
      }
      const suffix = query.toString() ? `?${query}` : "";
      return readStatus(`/api/v1/link/attempts${suffix}`, parseAttempts);
    },
    // Needs outbound_evidence_read: VESSEL-WIDE. Operator/diagnostic only;
    // never render inside one user's account-scoped Sent view (AGENTS.md).
    messageEvidenceByMessageId: (messageId) => {
      if (typeof messageId !== "string" || !messageId || messageId.length > 998 ||
          /[\u0000-\u001f\u007f]/.test(messageId)) {
        return Promise.reject(failure("invalid_argument"));
      }
      return readStatus(
        `/api/v1/messages/evidence?message_id=${encodeURIComponent(messageId)}`,
        parseEvidenceTrail
      );
    },
    // Needs the account grant's sent_evidence_read. Only this account's own
    // messages (bound at SMTP AUTH submission); a response naming another
    // account is rejected. 403 when this device has no such grant.
    accountSent: (accountId, { limit } = {}) => {
      if (!validAccountId(accountId)) return Promise.reject(failure("invalid_argument"));
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > ACCOUNT_SENT_MAX)) {
        return Promise.reject(failure("invalid_argument"));
      }
      const suffix = limit === undefined ? "" : `?limit=${limit}`;
      return readStatus(`${accountPath(accountId)}/sent${suffix}`,
        (value) => parseAccountSent(value, accountId));
    },
    // The mail accounts this device is signed in to on the Station (ADR-013
    // section 4), as [{ accountId, permissions }].
    accountGrants: () => readStatus("/api/v1/devices/self/accounts", parseAccountGrants),
    // Signs this device in to one account with that account's own mail
    // password. The Station checks it once against its mail store and doesn't
    // keep it; nothing here keeps it either.
    signInAccount: async (accountId, password) => {
      if (!validAccountId(accountId) || typeof password !== "string" || !password) {
        throw failure("invalid_argument");
      }
      const value = await authed("/api/v1/devices/self/accounts", {
        method: "POST", body: { account: accountId, password }, timeoutMs: SIGN_IN_TIMEOUT_MS,
        refused: ({ status, value: answer }) => {
          if (status === 403 && answer?.error === "account_credential_rejected") return failure("credential_rejected");
          if (status === 409) return failure("account_departed");
          if (status === 503 && answer?.error === "account_verification_not_configured") {
            return failure("sign_in_not_configured");
          }
          return null;
        }
      });
      if (value.account_id !== accountId) throw failure("invalid_response");
    },
    signOutAccount: async (accountId) => {
      if (!validAccountId(accountId)) throw failure("invalid_argument");
      await authed(`/api/v1/devices/self/accounts/${encodeURIComponent(accountId)}`, { method: "DELETE" });
    },
    // Needs the account grant's retrieval_plan_read: this account's incoming
    // mail that the Station was told about and holds for a decision, in every
    // state (Station docs/DELIVERY_APPROVAL_API.md).
    accountApprovals: (accountId) => {
      if (!validAccountId(accountId)) return Promise.reject(failure("invalid_argument"));
      return readStatus(`${accountPath(accountId)}/approvals?state=all`, (value) => parseApprovals(value, accountId));
    },
    // Need retrieval_plan_write. Each gives the message as it is afterwards.
    approveMessage: (accountId, fingerprint) => decide(accountId, fingerprint, "approve"),
    declineMessage: (accountId, fingerprint) => decide(accountId, fingerprint, "reject"),
    forgetToken: () => { token = null; tokenExpires = 0; }
  });
}

// Validates a stored pairing record (browser.storage.local) before use.
export function parseStoredPairing(value) {
  if (!value || typeof value !== "object") return null;
  try {
    const address = parseStationAddress(value.origin, { storedOrigin: true });
    if (address.origin !== value.origin || !ID.test(value.stationId ?? "") ||
        !ID.test(value.deviceId ?? "") || normalizeCaFingerprint(value.caSha256) !== value.caSha256 ||
        !validDeviceLabel(value.label) || !Number.isSafeInteger(value.pairedAtUnix) ||
        (value.caPreviousTrust !== undefined &&
          !(Number.isInteger(value.caPreviousTrust) && value.caPreviousTrust >= 0 && value.caPreviousTrust <= 3)) ||
        (value.caPreexisting !== undefined && value.caPreexisting !== true) ||
        (value.waitingUntilUnix !== undefined && !Number.isSafeInteger(value.waitingUntilUnix))) {
      return null;
    }
    return Object.freeze({
      origin: value.origin, host: address.host, port: address.port,
      permissionPattern: address.permissionPattern,
      stationId: value.stationId, deviceId: value.deviceId, caSha256: value.caSha256,
      label: value.label, pairedAtUnix: value.pairedAtUnix,
      ...(value.caPreviousTrust !== undefined ? { caPreviousTrust: value.caPreviousTrust } : {}),
      ...(value.caPreexisting === true ? { caPreexisting: true } : {}),
      // Set while the device waits for approval: when the Station gives up.
      ...(value.waitingUntilUnix !== undefined ? { waitingUntilUnix: value.waitingUntilUnix } : {})
    });
  } catch {
    return null;
  }
}
