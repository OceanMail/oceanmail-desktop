// "Pair with your Station" card on the Station page (project ADR-013 §2).
//
// Inputs are exactly what ADR-013 and Station docs/DEVICE_PAIRING.md give a
// crew member: the Station's address on the boat network, the one-time
// pairing code and the CA fingerprint the Station shows together, plus a
// name for this computer that the admin will see. Pairing comes first and the
// admin's approval after (owner amendment 2026-12-23): a newly paired
// computer can read nothing yet. The card shows that it waits, lets the user
// choose the access to ask for, and lets them cancel. A pairing that is
// refused or removed says so, without claiming a cause the Station didn't give.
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
  exchange_refused: "The Station could not prove that it knows the code, so this computer did not pair with it. Another device may be answering in its place. Check the address, and start again with a new code at the Station.",
  station_too_old: "This Station's software is older than this app and can't pair with it. Update the Station first.",
  pairing_rejected: "The Station refused the code. Codes are single use and expire after 5 minutes; ask for a new one.",
  invalid_request: "The Station refused the request as invalid.",
  too_many_waiting: "The Station has too many computers waiting for approval. Ask a Station admin to approve or refuse them, then try the same code again.",
  waiting_for_approval: "This computer is paired and waits for a Station admin's approval.",
  rate_limited: "Too many attempts. Wait a few minutes and ask for a new code.",
  unauthorized: "The Station did not accept this computer's key. It may have been revoked; pair again.",
  forbidden: "This computer is paired but has no permission for that yet. An admin grants permissions on the Station.",
  invalid_response: "The Station's answer failed validation; nothing was shown.",
  invalid_context: "The Station's answer failed validation; nothing was shown.",
  unavailable: "The Station is unavailable."
};

