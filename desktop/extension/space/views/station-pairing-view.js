// "Pair with your Station" card on the Station page (project ADR-013 §2).
//
// Inputs are exactly what ADR-013 and Station docs/DEVICE_PAIRING.md give a
// crew member: the Station's address on the boat network, the one-time
// pairing code and the CA fingerprint the Station shows together, plus a
// name for this computer that the admin will see. A newly paired computer
// has no permissions until an admin grants them on the Station; this card
// says so instead of implying access.
//
// Built with DOM nodes and textContent only (no HTML string templates), so
// nothing the Station or the user supplies is ever parsed as markup.

import { claimContainer, whileLive } from "../lib/mount-guard.js";

const ERROR_TEXT = {
  invalid_address: "Enter the Station address with its port, for example 192.168.4.1:8443.",
  invalid_code: "The pairing code is 10 letters and digits, shown as XXXXX-XXXXX.",
  invalid_fingerprint: "The fingerprint is 64 hexadecimal characters, as the Station shows it.",
  invalid_label: "Enter a name for this computer (up to 64 characters).",
  permission_denied: "OceanMail needs your permission to connect to that Station address.",
  connection_failed: "Could not reach a Station TLS listener at that address.",
  ca_mismatch: "The Station presented a different certificate authority than the fingerprint you entered. Nothing was trusted. Check the address and fingerprint.",
  verification_failed: "The Station's certificate does not match this address. Use the name or IP address the Station was configured with.",
  already_paired: "This profile was paired with a Station in another window. Reload this page to see it.",
  pairing_rejected: "The Station refused the code. Codes are single use and expire after 5 minutes; ask for a new one.",
  invalid_request: "The Station refused the request as invalid.",
  rate_limited: "Too many attempts. Wait a few minutes and ask for a new code.",
  unauthorized: "The Station did not accept this computer's key. It may have been revoked; pair again.",
  forbidden: "This computer is paired but has no permission for that yet. An admin grants permissions on the Station.",
  invalid_response: "The Station's answer failed validation; nothing was shown.",
  invalid_context: "The Station's answer failed validation; nothing was shown.",
  unavailable: "The Station is unavailable."
};

const PROBLEM_TEXT = {
  missing_device_key: "This computer's device key is missing, so it cannot sign in. Forget this Station and pair again.",
  ca_not_trusted: "The Station's certificate authority is no longer trusted in this profile. Forget this Station and pair again."
};

// #78: own keys only. A code or problem named like an Object.prototype
// property ("constructor", "toString", "__proto__", ...) must fall back to
// the generic text, not resolve through the prototype to a function.
function ownText(table, key) {
  return typeof key === "string" && Object.hasOwn(table, key) ? table[key] : undefined;
}

export function pairingErrorText(err) {
  const base = ownText(ERROR_TEXT, err && err.code) || "Pairing failed.";
  return err && err.detail ? `${base} (${err.detail})` : base;
}

function el(tag, { className, text, attrs } = {}, children = []) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
  for (const child of children) node.appendChild(child);
  return node;
}

function field(label, input) {
  return el("label", {}, [document.createTextNode(label), input]);
}

function shortFingerprint(hex) {
  return `${hex.slice(0, 16).match(/../g).join(":")}…`;
}

