// Allow-list validators for the Station read-only link/radio status and
// evidence-trail responses (oceanmail-station docs/STATION_STATUS_API.md).
// Validation, not authorization: Station enforces permissions. Unknown fields
// are dropped, results are frozen, and nothing missing is filled in. An empty
// evidence step stays empty here and in every renderer.

// Step order as the Station serves it (oceanmail-station status_api.rs
// TRAIL_STEPS). Order is presentation only; no step implies another.
export const TRAIL_STEPS = Object.freeze([
  "ocp_custody_given",
  "handed_to_postfix",
  "accepted_into_station_postfix",
  "left_postfix_queue",
  "sent_over_link",
  "ocp_custody_received_by_next_hop",
  "remote_mailbox_receipt_observed",
  "returned_remote_receipt_observed",
  "read_by_recipient"
]);
// The three steps read from the OCP spool. A spool-only trail lists only these.
export const OCP_TRAIL_STEPS = Object.freeze([
  "ocp_custody_given",
  "handed_to_postfix",
  "ocp_custody_received_by_next_hop"
]);
const OCP_STEPS = new Set(OCP_TRAIL_STEPS);
const OCP_CUSTODY_STEPS = new Set(["ocp_custody_given", "ocp_custody_received_by_next_hop"]);
// Steps the Station has no recorder for: always empty.
const NO_RECORDER = new Set([
  "sent_over_link",
  "remote_mailbox_receipt_observed",
  "returned_remote_receipt_observed",
  "read_by_recipient"
]);
const OCP_CUSTODY_STATUSES = new Set([0, 1, 2]); // stored, mismatch, refused
const OCP_JOINS = new Set(["message_id", "queue_id", "fingerprint"]);
const QUEUE_EVENTS = new Set(["left_postfix_queue", "reappeared"]);
const ATTEMPT_STATES = new Set(["no_finish_recorded", "process_exit_success", "process_exit_failure"]);
const OBSERVERS = new Set(["not_configured", "rigctld_read_only"]);

export class StatusSchemaError extends Error {
  constructor() {
    super("Station status response failed validation");
    this.code = "invalid_response";
  }
}
const fail = () => { throw new StatusSchemaError(); };

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v, max = 1024) => (typeof v === "string" && v.length <= max ? v : fail());
const optStr = (v, max) => (v === null || v === undefined ? null : str(v, max));
const int = (v) => (Number.isSafeInteger(v) ? v : fail());
const optInt = (v) => (v === null || v === undefined ? null : int(v));
const bool = (v) => (typeof v === "boolean" ? v : fail());
const optBool = (v) => (v === null || v === undefined ? null : bool(v));
const arr = (v, max = 1000) => (Array.isArray(v) && v.length <= max ? v : fail());

function radio(value) {
  if (!isObj(value) || !OBSERVERS.has(value.observer)) fail();
  const snap = value.last_snapshot;
  return Object.freeze({
    observer: value.observer,
    last_attempt_at_unix: optInt(value.last_attempt_at_unix),
    last_success_at_unix: optInt(value.last_success_at_unix),
    consecutive_failures: int(value.consecutive_failures),
    last_error: optStr(value.last_error, 512),
    last_snapshot_age_seconds: optInt(value.last_snapshot_age_seconds),
    last_snapshot: snap === null || snap === undefined ? null : Object.freeze({
      observed_at_unix: int(snap.observed_at_unix),
      frequency_hz: optInt(snap.frequency_hz),
      mode: optStr(snap.mode, 16),
      passband_hz: optInt(snap.passband_hz),
      ptt_active: optBool(snap.ptt_active),
      command_errors: Object.freeze(arr(snap.command_errors, 16).map((e) => str(e, 128)))
    }),
    note: str(value.note)
  });
}

const count = (v) => (int(v) >= 0 ? v : fail());

// One OCP spool file summary (status_api.rs OcpKindSummary). Counts cover only
// the lines Station read. custody_stored exists for custody files only.
function ocpKind(v, custody) {
  if (!isObj(v)) fail();
  const records = count(v.records);
  const fileOk = bool(v.file_present);
  let stored = null;
  if (custody) {
    stored = v.custody_stored === null || v.custody_stored === undefined ? null : count(v.custody_stored);
    if (stored !== null && stored > records) fail();
  } else if (v.custody_stored !== undefined) {
    fail();
  }
  const latest = optInt(v.latest_record_at_unix);
  // No file, nothing read. A time exists exactly when a record was read.
  if (!fileOk && (records > 0 || count(v.malformed_lines) > 0)) fail();
  if ((latest !== null) !== (records > 0)) fail();
  return Object.freeze({
    file_present: fileOk,
    records,
    custody_stored: stored,
    malformed_lines: count(v.malformed_lines),
    truncated: bool(v.truncated),
    latest_record_at_unix: latest
  });
}

