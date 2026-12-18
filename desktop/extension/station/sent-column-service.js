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
//   older read or a guess.
// - Refreshes can overlap (start, the timer, a pairing change). Only the
//   newest one sets the status; an older one that finishes last is dropped.
// - onChange runs only when the column's text changed.

import { sentColumnStatusForAccount } from "./sent-column.js";

/**
 * @param {object} deps
 * @param {() => Promise<{accountSent: Function}|null>} deps.getClient
 * @param {() => string[]} deps.getLogins - OceanMail account logins
 * @param {() => boolean} deps.hasAccounts - false until the accounts exist
 * @param {(status: object) => unknown} [deps.onChange]
 */
export function createSentColumnService({ getClient, getLogins, hasAccounts, onChange }) {
  let current = {};
  let generation = 0;

  /**
   * One read. Returns login to Message-ID key to text, or null when a newer
   * read started meanwhile (this one is dropped).
   * @param {{getClient?: Function}} [options] - a getter for this read only
   */
  async function read({ getClient: getter = getClient } = {}) {
    const mine = ++generation;
    const next = {};
    let client = null;
    try {
      client = hasAccounts() ? await getter() : null;
    } catch {
      client = null;
    }
    if (client && typeof client.accountSent === "function") {
      for (const login of getLogins()) {
        try {
          const status = sentColumnStatusForAccount(await client.accountSent(login), login);
          if (status) next[login] = status;
        } catch {
          // Refused, unreachable or invalid: this account shows "unavailable".
        }
      }
    }
    if (mine !== generation) return null;
    current = next;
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

  return { read, refresh, current: () => current };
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
