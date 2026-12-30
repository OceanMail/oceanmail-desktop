// Sent delivery-status view: augments the user's own Sent messages with
// Station-derived transport/delivery evidence, using models/sent-status-model.js
// for mapping/ordering.
//
// Supersession note: an earlier pass of this correction had a separate
// user-facing "Outbox" concept. The owner's final mail-model decision
// removed that: once a message is submitted, Station immediately owns
// queueing/transport/evidence, so a user's own `Sent` folder is the single
// place that shows both the submitted copy and its delivery status. This
// view is reached from a small banner injected into the native Sent
// folder by experiment/mail-folders.js — the native Sent message list
// itself is never replaced.
//
// Decision 0008 / correction spec: this is account-scoped like Available.
//
// Project-lead correction (PR #7 review): this view previously fetched
// Station's real, vessel-wide `/api/v1/queues/outbound/history` and merged
// those rows into a single account's Sent-status view alongside a "contract
// gap" warning that they weren't actually filtered to this account. That is
// an account-privacy violation, not a disclosed limitation — it leaked
// every other user's outbound traffic metadata into one user's own mailbox
// view. Fixed: this view now shows ONLY this account's fixture rows and
// states plainly that real per-account delivery evidence is not available
// yet. Vessel-wide real queue evidence belongs only in the Station-wide
// operational surface (views/watch-view.js's Dashboard/Watch tile), never
// here — that surface is not "authorized" in any access-control sense,
// since the current Station API is loopback-only with no authentication or
// account boundary at all (see docs/STATION_API_CONTRACT_GAPS.md); it is
// simply the one place vessel-wide data is honestly presented as such
// rather than inside one account's own mailbox view. A native "OceanMail
// Status" column on the real Sent folder
// (experiment/mail-folders.js) is the primary in-list delivery-status
// surface going forward; this page remains as the fuller per-account demo
// view (with the Important indicator) reached from that folder.
//
// Priority-model correction (docs/MAIL_MODEL_CORRECTION.md): there is no
// user-selectable transport Priority any more. Emergency is not a Desktop
// path at all (ADR-030, #340), and never a value chosen here. Ordinary mail may instead carry an "Important" metadata flag,
// rendered below as a plain ★ via the normalization adapter
// (../lib/importance.js) — it never affects the State column, sort order,
// or anything Station-scheduling-related. There is no toggle control for it
// in this pass: real native-message binding is Stage 3 of the "Important
// interoperability" migration (docs/MAIL_MODEL_CORRECTION.md), deferred
// pending a safe native Thunderbird integration; faking a toggle that
// doesn't persist anywhere would be exactly the kind of untruthful UI this
// project avoids.
//
// #113: the view builds every node with createElement and textContent; no
// markup is written, so account and row text is never parsed as HTML.
//
// #82: with a paired device client (options.getClient), the view reads this
// account's own Sent rows from the Station: GET
// /api/v1/accounts/{account_id}/sent, which lists only messages Postfix
// reported as submitted by this account (SMTP AUTH), and needs this device's
// sent_evidence_read grant for that account. The Station keys account_id by
// the account's login, not its address: Sent rows come from Postfix's
// sasl_username and grants are checked by IMAP LOGIN (Station main 69c500a).
// The view reads with `account.login` (the incoming server username, passed
// by experiment/mail-folders.js; the lab account ship@station.test logs in
// as "ship"), and never falls back to the address. On success only the
// Station's rows are shown, never mixed with demo rows. Not paired, refused
// (401/403), not answering or a Station error: the view says why and shows
// this account's demo rows, labelled as demo data. Evidence is never
// strengthened (models/sent-status-model.js mapAccountSentMessageToRow).
//
// #99: the same container is reused across account switches. Each mount
// takes a token; a mount whose Station read finishes after a newer mount has
// started renders nothing, so a late answer for account A never lands on
// account B's page.

import {
  combineSentStatusRows, mapAccountSentMessageToRow, sentStateLabel, sortForDisplay, validNextActions
} from "../models/sent-status-model.js";
import { trailStepLabel } from "./link-status-format.js";
import { ACCOUNT_SENT_MAX } from "../../station/status-parse.js";
import { getSentStatusFixturesForAccount } from "../fixtures/sent-status-fixtures.js";
import { normalizeImportance } from "../lib/importance.js";
import { own } from "../lib/own-key.js";
import { formatBytes, formatTimestamp } from "../lib/freshness.js";

