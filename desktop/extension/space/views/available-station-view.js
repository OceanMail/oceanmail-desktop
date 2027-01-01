// "Available" for one account, from the paired Station: mail the Station was
// told about that has not crossed the radio link, and what became of it after
// the user chose it (Station docs/DELIVERY_APPROVAL_API.md, #231).
//
// - Only what the Station reports is shown: sender, size, attachment sizes and
//   state. It gives no subject and no date, so none is shown or guessed.
// - Nothing is chosen in advance and nothing is kept on this computer: each
//   button is one call to the Station, and the row then shows its answer.
// - No sample rows, ever: when the account can't be read, the page says why.
//   The planner on sample data (available-view.js) is for the Desktop preview.
// - The list is read again every 30 s while the page is shown. A read that
//   fails takes the rows away, so old rows never look current.

import { inboundRows } from "../models/inbound-status-model.js";
import { accountProblemText, readAccount } from "../lib/account-read.js";
import { formatBytes } from "../lib/freshness.js";
import { claimContainer } from "../lib/mount-guard.js";
import { buildAccountSignIn } from "./account-sign-in.js";

export const AVAILABLE_REFRESH_MS = 30_000;
const HEADINGS = ["Status", "From", "Size", "Attachments", "Details", "Action"];

const DECISION_ERROR = {
  already_changed: "It changed at the Station meanwhile. The list shows how it is now.",
  not_found: "The Station no longer lists this message.",
  forbidden: "The Station does not let this computer choose mail for this account.",
  connection_failed: "The Station is not answering, so it is not known whether the choice arrived. Check the list when it answers again."
};

/**
 * @param {HTMLElement} container
 * @param {{ email: string, name: string, login: string|null }} account
 * @param {{ getClient: () => Promise<object|null>, later?: Function, isShown?: () => boolean }} options
 */