// The access this card can ask for, in plain words. Station administration is
// not offered: only an admin gives it.
const ACCESS = [
  ["auth_context_read", "Read this computer's own permissions"],
  ["station_status_read", "See the Station's status: link, radio and queue"],
  ["outbound_evidence_read", "See the Station's record of all outgoing mail"]
];
const WAITING_POLL_MS = 30_000;
const PAIR_AGAIN = "Forget this Station, then pair again with a new code.";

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
// `later(fn, ms)` schedules the next look at a waiting request.
// Returns { pairingChanged }: the page calls it when the stored pairing
// changed, and the card then follows a change made in another tab (#328).
export async function mountStationPairing(container, { service, onClient, defaultLabel = "OceanMail Desktop",
  later = (fn, ms) => setTimeout(fn, ms), nowUnix = () => Math.floor(Date.now() / 1000) }) {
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
    const { record, client, problem, keyFingerprint } = state;
    shown = record;
    const badge = el("span", { className: `badge ${client ? "badge-success" : "badge-warning"}`,
      text: client ? "Paired" : "Needs attention" });
    function setBadge(tone, words) {
      badge.className = `badge badge-${tone}`;
      badge.textContent = words;
    }
    card.appendChild(el("div", { className: "card-title-row" }, [
      el("h2", { text: "Station pairing" }), badge
    ]));
    const grid = el("div", { className: "field-grid" });
    for (const [label, value] of [["Station", record.stationId], ["Address", record.origin],
      ["This computer", record.label], ["Device id", record.deviceId],
      ["Key fingerprint", keyFingerprint || "Not available"],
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
    const waitingBox = el("div", { className: "pairing-waiting" });
    card.appendChild(waitingBox);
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

    // When the Station gives up waiting for an approval; null when this
    // computer is not known to be waiting.
    let waitingUntil = record.waitingUntilUnix ?? null;
    // Whether the Station took this computer's key at the last check; null
    // before the first one.
    let accepted = null;
    let checks = 0;
    const isShown = () => isLive() && shown === record;

    function noteWaiting(untilUnix) {
      waitingUntil = untilUnix;
      // Only the wording after a restart depends on this, so a failed write
      // changes nothing the user has to act on.
      service.noteWaiting({ origin: record.origin, deviceId: record.deviceId }, untilUnix).catch(() => {});
    }

    // The page's other Station parts read again with the same client.
    function readAgain() {
      onClient(null);
      onClient(client);
    }

    // A quiet check is the card's own, every 30 s while it waits. It never
    // redraws an unchanged request, so half-made choices stay.
    async function check({ quiet = false } = {}) {
      const mine = ++checks;
      const current = () => isShown() && mine === checks;
      if (!quiet) status.textContent = "Checking with the Station…";
      let request;
      try {
        request = await client.accessRequest();
      } catch (err) {
        if (!current()) return;
        if (err && err.code === "unauthorized") {
          if (waitingUntil !== null) showGone();
          else showRefused();
        } else {
          if (!quiet) status.textContent = pairingErrorText(err);
          if (waitingUntil !== null) pollLater();
        }
        return;
      }
      if (!current()) return;
      if (request) {
        if (!quiet || !waitingBox.childNodes.length) showWaiting(request);
        pollLater();
        return;
      }
      await showApproved(current);
    }

    function pollLater() {
      const mine = checks;
      const timer = later(() => {
        if (isShown() && mine === checks) check({ quiet: true });
      }, WAITING_POLL_MS);
      timer?.unref?.();
    }

    async function showApproved(current) {
      waitingBox.replaceChildren();
      setBadge("success", "Paired");
      const news = waitingUntil !== null || accepted === false;
      if (waitingUntil !== null) noteWaiting(null);
      accepted = true;
      if (news) readAgain();
      try {
        const context = await client.context();
        if (!current()) return;
        status.textContent = context.permissions.length === 0
          ? "Paired. This computer has no permissions yet; a Station admin grants them."
          : `Paired. Permissions granted by the Station: ${context.permissions.join(", ")}.`;
      } catch (err) {
        if (!current()) return;
        if (err && err.code === "unauthorized") { showRefused(); return; }
        status.textContent = err && err.code === "forbidden"
          ? "Paired and approved. This computer has no permission to read its own list of permissions; a Station admin can grant it."
          : pairingErrorText(err);
      }
    }

    // The Station refuses the key of a computer that was not waiting (#359).
    // The status bar must not go on saying that the Station answers it.
    function showRefused() {
      const news = accepted === true;
      accepted = false;
      setBadge("warning", "Needs attention");
      status.textContent = `The Station did not accept this computer's key. It may have been revoked. ${PAIR_AGAIN}`;
      if (news) readAgain();
    }

    // The Station no longer knows a computer that was waiting, and doesn't say
    // why. A passed deadline doesn't prove expiry: an admin may have refused
    // it, or approved and later revoked it, while Desktop was closed.
    function showGone() {
      const why = nowUnix() >= waitingUntil
        ? "Nobody approved it in time, or a Station admin refused or removed it."
        : "A Station admin refused or removed it.";
      waitingBox.replaceChildren();
      setBadge("warning", "No longer paired");
      status.textContent = `The Station no longer accepts this computer's pairing. ${why} ${PAIR_AGAIN}`;
    }

    function showWaiting(request) {
      if (waitingUntil !== request.removedAtUnix) noteWaiting(request.removedAtUnix);
      setBadge("warning", "Waiting for approval");
      const asked = request.requested;
      status.textContent = asked.length === 0
        ? "Paired. Choose the access this computer needs and ask for it. A Station admin then approves it."
        : "Waiting for a Station admin to approve this computer. The admin decides what it gets.";
      const boxes = ACCESS.map(([permission, words]) => {
        const box = el("input", { attrs: { type: "checkbox", value: permission } });
        box.checked = asked.includes(permission);
        return { permission, box, label: el("label", {}, [box, document.createTextNode(` ${words}`)]) };
      });
      const askBtn = el("button", { className: "btn btn-primary",
        text: asked.length === 0 ? "Ask for this access" : "Change the request", attrs: { type: "button" } });
      const cancelBtn = el("button", { className: "btn", text: "Cancel this pairing", attrs: { type: "button" } });
      const note = el("p", { className: "gap-note pairing-request-status" });
      waitingBox.replaceChildren(
        el("div", { className: "pairing-access", attrs: { role: "group", "aria-label": "Access to ask for" } },
          boxes.map((b) => b.label)),
        el("div", { className: "station-check" }, [askBtn, cancelBtn]),
        note,
        ...(keyFingerprint ? [el("p", { className: "gap-note",
          text: "The admin sees the same key fingerprint on the Station's approval page. If it differs, it is another computer." })] : []),
        el("p", { className: "gap-note",
          text: `If nobody approves it by ${new Date(request.removedAtUnix * 1000).toLocaleString()}, the Station removes this pairing. After the approval, sign each mail account in on its Sent status or Available page.` })
      );
      const lock = (locked) => { askBtn.disabled = locked; cancelBtn.disabled = locked; };

      // `act` calls the Station. A computer that no longer waits is checked
      // again, which shows whether it was approved or removed.
      async function answer(act, failed) {
        lock(true);
        checks += 1;
        const mine = checks;
        try {
          if (await act() === false) await check();
        } catch (err) {
          if (!isShown()) return;
          if (err && err.code === "unauthorized") { await check(); return; }
          note.textContent = `${failed} ${pairingErrorText(err)}`;
          if (mine === checks) pollLater();
        } finally {
          lock(false);
        }
      }

      askBtn.addEventListener("click", whileLive(isLive, () => answer(async () => {
        const next = await client.requestAccess(boxes.filter((b) => b.box.checked).map((b) => b.permission));
        if (!next) return false;
        if (!isShown()) return true;
        showWaiting(next);
        pollLater();
        return true;
      }, "The request was not sent.")));

      cancelBtn.addEventListener("click", whileLive(isLive, () => answer(async () => {
        busy += 1;
        try {
          if (!await client.withdrawPairing()) return false;
          try {
            await service.forget({ origin: record.origin, deviceId: record.deviceId });
          } catch {
            if (!isShown()) return true;
            waitingBox.replaceChildren();
            setBadge("warning", "Cancelled");
            status.textContent = "The pairing is cancelled on the Station, but this computer could not remove its certificate or permission. Press Forget this Station to try again.";
            return true;
          }
        } finally {
          done();
        }
        if (!isShown()) return true;
        onClient(null);
        showForm("You cancelled this pairing. To pair again, get a new code from the Station.");
        return true;
      }, "The pairing was not cancelled.")));
    }

    checkBtn.addEventListener("click", whileLive(isLive, () => check()));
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
      text: "Start pairing at the Station. It shows a one-time code, valid for 5 minutes, and a certificate fingerprint. Enter both here with the Station's address on the boat network. Then choose the access this computer needs. It can read nothing until a Station admin approves it." }));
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