// Aggregate OCP spool counts. A Station from before the OCP link view sends
// no ocp_spool: that stays null ("not reported"), never zero counts.
function ocpSpool(v, recorderPresent) {
  if (v === null || v === undefined) return null;
  if (!isObj(v)) fail();
  const readable = bool(v.state_dir_readable);
  // Station sets transport_recorder_present from the same directory check.
  if (readable !== recorderPresent) fail();
  const view = Object.freeze({
    state_dir_readable: readable,
    custody_received: ocpKind(v.custody_received, true),
    custody_given: ocpKind(v.custody_given, true),
    handed_to_postfix: ocpKind(v.handed_to_postfix, false),
    max_bytes_read_per_file: count(v.max_bytes_read_per_file),
    max_lines_read_per_file: count(v.max_lines_read_per_file)
  });
  if (!readable && [view.custody_received, view.custody_given, view.handed_to_postfix]
    .some((k) => k.file_present)) fail();
  return view;
}

// Fixed Station texts. Missing (older Station) stays null, not "no warnings".
const warnings = (v) => (v === null || v === undefined
  ? null
  : Object.freeze(arr(v, 16).map((w) => str(w, 1024))));

const SESSION_SIDES = new Set(["placed", "answered"]);
const UNKNOWN_SESSION = Object.freeze({ state: "unknown" });

// A part of `whole`: no more bytes than were asked for.
const part = (v, whole) => (count(v) <= whole ? v : fail());

function transferSide(v, bytes) {
  if (v === null) return null;
  if (!isObj(v)) fail();
  const wanted = count(v.wanted_bytes);
  return Object.freeze({
    items: count(v.items),
    wanted_bytes: wanted,
    elapsed_s: count(v.elapsed_s),
    ...bytes(v, wanted)
  });
}

// The OCP session that runs now (station #810). null: this Station does not
// report sessions. "none": it shows none. "unknown": its record is out of
// date, damaged, or not one this version reads. It is a display, and its byte
// totals come from the other Station's offers, so a strange value makes only
// the session unknown and never fails the whole link read.
function liveSession(value) {
  const v = value.session;
  if (v === undefined) return null;
  if (value.session_error !== undefined && value.session_error !== null) return UNKNOWN_SESSION;
  if (v === null) return Object.freeze({ state: "none" });
  try {
    if (!isObj(v) || v.state !== "running" || !SESSION_SIDES.has(v.side)) return UNKNOWN_SESSION;
    return Object.freeze({
      state: "running",
      side: v.side,
      started_at_unix: int(v.started_unix),
      updated_at_unix: int(v.updated_unix),
      phase: str(v.phase, 32),
      receiving: transferSide(v.receiving, (r, wanted) => ({ received_bytes: part(r.received_bytes, wanted) })),
      sending: transferSide(v.sending, (s, wanted) => ({
        handed_to_modem_bytes: part(s.handed_to_modem_bytes, wanted),
        peer_reported_bytes: s.peer_reported_bytes === null ? null : part(s.peer_reported_bytes, wanted)
      })),
      modem_backlog_bytes: v.modem_backlog_bytes === null ? null : count(v.modem_backlog_bytes)
    });
  } catch (error) {
    if (error instanceof StatusSchemaError) return UNKNOWN_SESSION;
    throw error;
  }
}

export function parseLinkSummary(value) {
  if (!isObj(value) || value.source !== "station-sqlite-transport-evidence") fail();
  const recorderPresent = bool(value.transport_recorder_present);
  return Object.freeze({
    observed_at_unix: int(value.observed_at_unix),
    transport_recorder_present: recorderPresent,
    ocp_spool: ocpSpool(value.ocp_spool, recorderPresent),
    warnings: warnings(value.warnings),
    remote_systems: Object.freeze(arr(value.remote_systems).map((s) => {
      if (!isObj(s)) fail();
      return Object.freeze({
        remote_system: str(s.remote_system, 512),
        attempts_recorded: int(s.attempts_recorded),
        attempts_without_finish: int(s.attempts_without_finish),
        last_started_at_unix: int(s.last_started_at_unix),
        last_finished_at_unix: optInt(s.last_finished_at_unix),
        last_process_success_at_unix: optInt(s.last_process_success_at_unix),
        last_process_failure_at_unix: optInt(s.last_process_failure_at_unix),
        last_progress_at_unix: optInt(s.last_progress_at_unix)
      });
    })),
    radio: radio(value.radio),
    session: liveSession(value),
    not_available: Object.freeze(arr(value.not_available, 32).map((g) => str(g, 512))),
    note: str(value.note)
  });
}