const STATE_BADGE = {
  queued: "badge-info",
  transmitting: "badge-info",
  left_local_queue: "badge-warning",
  remote_accepted: "badge-success",
  delivered: "badge-success",
  failed: "badge-danger",
  cancelled: "badge-neutral",
  unknown: "badge-neutral"
};

/** The State badge's class; a state this view does not know is neutral (#393). */
export function stateBadgeClass(state) {
  return own(STATE_BADGE, state, "badge-neutral");
}

const ACTION_LABEL = { cancel: "Cancel", retry: "Retry", restart: "Restart" };

// Newest mount per container (#99).
const mountTokens = new WeakMap();

// #82: why the Station's rows are not shown, by the client's error code.
const READ_PROBLEM = Object.freeze({
  not_paired: "This computer is not paired with a Station, so the Station's Sent status for this account is not shown.",
  forbidden: "The Station did not give this computer access to this account's Sent status (403). The account holder can grant it on the Station.",
  unauthorized: "The Station refused this computer (401). Pair it again from the Station page.",
  waiting_for_approval: "This computer waits for a Station admin's approval, so the Station's Sent status for this account is not shown.",
  connection_failed: "The Station is not answering, so this account's Sent status could not be read.",
  invalid_argument: "This account's login is not one the Station can look up.",
  no_login: "This page was opened without the account's login, so the Station cannot be asked for its Sent status.",
  error: "The Station answered with an error, so this account's Sent status is not shown."
});

/**
 * @param {HTMLElement} container
 * @param {{email: string, name: string, login?: string|null}} account - the OceanMail account
 *   (`login`: the account's login, which the Station keys Sent status by;
 *   demo rows are still looked up by address)
 *   this Sent-status view is scoped to. Never Station's vessel-wide queue
 *   history, which has no per-account filter and would leak other users'
 *   traffic metadata into this account's own Sent view.
 * @param {{ getClient?: () => Promise<{ accountSent: Function } | null> }} [options]
 *   - the paired device client getter (#82). Without it the view shows this
 *   account's demo rows only, as before.
 */
export async function mountSentStatusView(container, account, { getClient } = {}) {
  const token = {};
  mountTokens.set(container, token);
  const current = () => mountTokens.get(container) === token;

  if (typeof getClient !== "function") {
    renderDemo(container, account, null);
    return;
  }

  // Written before the first await, so this account's page replaces the
  // previous one at once; no other account's rows stay on screen meanwhile.
  renderReading(container, account);

  let client = null;
  try {
    client = await getClient();
  } catch {
    client = null;
  }
  if (!current()) return;
  if (!client || typeof client.accountSent !== "function") {
    renderDemo(container, account, "not_paired");
    return;
  }
  const login = typeof account.login === "string" && account.login ? account.login : null;
  if (!login) {
    renderDemo(container, account, "no_login");
    return;
  }

  let sent;
  try {
    sent = await client.accountSent(login, { limit: ACCOUNT_SENT_MAX });
  } catch (err) {
    if (!current()) return;
    renderDemo(container, account, READ_PROBLEM[err?.code] ? err.code : "error");
    return;
  }
  if (!current()) return;
  // The client already rejects a response for another account; check again
  // here so no other account's rows can reach this page.
  if (!sent || sent.account_id !== login) {
    renderDemo(container, account, "error");
    return;
  }
  renderStation(container, account, sent);
}

function renderDemo(container, account, problem) {
  const rows = combineSentStatusRows([], getSentStatusFixturesForAccount(account.email));
  const notices = problem ? [problemNotice(problem), demoNotice()] : [demoNotice()];
  const { tbody } = writeFrame(container, account, notices);
  fillRows(tbody, rows, "No sent messages tracked yet.");
}

function renderReading(container, account) {
  const notice = el("div", "notice notice-info");
  notice.setAttribute("role", "status");
  notice.textContent = "Reading this account's Sent status from the Station…";
  const { tbody } = writeFrame(container, account, [notice]);
  fillRows(tbody, [], "Reading from the Station…");
}

