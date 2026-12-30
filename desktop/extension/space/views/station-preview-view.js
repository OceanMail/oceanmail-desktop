// Desktop preview: Station views (link/radio status, evidence trail,
// approve-before-transit list), rendered from SAMPLE data only.
//
// These are placeholder screens for the runnable preview. They read nothing
// from a Station and send nothing: every screen carries the "Sample data"
// notice, and the approve/decline and rule controls are disabled. The samples
// follow the Station's current read APIs (see
// fixtures/station-preview-fixtures.js). The evidence screen reads trails in
// the validated shape (station/status-parse.js parseEvidenceTrail): no sender
// or recipients, and possibly spool-only. sampleData() runs the sample trails
// through that validator, so a later change can pass validated trails in
// through `data`. The link and approvals screens read the samples as served;
// a later change still has to validate those responses before passing them.
//
// Placeholder gaps the app shell must not treat as final:
//  - Approve and Decline are not wired to the Station.
//  - The Station also allows declining an `approved` item while none of it
//    has come over the link (withdrawing approval). The "Already decided"
//    list shows no control for that yet, so approved is not final there.
//
// Navigation between OceanMail destinations stays with the app shell
// (Decision 0007). The three screens here are one Station destination with
// a local tab list; `STATION_PREVIEW_SCREENS` lets the shell mount a single
// screen on its own instead.
//
// Everything is built with createElement/textContent: no markup is parsed.

import {
  SAMPLE_NOW_UNIX,
  sampleLinkSummary,
  sampleEvidenceTrails,
  sampleApprovals,
  sampleApprovalEvidence,
  sampleApprovalRules
} from "../fixtures/station-preview-fixtures.js";
import { parseEvidenceTrail, TRAIL_STEP_RECORD_MAX } from "../../station/status-parse.js";
import { trailStepLabel } from "./link-status-format.js";
import { own } from "../lib/own-key.js";
import { buildStationOverview } from "../models/station-overview-model.js";
import { directionNode } from "../lib/transfer-direction.js";
import { kindNode } from "../lib/transfer-kind.js";
import { claimContainer, whileLive } from "../lib/mount-guard.js";

export const STATION_PREVIEW_SCREENS = Object.freeze([
  Object.freeze({ id: "link", title: "Link and radio", mount: (c, o) => mountLinkScreen(c, o) }),
  Object.freeze({ id: "evidence", title: "Evidence trail", mount: (c, o) => mountEvidenceScreen(c, o) }),
  Object.freeze({ id: "approvals", title: "Waiting for approval", mount: (c, o) => mountApprovalsScreen(c, o) })
]);

export function sampleData() {
  return {
    nowUnix: SAMPLE_NOW_UNIX,
    link: sampleLinkSummary(),
    trails: sampleEvidenceTrails().map(parseEvidenceTrail),
    approvals: sampleApprovals(),
    approvalEvidence: sampleApprovalEvidence,
    rules: sampleApprovalRules()
  };
}

