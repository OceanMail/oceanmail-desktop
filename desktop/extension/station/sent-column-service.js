// Desktop #245: the Station read behind the native "OceanMail Status" Sent
// column (#221, #237), apart from the background page so it can be tested
// on its own. background.js only wires it: the client getter, the account
// logins, the timer, the pairing-change listener and the folder sync.
//
// - Each refresh reads every OceanMail login's own Sent list
//   (client.accountSent(login), GET /api/v1/accounts/{login}/sent) and keeps
//   sentColumnStatusForAccount()'s result per login.
// - An account whose read fails, or every account when there is no client,
//   gets no entry, so its column says the status is unavailable: never an
//   older read or a guess. One the Station refuses (403) says where to sign
//   it in instead, the same for every message.
// - Refreshes can overlap (start, the timer, a pairing change). Only the
//   newest one sets the status; an older one that finishes last is dropped.
// - onChange runs only when the column's text changed.
// - Why an account got no entry is kept per login (#250): "no_client",
//   "other_account", or the device client's failure code ("forbidden",
//   "unauthorized", "connection_failed", "invalid_response", ...), else
//   "other". onReasonChange is told only when an account's reason changes,
//   with null once it reads again, so the log is not repeated every minute.

import { ACCOUNT_SENT_MAX } from "./status-parse.js";
import { SENT_COLUMN_NOT_SIGNED_IN, SENT_COLUMN_UNLISTED_KEY, sentColumnStatusForAccount } from "./sent-column.js";

/**
 * @param {object} deps
 * @param {() => Promise<{accountSent: Function}|null>} deps.getClient
 * @param {() => string[]} deps.getLogins - OceanMail account logins
 * @param {() => boolean} deps.hasAccounts - false until the accounts exist
 * @param {(status: object) => unknown} [deps.onChange]
 * @param {(login: string, reason: string|null, previous: string|null) => void} [deps.onReasonChange]
 */
export function createSentColumnService({ getClient, getLogins, hasAccounts, onChange, onReasonChange }) {
  let current = {};
  let generation = 0;
  let reasons = {};

  function commitReasons(next) {
    const logins = new Set([...Object.keys(reasons), ...Object.keys(next)]);
    for (const login of logins) {
      const before = reasons[login] ?? null;
      const after = next[login] ?? null;
      if (before !== after && onReasonChange) {
        try {
          onReasonChange(login, after, before);
        } catch {
          // A logging failure never changes what the column shows.
        }
      }
    }
    reasons = next;
  }

  /**
   * One read. Returns login to Message-ID key to text, or null when a newer
   * read started meanwhile (this one is dropped).
   * @param {{getClient?: Function}} [options] - a getter for this read only
   */
  async function read({ getClient: getter = getClient } = {}) {
    const mine = ++generation;
    const next = {};
    const nextReasons = {};
    let client = null;
    try {
      client = hasAccounts() ? await getter() : null;
    } catch {
      client = null;
    }
    const logins = hasAccounts() ? getLogins() : [];
    if (client && typeof client.accountSent === "function") {
      for (const login of logins) {
        try {
          const status = sentColumnStatusForAccount(await client.accountSent(login, { limit: ACCOUNT_SENT_MAX }), login);
          if (status) next[login] = status;
          else nextReasons[login] = "other_account";
        } catch (err) {
          // Refused, unreachable or invalid: this account shows "unavailable".
          nextReasons[login] = failureReason(err);
          if (nextReasons[login] === "forbidden") next[login] = { [SENT_COLUMN_UNLISTED_KEY]: SENT_COLUMN_NOT_SIGNED_IN };
        }
      }
    } else {
      for (const login of logins) nextReasons[login] = "no_client";
    }
    if (mine !== generation) return null;
    current = next;
    commitReasons(nextReasons);
    return next;
  }

  /** read(), then onChange when the text changed. */
  async function refresh(options) {
    const before = JSON.stringify(current);
    let next;
    try {
      next = await read(options);
    } catch {
      current = {};
      next = {};
    }
    if (next && JSON.stringify(next) !== before && onChange) {
      await onChange(next);
    }
    return next;
  }

  return { read, refresh, current: () => current, reasons: () => ({ ...reasons }) };
}

/** A device-client failure code, or "other": never the error's message. */
export function failureReason(err) {
  const code = err && typeof err.code === "string" ? err.code : "";
  return /^[a-z][a-z_]{0,40}$/.test(code) ? code : "other";
}

/**
 * Keeps one paired client per stored pairing, so its short-lived token is
 * reused. restore() is the pairing service's: {record, client} or no client.
 * @param {() => Promise<{record?: object, client?: object}|null>} restore
 * @returns {() => Promise<object|null>}
 */
export function createCachedPairedClient(restore) {
  let client = null;
  let key = null;
  return async () => {
    const restored = await restore();
    if (!restored?.client) {
      client = null;
      key = null;
      return null;
    }
    const nextKey = JSON.stringify(restored.record);
    if (nextKey !== key) {
      client = restored.client;
      key = nextKey;
    }
    return client;
  };
}