function renderStation(container, account, sent) {
  const rows = sortForDisplay(sent.messages.map(mapAccountSentMessageToRow));
  const notice = el("div", "notice notice-info");
  notice.setAttribute("role", "note");
  notice.appendChild(el("span", "badge badge-info", "From the Station"));
  notice.appendChild(el("span", "", " Only messages the Station recorded as sent from this account: " +
    "it learns that when this account logs in to send. Mail the Station did not see sent that way is not listed. " +
    "Each row shows the furthest step the Station recorded for it, and nothing further is assumed."));
  const notices = [notice];
  // #262: the Station lists the newest messages first, up to the limit
  // asked for. A full list means older ones may be left out: say so.
  if (sent.messages.length >= ACCOUNT_SENT_MAX) {
    const more = el("div", "notice notice-warning");
    more.setAttribute("role", "note");
    more.appendChild(el("span", "badge badge-warning", "Older messages not shown"));
    more.appendChild(el("span", "", ` Showing the newest ${sent.messages.length} messages the Station lists for this ` +
      "account, the most one read returns. The Station may hold older ones; they are not shown here."));
    notices.push(more);
  }
  const { tbody } = writeFrame(container, account, notices);
  fillRows(tbody, rows, "The Station has no sent messages recorded for this account. It records a message only " +
    "when the account logs in to send (SMTP AUTH); mail sent without logging in, as the development lab " +
    "accounts do, is never listed.");
}

function writeFrame(container, account, notices) {
  // The page is built from DOM nodes and textContent, never markup (#113):
  // the account name and address are set as text, so nothing in them can
  // become HTML.
  const frame = buildFrame(account, notices);
  container.replaceChildren(...frame.nodes);
  return frame;
}

function fillRows(tbody, rows, emptyText) {
  if (rows.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 8;
    td.textContent = emptyText;
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }
  for (const row of rows) {
    tbody.appendChild(buildRow(row));
  }
}

function problemNotice(code) {
  const notice = el("div", "notice notice-warning");
  notice.setAttribute("role", "note");
  notice.appendChild(el("span", "badge badge-warning", "Station rows not shown"));
  notice.appendChild(el("span", "", ` ${READ_PROBLEM[code]}`));
  return notice;
}

function buildRow(row) {
  const tr = document.createElement("tr");
  tr.className = row.isFixture ? "is-fixture-row" : "";

  const subjectCell = document.createElement("td");
  if (!row.isFixture && row.subject == null) {
    // The Station's account Sent rows carry no subject (#82).
    subjectCell.textContent = row.messageId ? `Message-ID ${row.messageId}` : "Subject not reported";
  } else {
    subjectCell.textContent = row.subject || "(no subject)";
  }
  if (row.isFixture) {
    subjectCell.appendChild(document.createTextNode(" "));
    const fx = document.createElement("span");
    fx.className = "badge badge-fixture";
    fx.textContent = "Demo";
    subjectCell.appendChild(fx);
  }
  tr.appendChild(subjectCell);

  tr.appendChild(textCell(row.recipients.join(", ") || (row.isFixture ? "—" : "Not reported")));

  const importantCell = document.createElement("td");
  importantCell.style.textAlign = "center";
  const importance = normalizeImportance(row);
  if (importance.state === "important") {
    const star = document.createElement("span");
    star.textContent = "★";
    star.title = "Marked Important — display metadata only, does not affect delivery order or scheduling";
    importantCell.appendChild(star);
  } else if (importance.state === "unknown") {
    importantCell.title = "Importance evidence unavailable for this row";
  } else {
    importantCell.title = "Not marked Important";
  }
  tr.appendChild(importantCell);

  const stateCell = document.createElement("td");
  const stateBadge = document.createElement("span");
  stateBadge.className = `badge ${stateBadgeClass(row.state)}`;
  stateBadge.textContent = sentStateLabel(row.state);
  stateCell.appendChild(stateBadge);
  tr.appendChild(stateCell);

  tr.appendChild(textCell(`${formatBytes(row.bytesTransferred)} / ${formatBytes(row.bytesTotal)}`, true));

  const progressCell = document.createElement("td");
  if (row.bytesTotal && row.bytesTransferred != null) {
    // Only rendered when we have real bytes-transferred evidence (queued: 0,
    // or a fixture mid-transfer value) — never inferred from a lifecycle
    // state, so "left_local_queue" cannot silently imply 100%.
    const pct = Math.min(100, Math.round((row.bytesTransferred / row.bytesTotal) * 100));
    for (const node of progressBar(pct)) progressCell.appendChild(node);
  } else if (row.state === "delivered" || row.state === "remote_accepted") {
    for (const node of progressBar(100)) progressCell.appendChild(node);
  } else {
    progressCell.appendChild(el("div", "gap-note", "Not measured"));
  }
  tr.appendChild(progressCell);

  const evidenceCell = document.createElement("td");
  evidenceCell.appendChild(el("div", "gap-note", `Left local queue: ${formatTimestamp(row.leftLocalQueueAtUnix ?? null)}`));
  evidenceCell.appendChild(el("div", "gap-note",
    `Confirmed transport/delivery: ${row.transmittedAtUnix ? formatTimestamp(row.transmittedAtUnix) : "not yet available"}`));
  evidenceCell.appendChild(el("div", "gap-note",
    `Confirmed receipt: ${row.confirmedReceiptAtUnix ? formatTimestamp(row.confirmedReceiptAtUnix) : "not yet available"}`));
  if (!row.isFixture && "strongestRecordedStep" in row) {
    evidenceCell.appendChild(el("div", "gap-note", `Furthest step the Station recorded: ${
      row.strongestRecordedStep ? trailStepLabel(row.strongestRecordedStep) : "none"}`));
  }
  if (row.waitingReason) {
    evidenceCell.appendChild(el("div", "gap-note", `Waiting: ${row.waitingReason}`));
  }
  tr.appendChild(evidenceCell);

  const actionCell = document.createElement("td");
  const actions = validNextActions(row);
  if (actions.length === 0) {
    actionCell.textContent = "—";
  } else {
    for (const action of actions) {
      const btn = document.createElement("button");
      btn.className = "btn btn-sm";
      btn.type = "button";
      btn.textContent = ACTION_LABEL[action] || action;
      btn.disabled = true;
      btn.title = "The Station cannot cancel queued mail yet.";
      actionCell.appendChild(btn);
    }
  }
  tr.appendChild(actionCell);

  return tr;
}