// Mounts the three screens behind a tab list. `screen` picks the first one
// shown; `onScreenChange(id)` is called when the user picks another (the
// caller can keep it in the URL). Returns { show(id) }.
export function mountStationPreview(container, { screen = "link", onScreenChange, data = sampleData() } = {}) {
  // #297: a tab of an earlier mount of this container does nothing.
  const isLive = claimContainer(container);
  container.replaceChildren();
  container.appendChild(el("h1", "", "Station"));
  container.appendChild(el("p", "page-lead",
    "What your boat's OceanMail Station reports about its radio link, what it recorded about each message, and mail waiting for you to approve before it comes over the link."));
  container.appendChild(sampleNotice());
  // DT-18: the operator's questions come first, above every screen's detail.
  container.appendChild(overviewSection(data));

  const tablist = el("div", "preview-tabs");
  tablist.setAttribute("role", "tablist");
  tablist.setAttribute("aria-label", "Station views");
  container.appendChild(tablist);
  const panel = el("section", "preview-panel");
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("id", "station-preview-panel");
  panel.setAttribute("tabindex", "0");
  container.appendChild(panel);

  const tabs = STATION_PREVIEW_SCREENS.map((s, index) => {
    const tab = el("button", "preview-tab", s.title);
    tab.setAttribute("type", "button");
    tab.setAttribute("role", "tab");
    tab.setAttribute("id", `station-preview-tab-${s.id}`);
    tab.setAttribute("aria-controls", "station-preview-panel");
    tab.addEventListener("click", whileLive(isLive, () => select(s.id, true)));
    tab.addEventListener("keydown", whileLive(isLive, (event) => {
      const last = STATION_PREVIEW_SCREENS.length - 1;
      const next = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(STATION_PREVIEW_SCREENS[next].id, true);
      if (typeof tabs[next].focus === "function") tabs[next].focus();
    }));
    tablist.appendChild(tab);
    return tab;
  });

  let current = null;
  function select(id, fromUser) {
    const index = Math.max(0, STATION_PREVIEW_SCREENS.findIndex((s) => s.id === id));
    const chosen = STATION_PREVIEW_SCREENS[index];
    if (current === chosen.id) return;
    current = chosen.id;
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index));
      tab.setAttribute("tabindex", i === index ? "0" : "-1");
    });
    panel.setAttribute("aria-labelledby", `station-preview-tab-${chosen.id}`);
    chosen.mount(panel, { data, overview: false });
    if (fromUser && onScreenChange) onScreenChange(chosen.id);
  }
  select(screen, false);
  return { show: (id) => select(id, false) };
}

// ---------------------------------------------------------------- link

// `overview: false` leaves out the "At a glance" answers, for a page that
// already shows them above its tabs.
export function mountLinkScreen(container, { data = sampleData(), overview = true } = {}) {
  container.replaceChildren();
  const { link, nowUnix } = data;
  if (overview) container.appendChild(overviewSection(data));

  const radioCard = card("Radio");
  const r = link.radio;
  if (r.observer === "not_configured") {
    radioCard.appendChild(el("p", "", "Not observed: the Station has no radio observer set up. The radio's state is unknown, not idle."));
  } else if (!r.last_snapshot) {
    radioCard.appendChild(el("p", "", `No reading yet. ${r.consecutive_failures} poll(s) failed.`));
  } else {
    const s = r.last_snapshot;
    const pttText = s.ptt_active === null ? "Unknown (the radio did not answer)" : s.ptt_active ? "Transmitting" : "Off";
    radioCard.appendChild(fields([
      ["Frequency", s.frequency_hz === null ? "Unknown" : `${(s.frequency_hz / 1000).toFixed(1)} kHz`],
      ["Mode", s.mode ?? "Unknown"],
      ["Passband", s.passband_hz === null ? "Unknown" : `${(s.passband_hz / 1000).toFixed(1)} kHz`],
      ["Transmitting (PTT)", pttText],
      ["Reading taken", whenText(s.observed_at_unix, nowUnix)]
    ]));
    if (r.consecutive_failures > 0) {
      radioCard.appendChild(badgeLine("warning", "Stale", `The last ${r.consecutive_failures} reading(s) failed; this is the older reading.`));
    }
  }
  radioCard.appendChild(el("p", "gap-note", "The radio's state says what the radio is doing, not what happened to any message."));
  container.appendChild(radioCard);

  const linkCard = card("Link records (OCP)");
  const spool = link.ocp_spool;
  if (!link.transport_recorder_present || !spool || !spool.state_dir_readable) {
    linkCard.appendChild(el("p", "", "The Station has no link records to read. That does not mean no link happened."));
  } else {
    const rows = [
      ["Stored by the next hop", spool.custody_received],
      ["Taken in from another station", spool.custody_given],
      ["Handed to this Station's mail server", spool.handed_to_postfix]
    ];
    linkCard.appendChild(table(["Record", "Count", "Stored copies", "Latest"], rows.map(([label, k]) => [
      label,
      k.file_present ? String(k.records) : "No file",
      k.custody_stored === undefined ? "Not applicable" : String(k.custody_stored),
      k.latest_record_at_unix === null ? "None" : whenText(k.latest_record_at_unix, nowUnix)
    ])));
    const skipped = rows.reduce((n, [, k]) => n + k.malformed_lines, 0);
    if (skipped > 0) linkCard.appendChild(badgeLine("warning", "Skipped", `${skipped} unreadable line(s) were left out of these counts.`));
    if (rows.some(([, k]) => k.truncated)) linkCard.appendChild(badgeLine("warning", "Partial", "Only the newest records were read; older ones are not counted."));
  }
  linkCard.appendChild(el("p", "gap-note", "A stored copy at the next hop is not delivery. The Station keeps no record of link sessions, so no list of calls is shown."));
  container.appendChild(linkCard);

  for (const warning of link.warnings || []) {
    container.appendChild(badgeLine("warning", "Station warning", warning));
  }

  const gapsCard = card("Not available from the Station yet");
  const list = el("ul", "warning-list");
  for (const gap of link.not_available) list.appendChild(el("li", "warning-item is-info", gap));
  gapsCard.appendChild(list);
  container.appendChild(gapsCard);
}

