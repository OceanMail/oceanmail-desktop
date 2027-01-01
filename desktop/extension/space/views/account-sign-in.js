// Signs one mail account of this computer in to the paired Station (ADR-013
// section 4). The Station shows an account's own mail information to this
// computer only after the account's mail password is given once.
//
// The user types the password here. It goes to the paired Station over the
// pairing's pinned TLS connection and nowhere else: it is not stored, not
// logged and not taken from Thunderbird's saved passwords, and the field is
// emptied as soon as it is sent.

import { own } from "../lib/own-key.js";
import { ACCOUNTS_CHANGED_KEY } from "../../station/device-store.js";

const ERROR_TEXT = Object.freeze({
  credential_rejected: "The Station did not accept that password for this account.",
  rate_limited: "Too many wrong passwords. Wait 10 minutes, then try again.",
  account_departed: "This account has left this Station, so it cannot be signed in.",
  sign_in_not_configured: "This Station is not set up to check mail passwords, so no account can be signed in. Ask the Station admin.",
  waiting_for_approval: "This computer still waits for a Station admin's approval.",
  unauthorized: "The Station refused this computer. Pair it again from the Station page.",
  connection_failed: "The Station is not answering. The account is not known to be signed in; try again.",
  unavailable: "The Station could not check the password now. Try again later."
});

export function signInErrorText(err) {
  return own(ERROR_TEXT, err?.code, "The account was not signed in.");
}

/** Tells the background page that an account was signed in or out. */
export function announceAccountsChanged(storage = globalThis.browser?.storage?.local) {
  try {
    Promise.resolve(storage?.set({ [ACCOUNTS_CHANGED_KEY]: Date.now() })).catch(() => {});
  } catch {
    // The column then follows at its next minute.
  }
}

/**
 * @param {{ email: string, login: string }} account
 * @param {{ client: object, onSignedIn: () => void, isLive?: () => boolean }} options
 * @returns {HTMLElement} a card with the sign-in form
 */
export function buildAccountSignIn(account, { client, onSignedIn, isLive = () => true }) {
  const card = el("div", "card");
  card.appendChild(el("h2", "", "Sign in to the Station"));
  card.appendChild(el("p", "", `Enter the mail password of ${account.email} once. The Station checks it and then ` +
    "shows this computer what belongs to this account. Only this computer gets access."));
  const form = el("form", "station-check");
  const label = el("label", "", "Mail password");
  const password = el("input");
  password.setAttribute("type", "password");
  password.setAttribute("autocomplete", "off");
  label.appendChild(password);
  const button = el("button", "btn btn-primary", "Sign in");
  button.setAttribute("type", "submit");
  form.appendChild(label);
  form.appendChild(button);
  card.appendChild(form);
  const status = el("p", "gap-note");
  status.setAttribute("role", "status");
  card.appendChild(status);
  card.appendChild(el("p", "gap-note",
    "The password goes only to your Station, over the encrypted pairing connection. Neither OceanMail nor the Station stores it for this."));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!isLive() || button.disabled) return;
    const typed = password.value;
    if (!typed) {
      status.textContent = "Enter the mail password first.";
      return;
    }
    password.value = "";
    button.disabled = true;
    status.textContent = "Checking with the Station…";
    try {
      await client.signInAccount(account.login, typed);
    } catch (err) {
      if (!isLive()) return;
      status.textContent = signInErrorText(err);
      button.disabled = false;
      return;
    }
    announceAccountsChanged();
    if (isLive()) onSignedIn();
  });
  return card;
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
