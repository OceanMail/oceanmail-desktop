// Explicit Phase 4J laboratory adapter. Not production enrollment or a private
// Available API. Credentials stay in this in-memory closure, never browser storage.
import { parseAttempts, parseEvidenceTrail, parseLinkSummary } from "./status-parse.js";

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
// URL parsers normalize dot-only path segments, even when encodeURIComponent
// is used. Never let an account-scoped read target the broader context route.
const validAccountId = (id) => typeof id === "string" && ID.test(id) && id !== "." && id !== "..";
const ROLES = new Set(["owner_captain", "admin", "operator", "user"]);
const STATION_PERMISSIONS = new Set([
  "auth_context_read", "station_status_read", "outbound_evidence_read", "station_admin"
]);
const ACCOUNT_PERMISSIONS = new Set([
  "context_read", "available_read", "retrieval_plan_read", "retrieval_plan_write", "accounting_read"
]);

// The packaged extension does not hold loopback access (#111): it is an
// optional host permission, granted only when a developer opts in to this
// laboratory adapter. Match patterns carry no port, so this covers every
// loopback port; that is why it is optional rather than always granted (#20).
export const LOOPBACK_PERMISSION = Object.freeze({ origins: Object.freeze(["http://127.0.0.1/*"]) });

// The WebExtension permissions API in an extension page, or null outside one
// (Node lab scripts and tests), where no host permission applies.
function defaultPermissions() {
  const api = globalThis.messenger ?? globalThis.browser;
  return api && api.permissions ? api.permissions : null;
}

function failure(code) {
  const error = new Error(`Laboratory Station authentication: ${code}`);
  error.code = code;
  return error;
}

function permissions(value, allowed) {
  return Array.isArray(value) && new Set(value).size === value.length &&
    value.every((permission) => allowed.has(permission));
}

function parseContext(value, expected, accountId) {
  if (!value || typeof value !== "object" ||
      value.authentication !== "laboratory_runtime_bearer" ||
      value.station_id !== expected.stationId || value.user_id !== expected.userId ||
      value.device_id !== expected.deviceId || !ROLES.has(value.role) ||
      typeof value.device_trusted !== "boolean" ||
      !Number.isSafeInteger(value.expires_at_unix) || value.expires_at_unix <= Date.now() / 1000 ||
      !permissions(value.permissions, STATION_PERMISSIONS) || !Array.isArray(value.account_grants)) {
    throw failure("invalid_context");
  }
  const seen = new Set();
  const grants = value.account_grants.map((grant) => {
    if (!grant || !validAccountId(grant.account_id) ||
        seen.has(grant.account_id) || !permissions(grant.permissions, ACCOUNT_PERMISSIONS)) {
      throw failure("invalid_context");
    }
    seen.add(grant.account_id);
    return Object.freeze({ account_id: grant.account_id, permissions: Object.freeze([...grant.permissions]) });
  });
  if (accountId !== undefined &&
      (grants.length !== 1 || grants[0].account_id !== accountId || !grants[0].permissions.includes("context_read"))) {
    throw failure("invalid_context");
  }
  if (accountId === undefined && !value.permissions.includes("auth_context_read")) {
    throw failure("invalid_context");
  }
  // Allowlisted output: no arbitrary response properties (including a mistakenly
  // echoed credential) escape the adapter. This is validation, not authorization.
  return Object.freeze({
    station_id: value.station_id, user_id: value.user_id, role: value.role,
    permissions: Object.freeze([...value.permissions]), device_id: value.device_id,
    device_trusted: value.device_trusted, account_grants: Object.freeze(grants),
    expires_at_unix: value.expires_at_unix, authentication: value.authentication
  });
}

// Asks for the loopback permission. Call it directly from the developer's
// click: a permission prompt needs the user's gesture, so request() is started
// before anything asynchronous happens. Resolves when granted; rejects with
// `loopback_permission_refused` when the developer declines, and with
// `loopback_permission_unavailable` when there is no permissions API or the
// request itself fails (for example, outside a user gesture).
export function requestLoopbackPermission(permissionsApi = defaultPermissions()) {
  if (!permissionsApi || typeof permissionsApi.request !== "function") {
    return Promise.reject(failure("loopback_permission_unavailable"));
  }
  let pending;
  try {
    pending = Promise.resolve(permissionsApi.request({ origins: [...LOOPBACK_PERMISSION.origins] }));
  } catch {
    return Promise.reject(failure("loopback_permission_unavailable"));
  }
  return pending.then(
    (granted) => { if (granted !== true) throw failure("loopback_permission_refused"); },
    () => { throw failure("loopback_permission_unavailable"); }
  );
}