// ---------------------------------------------------------------- overview

// "At a glance": is mail moving, Grid, what's waiting
// (models/station-overview-model.js). Each answer is words first; the tone
// class only repeats it.
export function overviewSection(data = sampleData()) {
  const { answers } = buildStationOverview({ nowUnix: data.nowUnix, link: data.link, approvals: data.approvals });
  const section = el("section", "station-overview");
  section.setAttribute("aria-labelledby", "station-overview-title");
  const heading = el("h2", "", "At a glance");
  heading.setAttribute("id", "station-overview-title");
  section.appendChild(heading);
  const list = el("dl", "station-overview-answers");
  for (const a of answers) {
    const item = el("div", `station-overview-answer is-${a.tone}`);
    item.setAttribute("data-question", a.id);
    item.appendChild(el("dt", "station-overview-question", a.question));
    item.appendChild(el("dd", "station-overview-value", a.value));
    for (const line of a.details) item.appendChild(el("dd", "station-overview-detail", line));
    list.appendChild(item);
  }
  section.appendChild(list);
  section.appendChild(el("p", "gap-note", "Link and radio detail is below."));
  return section;
}

// ---------------------------------------------------------------- evidence

// One label table for every Desktop view of the trail (link-status-format.js).
export function stepLabel(step) {
  return trailStepLabel(step);
}

export function mountEvidenceScreen(container, { data = sampleData(), selected } = {}) {
  container.replaceChildren();
  container.appendChild(el("p", "page-lead",
    "For a Station operator: what the Station recorded about one message, step by step. Each step is filled only by its own record."));
  const { trails, nowUnix } = data;
  if (!trails.length) {
    container.appendChild(el("p", "", "No messages to show."));
    return;
  }

  const picker = el("div", "preview-picker");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Messages");
  container.appendChild(picker);
  const detail = el("div", "preview-trail");
  detail.setAttribute("aria-live", "polite");
  container.appendChild(detail);

  // Validated trails carry no sender or recipients, so a message is named by
  // its Message-ID (always present on a spool-only trail).
  const buttons = trails.map((t, i) => {
    const b = el("button", "btn btn-sm", t.message_id ?? `Message ${i + 1} (no Message-ID recorded)`);
    b.setAttribute("type", "button");
    b.addEventListener("click", () => show(i));
    picker.appendChild(b);
    return b;
  });

  function show(index) {
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === index)));
    renderTrail(detail, trails[index], nowUnix);
  }
  // `selected` is a Message-ID or an observation id.
  const first = selected === undefined ? -1 : trails.findIndex((t) => t.message_id === selected || t.observation_id === selected);
  show(Math.max(0, first));
}

