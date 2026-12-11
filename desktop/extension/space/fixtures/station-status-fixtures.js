// TEST FIXTURES ONLY. Synthetic Station status/evidence responses shaped like
// oceanmail-station docs/STATION_STATUS_API.md. Never shown as real data.
import { OCP_TRAIL_STEPS, TRAIL_STEPS } from "../../station/status-parse.js";

const NO_RECORDER = ["sent_over_link", "remote_mailbox_receipt_observed",
  "returned_remote_receipt_observed", "read_by_recipient"];
const OCP_FILES = { ocp_custody_given: "custody-given.jsonl", handed_to_postfix: "handed-to-postfix.jsonl",
  ocp_custody_received_by_next_hop: "custody-received.jsonl" };

// One record of the kind the Station lists for `step` (status_api.rs).
export function stepRecord(step, at, extra = {}) {
  if (OCP_FILES[step]) {
    return { observed_at_unix: at, fp: "ab12", peer: "stationb",
      ...(step === "handed_to_postfix" ? {} : { status: 0 }),
      evidence_source: `ocp-spool:${OCP_FILES[step]}`, joined_by: "message_id", ...extra };
  }
  if (step === "left_postfix_queue") {
    return { observed_at_unix: at, event_type: "left_postfix_queue", last_queue_name: "active",
      last_delivery_state: null, ...extra };
  }
  return { observed_at_unix: at, evidence_source: "postfix-postqueue", ...extra };
}

function steps(order, recorded) {
  return order.map((step) => {
    const at = recorded[step];
    const noRecorder = NO_RECORDER.includes(step);
    return {
      step, recorded: at !== undefined, first_observed_at_unix: at ?? null,
      recorder_exists: !noRecorder, recorder_table_present: !noRecorder,
      proves: "p", does_not_prove: "d",
      records: at === undefined ? [] : [stepRecord(step, at)]
    };
  });
}

const strongestOf = (list) => [...list].reverse().find((s) => s.recorded)?.step ?? null;

// `recorded` maps step -> unix time for the steps that have their own record.
export function trailFixture(recorded = {}) {
  const list = steps(TRAIL_STEPS, recorded);
  return {
    source: "station-sqlite-evidence", observation_id: "st:postfix:ABC:1", message_id: "<m@a.test>",
    postfix_queue_id: "ABC", sender: "alice@a.test", recipients: [{ address: "bob@b.test" }],
    currently_present_in_postfix: false, strongest_recorded_step: strongestOf(list), steps: list, note: "n"
  };
}

// Vessel-wide Message-ID lookup with no Postfix observation: OCP steps only.
export function spoolOnlyTrailFixture(recorded = { handed_to_postfix: 200 }) {
  const list = steps(OCP_TRAIL_STEPS, recorded);
  return {
    source: "ocp-spool-only", observation_id: null, message_id: "<m@a.test>",
    postfix_observation_recorded: false, strongest_recorded_step: strongestOf(list), steps: list, note: "n"
  };
}

export function linkFixture() {
  return {
    source: "station-sqlite-transport-evidence", observed_at_unix: 1000, transport_recorder_present: true,
    remote_systems: [{ remote_system: "stationb", attempts_recorded: 2, attempts_without_finish: 1,
      last_started_at_unix: 900, last_finished_at_unix: 950, last_process_success_at_unix: 950,
      last_process_failure_at_unix: null, last_progress_at_unix: 920 }],
    radio: { observer: "rigctld_read_only", rigctld_address: "127.0.0.1:4532", poll_interval_seconds: 10,
      last_attempt_at_unix: 995, last_success_at_unix: 995, consecutive_failures: 0, last_error: null,
      last_snapshot: { observed_at_unix: 995, frequency_hz: 8414500, mode: "USB", passband_hz: 2400,
        ptt_active: null, command_errors: ["get_ptt: RPRT -11"] },
      last_snapshot_age_seconds: 5, note: "radio only" },
    ocp_spool: {
      state_dir_readable: true,
      custody_received: { file_present: true, records: 3, custody_stored: 2, malformed_lines: 1,
        truncated: false, latest_record_at_unix: 980 },
      custody_given: { file_present: false, records: 0, custody_stored: 0, malformed_lines: 0,
        truncated: false, latest_record_at_unix: null },
      handed_to_postfix: { file_present: true, records: 4, malformed_lines: 0,
        truncated: true, latest_record_at_unix: 970 },
      max_bytes_read_per_file: 4194304, max_lines_read_per_file: 20000
    },
    not_available: ["mercury_modem_state: x"],
    warnings: ["legacy_answered_call_custody: custody-given.jsonl exists at the OCP spool root"],
    note: "n"
  };
}