// `permissions` defaults to the extension's permissions API. When there is
// one, every read first checks that the loopback permission is granted and
// fails with `loopback_permission_required` instead of calling fetch, so a
// missing or revoked grant reads as that, not as a Station that is down.
export function createLabAuthClient({
  laboratoryOnly, baseUrl, token, stationId, userId, deviceId, permissions = defaultPermissions()
} = {}) {
  let url;
  try { url = new URL(baseUrl); } catch { throw failure("invalid_configuration"); }
  if (laboratoryOnly !== true || url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash ||
      typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token) ||
      ![stationId, userId, deviceId].every((id) => typeof id === "string" && ID.test(id))) {
    throw failure("invalid_configuration");
  }
  const origin = url.origin;
  const expected = { stationId, userId, deviceId };

  async function read(path, accountId) {
    let value;
    try { value = await fetchJson(path); } catch (err) {
      // Context routes keep their original error vocabulary.
      if (err.code === "invalid_response") throw failure("invalid_context");
      if (err.code === "not_found") throw failure("unavailable");
      throw err;
    }
    return parseContext(value, expected, accountId);
  }

  // Read-only status/evidence routes (Station docs/STATION_STATUS_API.md).
  async function readStatus(path, parse) {
    const value = await fetchJson(path);
    try { return parse(value); } catch { throw failure("invalid_response"); }
  }

  async function ensureLoopbackPermission() {
    if (!permissions) return;
    let granted = false;
    try {
      granted = await permissions.contains({ origins: [...LOOPBACK_PERMISSION.origins] });
    } catch {
      granted = false;
    }
    if (granted !== true) throw failure("loopback_permission_required");
  }

  async function fetchJson(path) {
    await ensureLoopbackPermission();
    let response;
    try {
      response = await fetch(`${origin}${path}`, {
        method: "GET", headers: { Authorization: `Bearer ${token}` },
        cache: "no-store", credentials: "omit", redirect: "error",
        referrerPolicy: "no-referrer", signal: AbortSignal.timeout(5000)
      });
    } catch {
      // Raw network errors can embed URLs/headers. Never propagate them.
      throw failure("connection_failed");
    }
    if (response.status === 401) throw failure("unauthorized");
    if (response.status === 403) throw failure("forbidden");
    if (response.status === 404) throw failure("not_found");
    if (!response.ok) throw failure("unavailable");
    try { return await response.json(); } catch { throw failure("invalid_response"); }
  }

  return Object.freeze({
    // For the developer's opt-in click; see requestLoopbackPermission().
    requestLoopbackPermission: () => requestLoopbackPermission(permissions),
    context: () => read("/api/v1/auth/context"),
    accountContext: (accountId) => {
      if (!validAccountId(accountId)) {
        return Promise.reject(failure("invalid_account_id"));
      }
      return read(`/api/v1/accounts/${encodeURIComponent(accountId)}/auth/context`, accountId);
    },
    // Needs station_status_read.
    link: () => readStatus("/api/v1/link", parseLinkSummary),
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
    // Needs outbound_evidence_read: VESSEL-WIDE. Never render inside one
    // user's account-scoped Sent view (AGENTS.md); operator/diagnostic only
    // until an account-scoped route exists (project ADR-013, proposed).
    messageEvidenceByMessageId: (messageId) => {
      if (typeof messageId !== "string" || !messageId || messageId.length > 998 ||
          /[\u0000-\u001f\u007f]/.test(messageId)) {
        return Promise.reject(failure("invalid_argument"));
      }
      return readStatus(
        `/api/v1/messages/evidence?message_id=${encodeURIComponent(messageId)}`,
        parseEvidenceTrail
      );
    }
  });
}