function queueText(trail) {
  if (trail.currently_present_in_postfix === null) return "Not recorded: this Station's mail queue has no record of this message";
  return trail.currently_present_in_postfix ? "Yes" : "No";
}

function renderTrail(container, trail, nowUnix) {
  container.replaceChildren();
  const box = card("Message");
  box.appendChild(fields([
    ["Message-ID", trail.message_id ?? "No Message-ID recorded"],
    ["In the Station mail queue now", queueText(trail)],
    ["Furthest recorded step", trail.strongest_recorded_step ? stepLabel(trail.strongest_recorded_step) : "None"]
  ]));
  if (!trail.postfix_observation_recorded) {
    box.appendChild(el("p", "gap-note", "Only the Station's OCP link records matched this Message-ID, so only those steps are listed."));
  }

  const list = el("ol", "trail-steps");
  for (const step of trail.steps) {
    const item = el("li", `trail-step ${step.recorded ? "is-recorded" : "is-empty"}`);
    const head = el("div", "trail-step-head");
    head.appendChild(el("span", "trail-step-label", stepLabel(step.step)));
    let badge;
    if (step.recorded) badge = el("span", "badge badge-success", `Recorded ${whenText(step.first_observed_at_unix, nowUnix)}`);
    else if (!step.recorder_exists) badge = el("span", "badge badge-neutral", "Not observable yet");
    else if (!step.recorder_table_present) badge = el("span", "badge badge-neutral", "No record: recorder never ran");
    else badge = el("span", "badge badge-neutral", "No record");
    head.appendChild(badge);
    item.appendChild(head);
    if (step.records_truncated) {
      item.appendChild(el("p", "gap-note", `Partial: the Station listed ${step.record_count} records for this step; ` +
        `only the first ${TRAIL_STEP_RECORD_MAX} were read.`));
    }
    item.appendChild(el("p", "trail-step-text", `Proves: ${step.proves}`));
    item.appendChild(el("p", "trail-step-text", `Does not prove: ${step.does_not_prove}`));
    list.appendChild(item);
  }
  box.appendChild(list);
  box.appendChild(el("p", "gap-note", "An empty step means no record, not a failure. A later step never fills an earlier one."));
  container.appendChild(box);
}

// ---------------------------------------------------------------- approvals

const RULE_LABELS = Object.freeze({
  sender_in_address_book: "Sender is in my address book",
  sender_in_auto_approve_group: "Sender is in my auto-approve group",
  message_under_size_limit: "Message is under the size limit",
  attachments_under_size_limit: "Attachments are under the size limit"
});

const WAITING_LABELS = Object.freeze({
  user_quota: "waiting for your data allowance",
  station_quota: "waiting for the Station's data allowance",
  no_link: "waiting for a radio link",
  queued: "queued"
});

const NOT_CONNECTED = "Preview only: approving needs a paired Station. Nothing is sent from this screen.";

export function itemStateText(item) {
  const by = item.by ? (item.by.by === "rule" ? `by rule: ${own(RULE_LABELS, item.by.rule, item.by.rule)}` : "by you") : "";
  switch (item.state) {
    case "notice_received": return "Waiting for your approval";
    case "approved": return `Approved ${by}, ${own(WAITING_LABELS, item.waiting, item.waiting)}`;
    case "download_in_progress": return `Approved ${by}, downloading ${formatBytes(item.bytes_received)} of ${formatBytes(item.total_bytes)}`;
    case "downloaded": return `Approved ${by}, downloaded`;
    case "declined": return "Declined";
    default: return item.state;
  }
}

