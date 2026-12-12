// Pure model for the top of the Station page: the three operator questions
// answered before any OCP or radio detail (DT-18). No DOM/browser
// dependency so it is directly unit testable.
//
// Design source: the Station overview answers practical operator questions
// before protocol details (0.1-prototype@5761fdf, USER-INTERFACE-DESIGN.md:227;
// oceanmail-project docs/requirements/station-ui-traceability.md UI-62,
// UI-04). The three answers are "Is mail moving?", "Grid" and
// "What's waiting?".
//
// Truthfulness rules (AGENTS.md "Evidence and Station/API boundaries"):
//  - Mail moving: only the Station's OCP spool records say mail moved. Their
//    newest time (`latest_record_at_unix`) covers records of any status,
//    refusals included, so it is named "newest custody record" with the
//    stored count beside it, never "stored a copy"; only the hand-off to
//    this Station's mail server is a hand-off. The answer is the time of the
//    newest record, never "Yes", and a stored copy at the next hop is not
//    delivery. With no
//    records the answer is "not reported", never "No": the Station keeps no
//    record of link sessions. The radio reading is not message evidence and
//    is not used here.
//  - Grid: "Not reported". The Station serves no Grid freshness field
//    (`grid_peer_state` is in `not_available`, `remote_systems` is always
//    empty), the same as the link status bar (link-status-bar-model.js).
//    Primary's Grid ruling (squad-ops #3): never "connected", "last contact"
//    or "no contact recorded"; if a time is shown later, it reads "last
//    custody record HH:MMZ", because a custody record is not proof of
//    contact.
//  - What's waiting: incoming notices waiting for the operator's approval,
//    and approved items not yet over the link, from the account's approvals
//    list. The outgoing queue is "not reported": no outbound-queue read is
//    made here.

import { formatMinutesAgo } from "./link-status-bar-model.js";

export const OVERVIEW_QUESTION_IDS = Object.freeze(["moving", "grid", "waiting"]);

function answer(id, question, value, tone, details) {
  return Object.freeze({ id, question, value, tone, details: Object.freeze(details) });
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// Newest record time of one spool kind, or null.
function latest(kind) {
  return kind && kind.file_present && typeof kind.latest_record_at_unix === "number" ? kind.latest_record_at_unix : null;
}

// " (13 of 14 stored)" when the Station gives a stored count, else "".
function storedText(kind) {
  return typeof kind.custody_stored === "number" && typeof kind.records === "number"
    ? ` (${kind.custody_stored} of ${kind.records} stored)`
    : "";
}

function movingAnswer(link, nowUnix) {
  const q = "Is mail moving?";
  const spool = link && link.ocp_spool;
  if (!link || !link.transport_recorder_present || !spool || !spool.state_dir_readable) {
    return answer("moving", q, "Not reported", "none", [
      "The Station has no link records to read. That does not mean mail is stuck."
    ]);
  }
  // `latest_record_at_unix` is the newest record of ANY status, refusals
  // (CUSTODY 2) included, so a time is named as a custody record, never as
  // a stored copy. Only `custody_stored` counts stored ones.
  const out = latest(spool.custody_received);
  const given = latest(spool.custody_given);
  const handed = latest(spool.handed_to_postfix);
  const details = [
    out === null
      ? "Outgoing: no custody records from the next hop."
      : `Outgoing: newest custody record from the next hop ${formatMinutesAgo(nowUnix, out)}${storedText(spool.custody_received)}.`,
    given === null
      ? "Incoming: no custody records with another station."
      : `Incoming: newest custody record with another station ${formatMinutesAgo(nowUnix, given)}${storedText(spool.custody_given)}.`,
    handed === null
      ? "Incoming: no record of mail handed to this Station's mail server."
      : `Incoming: last handed to this Station's mail server ${formatMinutesAgo(nowUnix, handed)}.`
  ];
  // The Station's caps cut OLDER lines and keep the newest (`truncated`),
  // so truncation leaves the newest time right but the counts short. An
  // unreadable line (`malformed_lines`) could be the newest one.
  const kinds = [spool.custody_received, spool.custody_given, spool.handed_to_postfix];
  if (kinds.some((k) => k && k.malformed_lines > 0)) {
    details.push("Some link records could not be read, so a newer one may be missing.");
  }
  if (kinds.some((k) => k && k.truncated)) {
    details.push("Only the newest records were read; the counts leave out older ones.");
  }
  if (out === null && given === null && handed === null) {
    details.push("The Station keeps no record of link sessions, so this is not proof that nothing moved.");
    return answer("moving", q, "No link records yet", "none", details);
  }
  // The headline is a link record: OCP custody only. The hand-off to this
  // Station's mail server is local and stays in the detail.
  if (out === null && given === null) {
    details.push("The Station keeps no record of link sessions, so this is not proof that nothing moved.");
    return answer("moving", q, "No custody records yet", "none", details);
  }
  details.push("A custody record can be a refusal; the stored count shows copies kept. A stored copy at the next hop is not delivery.");
  const newest = Math.max(...[out, given].filter((t) => t !== null));
  return answer("moving", q, `Last link record ${formatMinutesAgo(nowUnix, newest)}`, "info", details);
}

function gridAnswer() {
  return answer("grid", "Grid", "Not reported", "none", [
    "The Station does not report the Grid yet, so no time can be shown."
  ]);
}

function waitingAnswer(approvals) {
  const q = "What's waiting?";
  const queueLine = "Outgoing queue: not reported on this page.";
  if (!approvals || !Array.isArray(approvals.items)) {
    return answer("waiting", q, "Not reported", "none", [
      "Incoming mail waiting for approval: not reported.",
      queueLine
    ]);
  }
  const count = (state) => approvals.items.filter((i) => i && i.state === state).length;
  const toApprove = count("notice_received");
  const notOver = count("approved") + count("download_in_progress");
  const details = [
    toApprove === 0
      ? "Nothing waiting for your approval."
      : `${plural(toApprove, "incoming message", "incoming messages")} waiting for your approval.`,
    notOver === 0
      ? "No approved mail still to come over the link."
      : `${plural(notOver, "approved message", "approved messages")} not yet fully over the link.`,
    queueLine
  ];
  const value = toApprove > 0 ? `${toApprove} to approve` : notOver > 0 ? `${notOver} approved, not yet here` : "Nothing to approve";
  return answer("waiting", q, value, toApprove > 0 ? "attention" : "info", details);
}

/**
 * @param {object} input
 * @param {number} input.nowUnix
 * @param {object|null} input.link - /api/v1/link summary, or null if not read
 * @param {object|null} input.approvals - approvals list (`items` with
 *   `state`), or null if not read
 * @returns {{ answers: object[] }} answers in OVERVIEW_QUESTION_IDS order
 */
export function buildStationOverview({ nowUnix, link = null, approvals = null }) {
  return Object.freeze({
    answers: Object.freeze([movingAnswer(link, nowUnix), gridAnswer(), waitingAnswer(approvals)])
  });
}