// GET /api/v1/link/outbound-queue/summary (Station #133 AC 6, served since
// Station #412): the whole OCP outbound queue in one line, no peer names.
// Evidence level "queued": an item counted here has not crossed the link, and
// a count that goes down is not proof of delivery. State "unknown" means the
// Station could not read its queue: counts are null there, never zero, and a
// response that mixes the two is rejected.
export function parseOutboundQueueSummary(value) {
  if (!isObj(value) || value.source !== "ocp-spool:out" || value.evidence_level !== "queued") fail();
  const observedAt = int(value.observed_at_unix);
  const note = str(value.note);
  const counts = [value.item_count, value.total_bytes, value.oldest_item_queued_at_unix,
    value.oldest_item_age_seconds];
  if (value.state === "unknown") {
    if (counts.some((c) => c !== null)) fail();
    return Object.freeze({
      state: "unknown", reason: str(value.reason, 512), item_count: null, total_bytes: null,
      oldest_item_queued_at_unix: null, oldest_item_age_seconds: null, observed_at_unix: observedAt, note
    });
  }
  if (value.state !== "known") fail();
  const items = count(value.item_count);
  const oldest = optInt(value.oldest_item_queued_at_unix);
  const age = value.oldest_item_age_seconds === null ? null : count(value.oldest_item_age_seconds);
  // No oldest item in an empty queue. A queued item whose time the Station
  // could not read leaves it null, so a count does not need one.
  if ((oldest !== null && items === 0) || (age !== null) !== (oldest !== null)) fail();
  return Object.freeze({
    state: "known", reason: null, item_count: items, total_bytes: count(value.total_bytes),
    oldest_item_queued_at_unix: oldest, oldest_item_age_seconds: age, observed_at_unix: observedAt, note
  });
}

// GET /api/v1/accounts/{account_id}/sent (Station status_api.rs account_sent):
// one account's own outbound messages, bound by the Postfix policy service at
// submission (SMTP AUTH). Rows carry no sender, recipients or subject. A
// response for another account, a step name Desktop does not know, or a step
// the Station has no recorder for (NO_RECORDER), is rejected rather than
// shown; a missing step stays null, never inferred.
const TRAIL_STEP_SET = new Set(TRAIL_STEPS);
// The most messages one per-account Sent read can ask for (Station clamps
// ?limit= to this). Without ?limit= the Station sends its default 50, newest
// first, so every Desktop reader asks for this many explicitly (#262).
export const ACCOUNT_SENT_MAX = 500;

export function parseAccountSent(value, accountId) {
  if (!isObj(value) || value.source !== "station-sqlite-evidence") fail();
  if (typeof accountId !== "string" || value.account_id !== accountId) fail();
  return Object.freeze({
    account_id: value.account_id,
    binding_source: str(value.binding_source, 128),
    messages: Object.freeze(arr(value.messages, ACCOUNT_SENT_MAX).map((m) => {
      if (!isObj(m)) fail();
      const step = m.strongest_recorded_step;
      if (step !== null && step !== undefined && (!TRAIL_STEP_SET.has(step) || NO_RECORDER.has(step))) fail();
      return Object.freeze({
        observation_id: str(m.observation_id, 512),
        message_id: optStr(m.message_id, 998),
        strongest_recorded_step: step ?? null,
        currently_present_in_postfix: bool(m.currently_present_in_postfix),
        // The next three are null from a Station that doesn't send them yet.
        submitted_at_unix: optInt(m.submitted_at_unix),
        // null: unknown, never "not waiting".
        waiting_for_link: m.waiting_for_link === null || m.waiting_for_link === undefined
          ? null : bool(m.waiting_for_link),
        next_hop_answer: nextHopAnswer(m.next_hop_answer)
      });
    })),
    note: str(value.note)
  });
}

