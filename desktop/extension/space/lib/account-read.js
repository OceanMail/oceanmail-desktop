// One account's own read from the paired Station, for the two account-scoped
// pages (Sent status and Available): find the client, read, and name why it
// did not work. Nothing here decides access; the Station does.
//
// The Station keys an account by its login (`account.login`, the incoming
// server username), never by its address.

import { own } from "./own-key.js";

const PROBLEM = Object.freeze({
  not_paired: "This computer is not paired with a Station. Pair it on the Station page first.",
  no_login: "This page was opened without the account's login, so the Station cannot be asked about it.",
  invalid_argument: "This account's login is not one the Station can look up.",
  waiting_for_approval: "This computer waits for a Station admin's approval. Nothing about this account can be read until then.",
  unauthorized: "The Station refused this computer (401). Pair it again from the Station page.",
  not_signed_in: "This computer is paired, but this mail account is not signed in to the Station yet.",
  not_allowed: "This account is signed in, but the Station does not let this computer read personal mail information. A Station admin can allow it for this computer.",
  connection_failed: "The Station is not answering.",
  rate_limited: "The Station refused for now because of too many requests. Try again in a few minutes.",
  error: "The Station answered with an error."
});

/** The sentence for a problem code; one it does not know reads as an error. */
export function accountProblemText(code) {
  return own(PROBLEM, code, PROBLEM.error);
}

/**
 * @param {object} account - { login }
 * @param {object} options
 * @param {() => Promise<object|null>} options.getClient - the paired device client
 * @param {string} options.permission - the account permission the read needs
 * @param {(client: object, login: string) => Promise<object>} options.read
 * @returns {Promise<{ client: object|null, value?: object, problem?: string }>}
 *   `value` when the read worked and is this account's, else `problem`.
 */
export async function readAccount(account, { getClient, permission, read }) {
  let client = null;
  try { client = await getClient(); } catch { client = null; }
  if (!client) return { client: null, problem: "not_paired" };
  const login = typeof account?.login === "string" && account.login ? account.login : null;
  if (!login) return { client, problem: "no_login" };
  try {
    const value = await read(client, login);
    // The client rejects another account's answer already; checked again here
    // so none can reach a page.
    return value && value.account_id === login ? { client, value } : { client, problem: "error" };
  } catch (err) {
    if (err?.code === "forbidden") return { client, problem: await whyForbidden(client, login, permission) };
    return { client, problem: Object.hasOwn(PROBLEM, err?.code ?? "") ? err.code : "error" };
  }
}

// The Station's 403 doesn't say which of its two conditions failed: this
// account's sign-in on this computer, or what the admin allowed it.
async function whyForbidden(client, login, permission) {
  try {
    const grant = (await client.accountGrants()).find((g) => g.accountId === login);
    return grant?.permissions.includes(permission) ? "not_allowed" : "not_signed_in";
  } catch {
    return "not_signed_in";
  }
}