export async function mountAvailableStationView(container, account, {
  getClient, later = (fn, ms) => setTimeout(fn, ms), isShown = () => globalThis.document?.hidden !== true
}) {
  const isLive = claimContainer(container);
  const lead = el("p", "page-lead");
  lead.append(document.createTextNode("Mail for "), el("strong", "", account.email), document.createTextNode(
    " that the Station knows about. Mail marked Available stays off the radio link until you choose to download it."));
  const status = el("p", "gap-note");
  status.setAttribute("role", "status");
  const refresh = el("button", "btn", "Refresh");
  refresh.setAttribute("type", "button");
  const bar = el("div", "station-check");
  bar.append(refresh);
  const content = el("div");
  container.replaceChildren(el("h1", "", `Available — ${account.name}`), lead, bar, status, content);

  let client = null;
  let items = [];
  // The message whose Decline waits for a second press, and the one whose
  // choice is on its way to the Station.
  let confirming = null;
  let sending = null;
  let reads = 0;
  // Which problem the page shows, so a repeated one doesn't rebuild the
  // sign-in form under a half-typed password.
  let problem = null;
  let controls = new Map();

  async function read({ quiet = false } = {}) {
    const mine = ++reads;
    if (!quiet) status.textContent = "Reading from the Station…";
    const answer = await readAccount(account, {
      getClient, permission: "retrieval_plan_read", read: (c, login) => c.accountApprovals(login)
    });
    if (!isLive() || mine !== reads) return;
    if (answer.problem) {
      if (!quiet || answer.problem !== problem || answer.client !== client) showProblem(answer);
      return;
    }
    client = answer.client;
    problem = null;
    items = answer.value.items;
    if (!quiet) status.textContent = "";
    showItems();
  }

  function showProblem(answer) {
    client = answer.client;
    problem = answer.problem;
    items = [];
    confirming = null;
    status.textContent = "";
    const notice = el("div", "notice notice-warning");
    notice.setAttribute("role", "note");
    notice.append(el("span", "badge badge-warning", "Not shown"), el("span", "", ` ${accountProblemText(problem)}`));
    content.replaceChildren(notice);
    if (problem === "not_signed_in") {
      content.appendChild(buildAccountSignIn(account, { client, isLive, onSignedIn: () => read() }));
    }
  }

  function showItems() {
    const focused = document.activeElement?.getAttribute?.("data-focus-key") ?? null;
    controls = new Map();
    if (items.length === 0) {
      content.replaceChildren(el("p", "", "The Station lists no mail for this account here."),
        el("p", "gap-note", "A Station that is not set up to ask first downloads mail by itself. That mail goes to the Inbox and is never listed here."));
      return;
    }
    const table = el("table", "data-table");
    const head = el("tr");
    for (const text of HEADINGS) head.appendChild(el("th", "", text));
    const thead = el("thead");
    thead.appendChild(head);
    const tbody = el("tbody");
    for (const row of inboundRows(items)) tbody.appendChild(buildRow(row));
    table.append(thead, tbody);
    content.replaceChildren(table, el("p", "gap-note",
      "The Station gives the sender and the size of a waiting message, not its subject. Received means that the Station has it, not that it was read."));
    if (focused) controls.get(focused)?.focus({ preventScroll: true });
  }

  function buildRow(row) {
    const tr = el("tr");
    const state = el("td");
    state.appendChild(el("span", `badge ${row.badge}`, row.label));
    const attachments = row.attachments.length === 0 ? "None" : row.attachments.map(formatBytes).join(", ");
    tr.append(state, el("td", "", row.sender), el("td", "is-nowrap", formatBytes(row.bytes)),
      el("td", "", attachments), el("td", "", row.note || "—"));
    const actions = el("td");
    const about = `mail from ${row.sender}, ${formatBytes(row.bytes)}`;
    const add = (key, text, className, spoken, press) => {
      const button = el("button", className, text);
      button.setAttribute("type", "button");
      button.setAttribute("aria-label", spoken);
      button.setAttribute("data-focus-key", `${key}:${row.fingerprint}`);
      button.disabled = sending !== null;
      button.addEventListener("click", () => { if (isLive() && sending === null) press(); });
      controls.set(`${key}:${row.fingerprint}`, button);
      actions.appendChild(button);
    };
    if (confirming === row.fingerprint && row.canDecline) {
      add("confirm", "Decline for good", "btn btn-sm", `Decline for good: ${about}`, () => decide(row, "declineMessage"));
      add("keep", "Keep", "btn btn-sm", `Keep: ${about}`, () => { confirming = null; showItems(); focusOn(`decline:${row.fingerprint}`); });
    } else {
      if (row.canDownload) {
        add("download", "Download", "btn btn-sm btn-primary", `Download: ${about}`, () => decide(row, "approveMessage"));
      }
      if (row.canDecline) {
        add("decline", "Decline", "btn btn-sm", `Decline: ${about}`, () => {
          confirming = row.fingerprint;
          status.textContent = "A declined message can't be chosen again from this page.";
          showItems();
          focusOn(`confirm:${row.fingerprint}`);
        });
      }
      if (!row.canDownload && !row.canDecline) actions.textContent = "—";
    }
    tr.appendChild(actions);
    return tr;
  }

  const focusOn = (key) => controls.get(key)?.focus({ preventScroll: true });

  async function decide(row, method) {
    const used = client;
    sending = row.fingerprint;
    confirming = null;
    reads += 1; // a read already on its way would show the state from before
    showItems();
    status.textContent = "Telling the Station…";
    let error = null;
    try {
      const item = await used[method](account.login, row.fingerprint);
      items = items.map((i) => (i.fingerprint === item.fingerprint ? item : i));
    } catch (err) {
      error = err;
    }
    sending = null;
    if (!isLive()) return;
    if (!error) {
      status.textContent = method === "approveMessage"
        ? `The Station will download the mail from ${row.sender}.`
        : `The mail from ${row.sender} is declined.`;
      showItems();
      return;
    }
    const words = Object.hasOwn(DECISION_ERROR, error.code ?? "") ? DECISION_ERROR[error.code] : "The Station did not take the choice.";
    await read({ quiet: true });
    if (isLive()) status.textContent = words;
  }

  refresh.addEventListener("click", () => { if (isLive() && sending === null) read(); });

  function follow() {
    const timer = later(async () => {
      if (!isLive()) return;
      if (isShown() && sending === null && confirming === null) await read({ quiet: true });
      if (isLive()) follow();
    }, AVAILABLE_REFRESH_MS);
    timer?.unref?.();
  }

  await read();
  if (isLive()) follow();
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
