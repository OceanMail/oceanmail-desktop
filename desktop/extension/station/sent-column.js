// Desktop #221: what the native "OceanMail Status" Sent-list column shows
// for a message, built from the Station's per-account Sent read
// (GET /api/v1/accounts/{account_id}/sent, parsed by status-parse.js
// parseAccountSent; desktop #82).
//
// - Matching is by Message-ID only. Subject, time and recipients are never
//   used: the Station sends none of them here, and a guess could show
//   another message's status.
// - The words are the Sent status page's (outbound-status-model.js): at most
//   "In Transit", never "Sent" or "Delivered".
// - Only an account's own Sent read is used, never the vessel-wide
//   evidence routes.
//
// The privileged experiment (experiment/mail-folders.js) cannot import this
// module, so the background passes it the plain result of
// sentColumnStatusForAccount() and the experiment only looks keys up.

import { outboundColumnText } from "../space/models/outbound-status-model.js";
import { ACCOUNT_SENT_MAX } from "./status-parse.js";

// Shown when there is no usable Station read for the account: not paired,
// refused (401/403), unreachable, or a response that failed validation.
export const SENT_COLUMN_UNAVAILABLE = "Status unavailable — no Station message correlation";
// Shown when the account's read worked but lists no message with this
// Message-ID. Different from "unavailable": the Station answered.
export const SENT_COLUMN_NOT_REPORTED = "Not reported by the Station";

// Shown instead of "not reported" when the account's read came back full
// (ACCOUNT_SENT_MAX messages, newest first): the list may be incomplete, so
// a message missing from it was not checked (#269). It says nothing about
// why the message is missing (older, sent since the read, or never bound).
export const SENT_COLUMN_NOT_CHECKED = `Not checked — the Station lists only its newest ${ACCOUNT_SENT_MAX} messages`;

// Shown when the account's read lists this Message-ID more than once with
// different states (#280). The Station did report it, so it is neither "not
// reported" nor "not checked"; no one state is picked. The Sent status page
// shows every row.
export const SENT_COLUMN_CONFLICTING = "Station records disagree — see Sent status";

// Shown for every message of an account whose read the Station refused (403):
// the account is not signed in there, or not allowed to this computer. The
// Sent status page says which, and has the sign-in form.
export const SENT_COLUMN_NOT_SIGNED_IN = "No access at the Station — see Sent status";

// Key of the text for a message the list leaves out. It is never a
// Message-ID key: messageIdKey() returns null, never "", for an empty id.
export const SENT_COLUMN_UNLISTED_KEY = "";

/**
 * A Message-ID as a lookup key: surrounding whitespace and one pair of angle
 * brackets removed (Thunderbird stores it without them, a Station row may
 * carry them). Nothing else is changed, so two different ids never match.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function messageIdKey(value) {
  if (typeof value !== "string") return null;
  let id = value.trim();
  if (id.startsWith("<") && id.endsWith(">")) id = id.slice(1, -1).trim();
  return id && !/[\s<>]/.test(id) ? id : null;
}

/**
 * @param {{account_id: string, messages: object[]}} sent - parseAccountSent()
 *   output for one account
 * @param {string} login - the account login the read was made for
 * @returns {Object<string, string>|null} Message-ID key to column text, or
 *   null when the read is not this account's (nothing is shown from it).
 *   A Message-ID listed twice with different wording reads
 *   SENT_COLUMN_CONFLICTING, so an ambiguous row never picks one (#280). When the read is full, the map also has
 *   SENT_COLUMN_UNLISTED_KEY with SENT_COLUMN_NOT_CHECKED for every message
 *   it does not list (#269).
 */
export function sentColumnStatusForAccount(sent, login) {
  if (!sent || typeof login !== "string" || !login || sent.account_id !== login) return null;
  const byId = {};
  const conflicting = new Set();
  for (const message of sent.messages || []) {
    const key = messageIdKey(message?.message_id);
    if (!key) continue;
    const text = outboundColumnText(message);
    if (Object.hasOwn(byId, key) && byId[key] !== text) conflicting.add(key);
    byId[key] = text;
  }
  for (const key of conflicting) byId[key] = SENT_COLUMN_CONFLICTING;
  if ((sent.messages || []).length >= ACCOUNT_SENT_MAX) byId[SENT_COLUMN_UNLISTED_KEY] = SENT_COLUMN_NOT_CHECKED;
  return byId;
}

/**
 * The column text for one message (the experiment does the same lookup).
 *
 * @param {Object<string, string>|null|undefined} accountStatus - from
 *   sentColumnStatusForAccount(), or nothing when the read failed
 * @param {string} messageId - msgHdr.messageId
 * @returns {string}
 */
export function sentColumnText(accountStatus, messageId) {
  if (!accountStatus || typeof accountStatus !== "object") return SENT_COLUMN_UNAVAILABLE;
  const key = messageIdKey(messageId);
  return (key && Object.hasOwn(accountStatus, key) && accountStatus[key]) ||
    (Object.hasOwn(accountStatus, SENT_COLUMN_UNLISTED_KEY) && accountStatus[SENT_COLUMN_UNLISTED_KEY]) ||
    SENT_COLUMN_NOT_REPORTED;
}