export function mountApprovalsScreen(container, { data = sampleData() } = {}) {
  container.replaceChildren();
  container.appendChild(el("p", "page-lead",
    "Mail sent to you arrives as a short notice first. The message itself comes over the radio link only after you, or one of your rules, approve it."));
  const { approvals, rules, approvalEvidence, nowUnix } = data;
  container.appendChild(el("p", "", `Account: ${approvals.account_id}`));

  const pending = approvals.items.filter((i) => i.state === "notice_received");
  const decided = approvals.items.filter((i) => i.state !== "notice_received");

  const pendingCard = card(`Waiting for your approval (${pending.length})`);
  if (!pending.length) {
    pendingCard.appendChild(el("p", "", "Nothing is waiting for your approval."));
  } else {
    pendingCard.appendChild(itemTable(pending, nowUnix, approvalEvidence, true));
  }
  pendingCard.appendChild(el("p", "gap-note", NOT_CONNECTED));
  container.appendChild(pendingCard);

  const decidedCard = card("Already decided");
  if (!decided.length) decidedCard.appendChild(el("p", "", "Nothing decided yet."));
  else decidedCard.appendChild(itemTable(decided, nowUnix, approvalEvidence, false));
  decidedCard.appendChild(el("p", "gap-note",
    "An approved message can still be declined until any of it has come over the link. This preview has no control for that yet."));
  container.appendChild(decidedCard);

  const rulesCard = card("Approve automatically when");
  const fieldset = el("fieldset", "preview-rules");
  fieldset.setAttribute("disabled", "");
  fieldset.appendChild(el("legend", "visually-hidden", "Auto-approve rules"));
  for (const [key, label] of Object.entries(RULE_LABELS)) {
    const row = el("label", "preview-rule");
    const box = el("input");
    box.setAttribute("type", "checkbox");
    box.setAttribute("disabled", "");
    if (rules.rules[key]) box.setAttribute("checked", "");
    box.checked = Boolean(rules.rules[key]);
    row.appendChild(box);
    row.appendChild(el("span", "", ` ${label}`));
    fieldset.appendChild(row);
  }
  rulesCard.appendChild(fieldset);
  const limits = rules.size_limits;
  if (limits.message_bytes === null || limits.attachment_bytes === null) {
    rulesCard.appendChild(el("p", "gap-note", "The network has not set size limits yet, so the two size rules never approve anything."));
  }
  rulesCard.appendChild(el("p", "gap-note", "Rules only approve. Turning a rule off does not withdraw approvals already made."));
  container.appendChild(rulesCard);
}

function itemTable(items, nowUnix, approvalEvidence, withActions) {
  const headers = withActions ? ["From", "Size", "Decision", "History"] : ["From", "Size", "State", "History"];
  const t = el("table", "data-table");
  const head = el("thead");
  const headRow = el("tr");
  for (const h of headers) headRow.appendChild(el("th", "", h));
  head.appendChild(headRow);
  t.appendChild(head);
  const body = el("tbody");
  for (const item of items) {
    const row = el("tr");
    row.appendChild(el("td", "", item.notice.sender));
    row.appendChild(el("td", "is-nowrap", sizeText(item.notice)));
    const third = el("td");
    if (withActions) {
      // Q44 (#310, #323): a message waiting for approval is offered inbound
      // mail (the notice is here, no bytes are moving), so it reads INCOMING.
      // It comes first, so the buttons and their labels are unchanged.
      third.appendChild(directionNode("incoming", "offered"));
      third.appendChild(el("span", "", " "));
      // Q44 (#332): the kind is its own label; these rows are always mail.
      third.appendChild(kindNode("mail"));
      third.appendChild(el("span", "", " "));
      for (const label of ["Approve", "Decline"]) {
        const b = el("button", label === "Approve" ? "btn btn-sm btn-primary" : "btn btn-sm", label);
        b.setAttribute("type", "button");
        b.setAttribute("disabled", "");
        b.setAttribute("title", NOT_CONNECTED);
        b.setAttribute("aria-label", `${label} mail from ${item.notice.sender} (preview, not available)`);
        third.appendChild(b);
      }
    } else if (item.state === "download_in_progress" || item.state === "approved") {
      // DT-10: an inbound transfer names its direction in words beside an
      // arrow. Q44 (#310): by stage, so an approved message still waiting
      // for the link reads INCOMING and one downloading now reads RECEIVING.
      third.appendChild(directionNode("incoming", item.state === "download_in_progress" ? "moving" : "queued"));
      third.appendChild(el("span", "", " "));
      third.appendChild(kindNode("mail"));
      third.appendChild(el("span", "", ` ${itemStateText(item)}`));
    } else {
      third.textContent = itemStateText(item);
    }
    row.appendChild(third);
    const hist = el("td");
    hist.appendChild(historyDetails(approvalEvidence(item.fingerprint), nowUnix));
    row.appendChild(hist);
    body.appendChild(row);
  }
  t.appendChild(body);
  return t;
}