// `service` is a pairing service (station/pairing-service.js). `onClient` is
// called with the authenticated client after pairing or restore, and with
// null after forgetting, so the Station page panels can use it.
// Returns { pairingChanged }: the page calls it when the stored pairing
// changed, and the card then follows a change made in another tab (#328).
export async function mountStationPairing(container, { service, onClient, defaultLabel = "OceanMail Desktop" }) {
  // #297: the card replaces an earlier mount's card in this container, and
  // that mount's buttons do nothing any more.
  const isLive = claimContainer(container);
  const card = el("div", { className: "card pairing-card" });
  container.replaceChildren(card);
  // The pairing the card shows (null: the pairing form), and how many
  // pairing or forgetting actions of this card are running.
  let shown = null;
  let busy = 0;
  let missed = false;
  function done() {
    busy -= 1;
    if (busy || !missed) return;
    missed = false;
    pairingChanged().catch(() => {});
  }
  const samePairing = (a, b) => (a && b ? a.origin === b.origin && a.deviceId === b.deviceId : !a && !b);

  async function showPaired(state) {
    card.replaceChildren();
    const { record, client, problem } = state;
    shown = record;
    card.appendChild(el("div", { className: "card-title-row" }, [
      el("h2", { text: "Station pairing" }),
      el("span", { className: `badge ${client ? "badge-success" : "badge-warning"}`,
        text: client ? "Paired" : "Needs attention" })
    ]));
    const grid = el("div", { className: "field-grid" });
    for (const [label, value] of [["Station", record.stationId], ["Address", record.origin],
      ["This computer", record.label], ["Device id", record.deviceId],
      ["CA fingerprint", shortFingerprint(record.caSha256)],
      ["Paired", new Date(record.pairedAtUnix * 1000).toLocaleString()]]) {
      grid.appendChild(el("div", { className: "field" }, [
        el("span", { className: "field-label", text: label }),
        el("span", { className: "field-value is-mono", text: value })
      ]));
    }
    card.appendChild(grid);
    const status = el("p", { className: "gap-note pairing-status" });
    card.appendChild(status);
    const actions = el("div", { className: "station-check" });
    const checkBtn = el("button", { className: "btn", text: "Check permissions", attrs: { type: "button" } });
    const forgetBtn = el("button", { className: "btn", text: "Forget this Station", attrs: { type: "button" } });
    actions.append(checkBtn, forgetBtn);
    card.appendChild(actions);
    card.appendChild(el("p", { className: "gap-note",
      text: "Forgetting removes this computer's key and the Station's certificate authority from this OceanMail profile only. Ask a Station admin to revoke this device on the Station as well." }));

    if (problem) {
      status.textContent = ownText(PROBLEM_TEXT, problem) || "This pairing cannot be used.";
      checkBtn.disabled = true;
    }

    async function check() {
      status.textContent = "Checking with the Station…";
      try {
        const context = await client.context();
        status.textContent = context.permissions.length === 0
          ? "Paired. This computer has no permissions yet; a Station admin grants them."
          : `Paired. Permissions granted by the Station: ${context.permissions.join(", ")}.`;
      } catch (err) {
        status.textContent = pairingErrorText(err);
      }
    }
    checkBtn.addEventListener("click", whileLive(isLive, check));
    forgetBtn.addEventListener("click", whileLive(isLive, async () => {
      forgetBtn.disabled = true;
      busy += 1;
      try {
        await service.forget({ origin: record.origin, deviceId: record.deviceId });
      } catch (err) {
        if (err && err.code === "pairing_changed") {
          status.textContent = "This Station was forgotten or replaced in another window. Reload this page to see the current pairing.";
          return;
        }
        // The pairing record is kept on failure (pairing-service.js), so the
        // user can try again; the paired client stays in use until then.
        status.textContent = "Could not remove this Station's certificate or permission. Nothing was forgotten; try again.";
        forgetBtn.disabled = false;
        return;
      } finally {
        done();
      }
      onClient(null);
      showForm();
    }));
    onClient(client);
    if (client) await check();
  }

  function showForm(message = "") {
    shown = null;
    card.replaceChildren();
    card.appendChild(el("div", { className: "card-title-row" }, [
      el("h2", { text: "Pair with your Station" }),
      el("span", { className: "badge badge-neutral", text: "Not paired" })
    ]));
    card.appendChild(el("p", { className: "placeholder-copy",
      text: "Ask someone with Station admin rights to start pairing. The Station shows a one-time code and a certificate fingerprint, valid for 5 minutes. Enter both here with the Station's address on the boat network. A newly paired computer can do nothing until an admin grants it permissions." }));
    const address = el("input", { attrs: { type: "text", placeholder: "192.168.4.1:8443", autocomplete: "off" } });
    const code = el("input", { attrs: { type: "text", placeholder: "XXXXX-XXXXX", autocomplete: "off", spellcheck: "false" } });
    const fingerprint = el("input", { className: "is-mono", attrs: { type: "text", placeholder: "64 hex characters", autocomplete: "off", spellcheck: "false" } });
    const label = el("input", { attrs: { type: "text", maxlength: "64" } });
    label.value = defaultLabel;
    const pairBtn = el("button", { className: "btn btn-primary", text: "Pair", attrs: { type: "button" } });
    card.appendChild(el("div", { className: "station-check pairing-form" }, [
      field("Station address", address), field("Pairing code", code),
      field("CA fingerprint", fingerprint), field("Name for this computer", label), pairBtn
    ]));
    const status = el("p", { className: "gap-note pairing-status", text: message });
    card.appendChild(status);

    pairBtn.addEventListener("click", whileLive(isLive, () => {
      let prepared;
      try {
        prepared = service.prepare({ address: address.value, code: code.value,
          fingerprint: fingerprint.value, label: label.value });
      } catch (err) {
        status.textContent = pairingErrorText(err);
        return;
      }
      pairBtn.disabled = true;
      status.textContent = "Connecting to the Station…";
      busy += 1;
      // Requested synchronously inside the click so the permission prompt
      // keeps the user's gesture.
      service.requestHostPermission(prepared)
        .then((granted) => {
          if (!granted) { const e = new Error("denied"); e.code = "permission_denied"; throw e; }
          return service.pair(prepared);
        })
        .then((paired) => showPaired({ ...paired, problem: null }))
        .catch((err) => {
          status.textContent = pairingErrorText(err);
          pairBtn.disabled = false;
        })
        .finally(done);
    }));
  }

  let restored = null;
  try { restored = await service.restore(); } catch { restored = null; }
  if (restored) await showPaired(restored);
  else showForm();

  // This card's own pairing and forgetting also change the stored pairing. A
  // change that comes while one of them runs may be another tab's, so it is
  // looked at when that action ends (done()). A pairing the card already shows
  // changes nothing, so a half-filled form stays.
  async function pairingChanged() {
    if (!isLive()) return;
    if (busy) { missed = true; return; }
    let state;
    try { state = await service.restore(); } catch { return; }
    if (busy) { missed = true; return; }
    if (!isLive() || samePairing(state?.record, shown)) return;
    if (state) {
      await showPaired(state);
    } else {
      onClient(null);
      showForm("This Station was forgotten in another window.");
    }
  }
  return Object.freeze({ pairingChanged });
}