function textCell(text, nowrap = false) {
  const td = document.createElement("td");
  if (nowrap) td.className = "is-nowrap";
  td.textContent = text;
  return td;
}

const TABLE_HEADINGS = ["Subject", "Recipients", "Important", "State", "Bytes", "Progress", "Evidence", "Action"];

/**
 * The page frame: heading, lead, evidence notice and the table with an empty
 * body. Returns the top-level nodes in order and the body rows are added to.
 */
function buildFrame(account, notices) {
  const heading = el("h1", "", `Sent status — ${account.name}`);

  const lead = el("p", "page-lead");
  lead.appendChild(document.createTextNode("What happened to mail sent from "));
  lead.appendChild(el("strong", "", account.email));
  lead.appendChild(document.createTextNode(
    " after it left this computer. Your Sent folder stays exactly as it is; this adds delivery status next to it. Handing a message to the Station happens almost at once, but local acceptance is not remote delivery: a message the Station has accepted reads \"Queued at Station\", and it is delivered only when the evidence says so."));

  const table = el("table", "data-table");
  const thead = el("thead");
  const headRow = el("tr");
  for (const label of TABLE_HEADINGS) {
    headRow.appendChild(el("th", "", label));
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = el("tbody");
  tbody.setAttribute("id", "sent-status-tbody");
  table.appendChild(tbody);

  return { nodes: [heading, lead, ...notices, table], tbody };
}

function demoNotice() {
  const notice = el("div", "notice notice-warning");
  notice.setAttribute("role", "note");
  notice.appendChild(el("span", "badge badge-warning", "Real delivery evidence unavailable"));
  const noticeText = el("span");
  noticeText.appendChild(document.createTextNode(
    "This view is not showing the Station's evidence for this account, so it shows only "));
  noticeText.appendChild(el("span", "badge badge-fixture", "demo data"));
  noticeText.appendChild(document.createTextNode(
    " for this account. Evidence for the whole vessel stays on the Station page, never in one person's Sent view."));
  notice.appendChild(noticeText);
  return notice;
}

function progressBar(pct) {
  const track = el("div", "progress-track");
  const fill = el("div", "progress-fill");
  fill.style.width = `${pct}%`;
  track.appendChild(fill);
  return [track, el("div", "gap-note", `${pct}%`)];
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}