function historyDetails(evidence, nowUnix) {
  const details = el("details", "preview-history");
  details.appendChild(el("summary", "", "Show"));
  const list = el("ol", "preview-history-list");
  for (const e of evidence ? evidence.evidence : []) {
    let text = e.to_state === "notice_received" ? "Notice arrived" : `${stateWord(e.from_state)} → ${stateWord(e.to_state)}`;
    if (e.approved_by === "rule") text += ` (rule: ${own(RULE_LABELS, e.rule, e.rule)})`;
    else if (e.approved_by === "user") text += " (by you)";
    // `actor` is an internal principal string, not a name for people: not shown.
    list.appendChild(el("li", "", `${text}, ${whenText(e.at_unix, nowUnix)}`));
  }
  details.appendChild(list);
  return details;
}

const STATE_WORDS = Object.freeze({
  notice_received: "Waiting", approved: "Approved", download_in_progress: "Downloading",
  downloaded: "Downloaded", declined: "Declined"
});

/** One word for an approval state; one it does not know is shown as sent (#393). */
export function stateWord(state) {
  return own(STATE_WORDS, state, String(state));
}

// ---------------------------------------------------------------- helpers

function sampleNotice() {
  const notice = el("div", "notice notice-fixture");
  notice.setAttribute("role", "note");
  notice.appendChild(el("span", "badge badge-fixture", "Sample data"));
  notice.appendChild(el("span", "",
    "These screens show invented sample data in the shape the Station reports it. Nothing here was read from a Station, and nothing on these screens sends anything."));
  return notice;
}

export function formatBytes(bytes) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function sizeText(notice) {
  const attached = notice.attachment_bytes.reduce((a, b) => a + b, 0);
  const total = formatBytes(notice.message_bytes + attached);
  const n = notice.attachment_bytes.length;
  return n ? `${total} (${n} attachment${n === 1 ? "" : "s"})` : total;
}

export function whenText(unix, nowUnix) {
  const iso = new Date(unix * 1000).toISOString().slice(11, 16);
  const age = Math.max(0, nowUnix - unix);
  const ageText = age < 60 ? `${age} s` : age < 3600 ? `${Math.floor(age / 60)} min` : `${Math.floor(age / 3600)} h ${Math.floor((age % 3600) / 60)} min`;
  return `${iso} UTC (${ageText} ago)`;
}

function card(title) {
  const node = el("div", "card");
  node.appendChild(el("h2", "", title));
  return node;
}

function fields(pairs) {
  const grid = el("dl", "field-grid");
  for (const [label, value] of pairs) {
    const f = el("div", "field");
    f.appendChild(el("dt", "field-label", label));
    f.appendChild(el("dd", "field-value", value));
    grid.appendChild(f);
  }
  return grid;
}

function table(headers, rows) {
  const t = el("table", "data-table");
  const head = el("thead");
  const headRow = el("tr");
  for (const h of headers) headRow.appendChild(el("th", "", h));
  head.appendChild(headRow);
  t.appendChild(head);
  const body = el("tbody");
  for (const cells of rows) {
    const row = el("tr");
    for (const c of cells) row.appendChild(el("td", "", c));
    body.appendChild(row);
  }
  t.appendChild(body);
  return t;
}

function badgeLine(kind, label, text) {
  const line = el("p", "preview-badge-line");
  line.appendChild(el("span", `badge badge-${kind}`, label));
  line.appendChild(el("span", "", ` ${text}`));
  return line;
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
