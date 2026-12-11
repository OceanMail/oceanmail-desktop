// SAMPLE DATA FOR THE DESKTOP PREVIEW ONLY. Never read from a Station and
// never shown without the "Sample data" notice (views/station-preview-view.js).
//
// Shaped like the Station's current read APIs so the preview screens can
// later read the real routes without a redesign:
//  - link/radio status and the per-message evidence trail:
//    oceanmail-station docs/STATION_STATUS_API.md
//    (GET /api/v1/link, GET /api/v1/messages/evidence?message_id=)
//  - approve-before-transit: oceanmail-station docs/DELIVERY_APPROVAL_API.md
//    (GET /api/v1/accounts/{account_id}/approvals?state=,
//     GET .../approvals/{fingerprint}/evidence, GET .../approval-rules)
//
// Addresses use the reserved example.test domain. Every value is invented.
// Each function returns a fresh copy, so a screen cannot change another
// screen's data.

// The moment the sample "Station" answered. All other times are before it.
export const SAMPLE_NOW_UNIX = 1765440000;
const ago = (seconds) => SAMPLE_NOW_UNIX - seconds;

// Step order and texts as the Station serves them (status_api.rs SPECS).
export const STATION_TRAIL_STEPS = Object.freeze([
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

// Steps the Station has no recorder for: always empty.
export const NO_RECORDER_STEPS = Object.freeze([
  "sent_over_link",
  "remote_mailbox_receipt_observed",
  "returned_remote_receipt_observed",
  "read_by_recipient"
]);

// The three steps read from the OCP spool, in the Station's order. A
// spool-only trail lists only these.
export const STATION_OCP_STEPS = Object.freeze(["ocp_custody_given", "handed_to_postfix", "ocp_custody_received_by_next_hop"]);
const OCP_STEPS = new Set(STATION_OCP_STEPS);

const STEP_TEXT = {
  ocp_custody_given: [
    "This Station took fingerprint-verified durable custody of the item from an OCP peer (custody-given.jsonl, status stored).",
    "Delivery, mailbox receipt or reading."
  ],
  handed_to_postfix: [
    "The OCP link handed the received item to the local Postfix (handed-to-postfix.jsonl).",
    "Delivery, mailbox receipt or reading: a local hand-off only."
  ],
  accepted_into_station_postfix: [
    "The Station queue observer saw this job in the local Postfix queue.",
    "Any transmission, transfer or delivery."
  ],
  left_postfix_queue: [
    "The job disappeared from the local Postfix queue between two observations.",
    "Why it left: not handoff, transmission, delivery or success."
  ],
  sent_over_link: [
    "Nothing: Station has no per-message transmission recorder.",
    "Always empty until a per-message link recorder exists."
  ],
  ocp_custody_received_by_next_hop: [
    "The next hop reported fingerprint-verified durable custody of the item (custody-received.jsonl, status stored).",
    "Delivery, mailbox receipt or reading; the next hop may not be the destination."
  ],
  remote_mailbox_receipt_observed: [
    "Nothing: Station has no far-side mailbox recorder for the OCP link.",
    "Always empty until such a recorder exists; OCP custody is not mailbox receipt."
  ],
  returned_remote_receipt_observed: [
    "Nothing: Station has no returned-receipt recorder for the OCP link.",
    "Always empty until such a recorder exists; never implies human reading."
  ],
  read_by_recipient: [
    "Nothing: OceanMail has no read-receipt evidence source.",
    "Always empty; no step implies reading."
  ]
};

const SAMPLE_FP = "5a3c9e01b7d24f68a0c1e2d3f4a5b6c7";

function recordFor(step, at) {
  if (OCP_STEPS.has(step)) {
    const file = {
      ocp_custody_given: "custody-given.jsonl",
      handed_to_postfix: "handed-to-postfix.jsonl",
      ocp_custody_received_by_next_hop: "custody-received.jsonl"
    }[step];
    return {
      observed_at_unix: at,
      fp: SAMPLE_FP,
      peer: "sample-peer",
      ...(step === "handed_to_postfix" ? {} : { status: 0 }),
      evidence_source: `ocp-spool:${file}`,
      joined_by: "message_id"
    };
  }
  if (step === "accepted_into_station_postfix") {
    return { observed_at_unix: at, evidence_source: "postfix-postqueue" };
  }
  return { observed_at_unix: at, event_type: "left_postfix_queue", last_queue_name: "active", last_delivery_state: null };
}

// `recorded` maps step -> unix time for the steps that have their own record.
function buildSteps(steps, recorded) {
  return steps.map((step) => {
    const at = recorded[step];
    const noRecorder = NO_RECORDER_STEPS.includes(step);
    return {
      step,
      recorded: at !== undefined,
      first_observed_at_unix: at ?? null,
      recorder_exists: !noRecorder,
      recorder_table_present: !noRecorder,
      proves: STEP_TEXT[step][0],
      does_not_prove: STEP_TEXT[step][1],
      records: at === undefined ? [] : [recordFor(step, at)]
    };
  });
}

const strongestOf = (built) => [...built].reverse().find((s) => s.recorded)?.step ?? null;

// The Station also serves sender and recipients here; Desktop's validator
// (station/status-parse.js parseEvidenceTrail) drops them, so the preview
// screens never read them.
function trail({ observationId, messageId, queueId, sender, recipients, present, recorded }) {
  const built = buildSteps(STATION_TRAIL_STEPS, recorded);
  return {
    source: "station-sqlite-evidence",
    observation_id: observationId,
    message_id: messageId,
    postfix_queue_id: queueId,
    sender,
    recipients: recipients.map((address) => ({ address })),
    currently_present_in_postfix: present,
    strongest_recorded_step: strongestOf(built),
    steps: built,
    note: "Each step is filled only from its own recorded evidence. An empty step means no record, never 'probably happened'."
  };
}

// The Message-ID lookup found no Postfix observation, but the OCP spool has
// records: the Station lists only the three OCP steps and no queue state.
function spoolOnlyTrail({ messageId, recorded }) {
  const built = buildSteps(STATION_OCP_STEPS, recorded);
  return {
    source: "ocp-spool-only",
    postfix_observation_recorded: false,
    observation_id: null,
    message_id: messageId,
    strongest_recorded_step: strongestOf(built),
    steps: built,
    note: "Only OCP link records matched this Message-ID. This Station's mail queue has no record of it."
  };
}

// GET /api/v1/link: a radio observer that answers, a readable OCP spool,
// and the Station's fixed list of what it cannot show yet.
export function sampleLinkSummary() {
  return {
    source: "station-sqlite-transport-evidence",
    observed_at_unix: SAMPLE_NOW_UNIX,
    transport_recorder_present: true,
    remote_systems: [],
    ocp_spool: {
      state_dir_readable: true,
      custody_received: { file_present: true, records: 14, custody_stored: 13, malformed_lines: 0, truncated: false, latest_record_at_unix: ago(1260) },
      custody_given: { file_present: true, records: 9, custody_stored: 9, malformed_lines: 0, truncated: false, latest_record_at_unix: ago(3480) },
      handed_to_postfix: { file_present: true, records: 9, malformed_lines: 1, truncated: false, latest_record_at_unix: ago(3470) },
      max_bytes_read_per_file: 2097152,
      max_lines_read_per_file: 20000
    },
    radio: {
      observer: "rigctld_read_only",
      rigctld_address: "127.0.0.1:4532",
      poll_interval_seconds: 10,
      last_attempt_at_unix: ago(4),
      last_success_at_unix: ago(4),
      consecutive_failures: 0,
      last_error: null,
      last_snapshot: {
        observed_at_unix: ago(4),
        frequency_hz: 10145000,
        mode: "USB",
        passband_hz: 2400,
        ptt_active: null,
        command_errors: ["get_ptt: RPRT -11"]
      },
      last_snapshot_age_seconds: 4,
      note: "Radio state is read-only and is not message evidence."
    },
    not_available: [
      "ocp_session_records: the OCP spool has no session or attempt log; only custody and hand-off counts are shown",
      "mercury_modem_state: the OCP link owns the Mercury control port; Station has no read path yet",
      "per_message_rf_transmission: no recorder proves a given message crossed the link",
      "grid_peer_state: GRID/CONTROL peer observations are not implemented"
    ],
    warnings: [],
    note: "Session attempts are not recorded, so an empty attempt list is not proof of no link."
  };
}

// GET /api/v1/messages/evidence?message_id=: three sample outbound
// messages at different points, including one with an empty step before a
// recorded one (a gap the screen must show as a gap), and one inbound
// message the Station knows only from its OCP link records.
export function sampleEvidenceTrails() {
  return [
    trail({
      observationId: "st:postfix:4F1A2B3C:1765436100",
      messageId: "<sample-1@example.test>",
      queueId: "4F1A2B3C",
      sender: "crew@example.test",
      recipients: ["harbour-office@example.test"],
      present: false,
      recorded: {
        accepted_into_station_postfix: ago(3900),
        left_postfix_queue: ago(3300),
        ocp_custody_received_by_next_hop: ago(1260)
      }
    }),
    trail({
      observationId: "st:postfix:7D8E9F01:1765439400",
      messageId: "<sample-2@example.test>",
      queueId: "7D8E9F01",
      sender: "crew@example.test",
      recipients: ["family@example.test", "friend@example.test"],
      present: true,
      recorded: { accepted_into_station_postfix: ago(600) }
    }),
    trail({
      observationId: "st:postfix:2C3D4E5F:1765430000",
      messageId: "<sample-3@example.test>",
      queueId: "2C3D4E5F",
      sender: "crew@example.test",
      recipients: ["supplier@example.test"],
      present: false,
      // Left the queue with no custody record: the gap stays a gap.
      recorded: { accepted_into_station_postfix: ago(10000), left_postfix_queue: ago(9400) }
    }),
    spoolOnlyTrail({
      messageId: "<sample-4@example.test>",
      recorded: { ocp_custody_given: ago(2400), handed_to_postfix: ago(2390) }
    })
  ];
}

// --- approve-before-transit (DELIVERY_APPROVAL_API.md) --------------------

export const SAMPLE_ACCOUNT_ID = "sample";

const FP = {
  a: "0a1b2c3d4e5f60718293a4b5c6d7e8f9",
  b: "1b2c3d4e5f60718293a4b5c6d7e8f90a",
  c: "2c3d4e5f60718293a4b5c6d7e8f90a1b",
  d: "3d4e5f60718293a4b5c6d7e8f90a1b2c",
  e: "4e5f60718293a4b5c6d7e8f90a1b2c3d"
};

// GET /api/v1/accounts/{account_id}/approvals?state=all, ordered by
// fingerprint as the Station orders them.
export function sampleApprovals() {
  return {
    account_id: SAMPLE_ACCOUNT_ID,
    state: "all",
    items: [
      { fingerprint: FP.a, notice: { sender: "harbour-office@example.test", message_bytes: 4200, attachment_bytes: [] }, state: "notice_received" },
      { fingerprint: FP.b, notice: { sender: "newsletter@example.test", message_bytes: 61000, attachment_bytes: [240000, 180000] }, state: "notice_received" },
      { fingerprint: FP.c, notice: { sender: "family@example.test", message_bytes: 3100, attachment_bytes: [52000] }, state: "approved", by: { by: "rule", rule: "sender_in_address_book" }, waiting: "no_link" },
      { fingerprint: FP.d, notice: { sender: "supplier@example.test", message_bytes: 9800, attachment_bytes: [] }, state: "download_in_progress", by: { by: "user" }, bytes_received: 4096, total_bytes: 9800 },
      { fingerprint: FP.e, notice: { sender: "unknown@example.test", message_bytes: 800000, attachment_bytes: [780000] }, state: "declined" }
    ]
  };
}

// GET /api/v1/accounts/{account_id}/approvals/{fingerprint}/evidence
export function sampleApprovalEvidence(fingerprint) {
  const item = sampleApprovals().items.find((i) => i.fingerprint === fingerprint);
  if (!item) return null;
  const entry = (from, to, extra = {}, at) => ({ from_state: from, to_state: to, approved_by: null, rule: null, actor: null, at_unix: at, ...extra });
  const evidence = [entry(null, "notice_received", {}, ago(7200))];
  if (item.state === "approved") {
    evidence.push(entry("notice_received", "approved", { approved_by: "rule", rule: item.by.rule }, ago(7190)));
  } else if (item.state === "download_in_progress") {
    evidence.push(entry("notice_received", "approved", { approved_by: "user", actor: "device_key_token:device:sample-laptop@sample-laptop" }, ago(5400)));
    evidence.push(entry("approved", "download_in_progress", {}, ago(900)));
  } else if (item.state === "declined") {
    evidence.push(entry("notice_received", "declined", { actor: "device_key_token:device:sample-laptop@sample-laptop" }, ago(6000)));
  }
  return { account_id: SAMPLE_ACCOUNT_ID, item, evidence };
}

// GET /api/v1/accounts/{account_id}/approval-rules
export function sampleApprovalRules() {
  return {
    account_id: SAMPLE_ACCOUNT_ID,
    rules: {
      sender_in_address_book: true,
      sender_in_auto_approve_group: false,
      message_under_size_limit: false,
      attachments_under_size_limit: false
    },
    size_limits: { message_bytes: null, attachment_bytes: null }
  };
}