// What the next hop answered for a message: custody stored (0), or a mismatch
// (1) or refusal (2). `text` is the Station's own wording, peer included.
function nextHopAnswer(value) {
  if (value === null || value === undefined) return null;
  if (!isObj(value) || !OCP_CUSTODY_STATUSES.has(value.status)) fail();
  return Object.freeze({
    observed_at_unix: int(value.observed_at_unix),
    status: value.status,
    peer_authenticated: bool(value.peer_authenticated),
    text: str(value.text)
  });
}

// GET /api/v1/devices/self/accounts. Permissions stay as the Station names
// them; nothing here grants anything.
export function parseAccountGrants(value) {
  if (!isObj(value)) fail();
  return Object.freeze(arr(value.account_grants, 500).map((g) => {
    if (!isObj(g)) fail();
    return Object.freeze({
      accountId: str(g.account_id, 128),
      permissions: Object.freeze(arr(g.permissions, 32).map((p) => str(p, 64)))
    });
  }));
}

// Station docs/DELIVERY_APPROVAL_API.md "Item JSON".
const APPROVAL_STATES = new Set(["notice_received", "approved", "download_in_progress", "downloaded", "declined"]);

function approvalItem(item) {
  if (!isObj(item) || !APPROVAL_STATES.has(item.state) || !isObj(item.notice) ||
      typeof item.fingerprint !== "string" || !/^[0-9a-f]{32}$/.test(item.fingerprint)) fail();
  const approved = item.state !== "notice_received" && item.state !== "declined";
  if (approved && !(isObj(item.by) && (item.by.by === "user" || item.by.by === "rule"))) fail();
  const moving = item.state === "download_in_progress";
  return Object.freeze({
    fingerprint: item.fingerprint,
    sender: str(item.notice.sender, 998),
    // The whole message, attachments included.
    message_bytes: count(item.notice.message_bytes),
    attachment_bytes: Object.freeze(arr(item.notice.attachment_bytes, 1000).map(count)),
    state: item.state,
    rule: approved && item.by.by === "rule" ? str(item.by.rule, 128) : null,
    waiting: item.state === "approved" ? str(item.waiting, 128) : null,
    bytes_received: moving ? count(item.bytes_received) : null,
    total_bytes: moving || item.state === "downloaded" ? count(item.total_bytes) : null
  });
}

export function parseApprovals(value, accountId) {
  if (!isObj(value) || typeof accountId !== "string" || value.account_id !== accountId) fail();
  return Object.freeze({
    account_id: value.account_id,
    items: Object.freeze(arr(value.items, 10000).map(approvalItem))
  });
}

// The answer to an approval or a refusal: the same item, changed.
export function parseApprovalItem(value, accountId, fingerprint) {
  if (!isObj(value) || value.account_id !== accountId) fail();
  const item = approvalItem(value.item);
  if (item.fingerprint !== fingerprint) fail();
  return item;
}

export function parseAttempts(value) {
  if (!isObj(value) || value.source !== "station-sqlite-transport-evidence") fail();
  return Object.freeze(arr(value.attempts, 500).map((a) => {
    if (!isObj(a) || !ATTEMPT_STATES.has(a.recorded_state)) fail();
    return Object.freeze({
      attempt_id: str(a.attempt_id, 512),
      remote_system: str(a.remote_system, 512),
      adapter: str(a.adapter, 128),
      started_at_unix: int(a.started_at_unix),
      finished_at_unix: optInt(a.finished_at_unix),
      process_exit_code: optInt(a.process_exit_code),
      recorded_state: a.recorded_state,
      mapped_jobs_queued_at_start: int(a.mapped_jobs_queued_at_start),
      event_count: arr(a.events, 10000).length
    });
  }));
}

// One OCP spool record of a trail step. Fingerprint and peer are dropped:
// nothing here renders them. `fills` says whether this record alone can make
// its step recorded (status_api.rs ocp_trail_step).
function ocpRecord(r, step) {
  if (!isObj(r) || !OCP_JOINS.has(r.joined_by)) fail();
  const custody = OCP_CUSTODY_STEPS.has(step);
  const status = custody ? int(r.status) : null;
  if (custody && !OCP_CUSTODY_STATUSES.has(status)) fail();
  if (r.message_id_conflict !== undefined && r.message_id_conflict !== true) fail();
  const conflict = r.message_id_conflict === true;
  return Object.freeze({
    observed_at_unix: int(r.observed_at_unix),
    status,
    joined_by: r.joined_by,
    message_id_conflict: conflict,
    fills: !conflict && (!custody || status === 0)
  });
}

