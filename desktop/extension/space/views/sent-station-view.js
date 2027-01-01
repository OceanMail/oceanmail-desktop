// "Sent status" for one account, from the paired Station: where each message
// this account sent is, as far as the Station's own record goes
// (GET /api/v1/accounts/{account_id}/sent, #82).
//
// - Only this account's messages: the Station binds a message to an account
//   when the account logs in to send (SMTP AUTH). Evidence for the whole
//   vessel stays on the Station page, never here.
// - Two parts, as the owner ruled for Sent: mail still at the Station, then
//   the rest, newest first.
// - No sample rows, ever: when the account can't be read, the page says why.
//   The sample page (sent-status-view.js) is for the Desktop preview.
// - The Station sends no subject or recipient, so a row names the message by
//   its time and Message-ID. The status also stands beside the message itself,
//   in the Sent folder's "OceanMail Status" column.

import { ACCOUNT_SENT_MAX } from "../../station/status-parse.js";
import { outboundRow } from "../models/outbound-status-model.js";
import { accountProblemText, readAccount } from "../lib/account-read.js";
import { formatTimestamp } from "../lib/freshness.js";
import { claimContainer } from "../lib/mount-guard.js";
import { announceAccountsChanged, buildAccountSignIn } from "./account-sign-in.js";

const BADGE = { queued: "badge-info", in_transit: "badge-success", unknown: "badge-neutral" };
const HEADINGS = ["Status", "What the Station knows", "Sent", "Message-ID"];

/**
 * @param {HTMLElement} container
 * @param {{ email: string, name: string, login: string|null }} account
 * @param {{ getClient: () => Promise<object|null> }} options
 */
export async function mountSentStationView(container, account, { getClient }) {
  // A mount whose read ends after a newer mount writes nothing (#99).
  const isLive = claimContainer(container);
  const lead = el("p", "page-lead");
  lead.append(document.createTextNode("Where mail sent from "), el("strong", "", account.email), document.createTextNode(
    " is, as far as the Station has recorded it. Your Sent folder stays as it is."));
  const status = el("p", "gap-note");
  status.setAttribute("role", "status");
  const refresh = el("button", "btn", "Refresh");
  refresh.setAttribute("type", "button");
  const bar = el("div", "station-check");
  bar.append(refresh);
  const content = el("div");
  container.replaceChildren(el("h1", "", `Sent status — ${account.name}`), lead, bar, status, content);
  let reads = 0;

  async function read() {
    const mine = ++reads;
    status.textContent = "Reading from the Station…";
    const { client, value, problem } = await readAccount(account, {
      getClient, permission: "sent_evidence_read", read: (c, login) => c.accountSent(login, { limit: ACCOUNT_SENT_MAX })
    });
    if (!isLive() || mine !== reads) return;
    status.textContent = "";
    if (problem) {
      const warning = note("Not shown", accountProblemText(problem));
      content.replaceChildren(...(problem === "not_signed_in"
        ? [warning, buildAccountSignIn(account, { client, isLive, onSignedIn: read })] : [warning]));
      return;
    }
    content.replaceChildren(...messageNodes(value.messages), signedInLine(client));
  }

  function signedInLine(client) {
    const line = el("div", "station-check");
    const button = el("button", "btn btn-sm", "Sign this account out of the Station");
    button.setAttribute("type", "button");
    button.addEventListener("click", async () => {
      if (!isLive()) return;
      button.disabled = true;
      try {
        await client.signOutAccount(account.login);
      } catch {
        if (!isLive()) return;
        status.textContent = "The account was not signed out. Try again.";
        button.disabled = false;
        return;
      }
      announceAccountsChanged();
      if (isLive()) await read();
    });
    line.append(button);
    return line;
  }

  refresh.addEventListener("click", () => { if (isLive()) return read(); });
  await read();
}

function messageNodes(messages) {
  if (messages.length === 0) {
    return [el("p", "", "The Station has no sent mail recorded for this account."),
      el("p", "gap-note", "It records a message only when the account logs in to send it. Mail sent without logging in is never listed.")];
  }
  // The Station lists the newest first; that order stays.
  const rows = messages.map(outboundRow);
  const waiting = rows.filter((r) => r.state === "queued");
  const gone = rows.filter((r) => r.state !== "queued");
  const nodes = [];
  // #262: a full list means that older messages may be left out.
  if (messages.length >= ACCOUNT_SENT_MAX) {
    nodes.push(note("Older messages not shown",
      `These are the newest ${messages.length} messages, the most that the Station lists at once.`));
  }
  nodes.push(el("h2", "", `At the Station (${waiting.length})`),
    waiting.length ? table(waiting) : el("p", "", "Nothing waits at the Station."));
  if (gone.length) nodes.push(el("h2", "", `Left the Station or unknown (${gone.length})`), table(gone));
  nodes.push(el("p", "gap-note",
    "In Transit means that the next hop on the way stored the message. The Station is not told yet when mail reaches the Server or the recipient, so this page never shows that. Unknown doesn't mean that it failed."));
  return nodes;
}

function table(rows) {
  const t = el("table", "data-table");
  const head = el("tr");
  for (const text of HEADINGS) head.appendChild(el("th", "", text));
  const thead = el("thead");
  thead.appendChild(head);
  const tbody = el("tbody");
  for (const r of rows) {
    const tr = el("tr");
    const state = el("td");
    state.appendChild(el("span", `badge ${r.attention && r.state === "queued" ? "badge-warning" : BADGE[r.state]}`, r.label));
    tr.append(state, el("td", "", r.detail), el("td", "is-nowrap", formatTimestamp(r.submittedAtUnix)),
      el("td", "", r.messageId ?? "Not known to the Station"));
    tbody.appendChild(tr);
  }
  t.append(thead, tbody);
  return t;
}

function note(badge, text) {
  const notice = el("div", "notice notice-warning");
  notice.setAttribute("role", "note");
  notice.append(el("span", "badge badge-warning", badge), el("span", "", ` ${text}`));
  return notice;
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