// The most records of one trail step that Desktop reads (#265). The Station
// can list more; the rest of that step is left out and the step is marked
// records_truncated, so one busy step never hides the other steps.
export const TRAIL_STEP_RECORD_MAX = 1000;

function trailStep(s, expectedStep) {
  if (!isObj(s) || s.step !== expectedStep) fail();
  const step = s.step;
  const recorded = bool(s.recorded);
  if (!Array.isArray(s.records)) fail();
  const totalRecords = s.records.length;
  const truncated = totalRecords > TRAIL_STEP_RECORD_MAX;
  const records = truncated ? s.records.slice(0, TRAIL_STEP_RECORD_MAX) : s.records;
  const first = optInt(s.first_observed_at_unix);
  const recorderExists = bool(s.recorder_exists);
  // A recorded step has a time; an empty step has none. A step without a
  // recorder is never recorded and carries no records.
  if (recorded !== (first !== null)) fail();
  if (NO_RECORDER.has(step) && (recorded || recorderExists || totalRecords)) fail();
  let ocp = Object.freeze([]);
  let reappeared = 0;
  if (OCP_STEPS.has(step)) {
    // Recorded only by a record that fills the step. An empty OCP step may
    // still list records, but only ones that name a different Message-ID.
    // When truncated, the filling record may be among those left out, so
    // only the checks the records read can decide are made.
    ocp = Object.freeze(records.map((r) => ocpRecord(r, step)));
    const fills = ocp.some((r) => r.fills);
    if (truncated ? (!recorded && fills) : recorded !== fills) fail();
    if (!recorded && ocp.some((r) => !r.message_id_conflict)) fail();
  } else {
    if (recorded !== totalRecords > 0) fail();
    if (step === "left_postfix_queue") {
      // A 'reappeared' row alone is not a departure.
      const events = records.map((r) => (isObj(r) && QUEUE_EVENTS.has(r.event_type) ? r.event_type : fail()));
      if (recorded && !truncated && !events.includes("left_postfix_queue")) fail();
      reappeared = events.filter((e) => e === "reappeared").length;
    }
  }
  return Object.freeze({
    step,
    recorded,
    first_observed_at_unix: first,
    record_count: totalRecords,
    records_truncated: truncated,
    recorder_exists: recorderExists,
    recorder_table_present: bool(s.recorder_table_present),
    ocp_records: ocp,
    reappeared_count: reappeared,
    proves: str(s.proves),
    does_not_prove: str(s.does_not_prove)
  });
}

// Accepts both trail sources the Station serves:
// - "station-sqlite-evidence": an observed Postfix job, all nine steps;
// - "ocp-spool-only": the vessel-wide Message-ID lookup found no observation
//   but the OCP spool has records; only the three OCP steps, no queue id.
// Sender and recipients (and a per-account submission_account) are dropped.
export function parseEvidenceTrail(value) {
  if (!isObj(value)) fail();
  const spoolOnly = value.source === "ocp-spool-only";
  if (!spoolOnly && value.source !== "station-sqlite-evidence") fail();
  const order = spoolOnly ? OCP_TRAIL_STEPS : TRAIL_STEPS;
  const steps = arr(value.steps, order.length);
  if (steps.length !== order.length) fail();
  const parsed = steps.map((s, index) => trailStep(s, order[index]));
  const strongest = value.strongest_recorded_step ?? null;
  const expected = [...parsed].reverse().find((s) => s.recorded)?.step ?? null;
  if (strongest !== expected) fail();
  if (spoolOnly) {
    // Station answers spool-only only when an OCP step is recorded.
    if (strongest === null || value.observation_id !== null ||
        value.postfix_observation_recorded !== false) fail();
    return Object.freeze({
      source: value.source,
      postfix_observation_recorded: false,
      observation_id: null,
      message_id: str(value.message_id, 998),
      postfix_queue_id: null,
      currently_present_in_postfix: null,
      strongest_recorded_step: strongest,
      steps: Object.freeze(parsed),
      note: str(value.note)
    });
  }
  return Object.freeze({
    source: value.source,
    postfix_observation_recorded: true,
    observation_id: str(value.observation_id, 512),
    message_id: optStr(value.message_id, 998),
    postfix_queue_id: str(value.postfix_queue_id, 128),
    currently_present_in_postfix: bool(value.currently_present_in_postfix),
    strongest_recorded_step: strongest,
    steps: Object.freeze(parsed),
    note: str(value.note)
  });
}
