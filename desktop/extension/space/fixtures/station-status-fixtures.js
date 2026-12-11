// TEST FIXTURES ONLY. Synthetic Station status/evidence responses shaped like
// oceanmail-station docs/STATION_STATUS_API.md. Never shown as real data.
import { TRAIL_STEPS } from "../../station/status-parse.js";

export function trailFixture(recorded = {}) {
  const steps = TRAIL_STEPS.map((step) => {
    const at = recorded[step];
    const noRecorder = step === "sent_over_link" || step === "read_by_recipient";
    return {
      step, recorded: at !== undefined, first_observed_at_unix: at ?? null,
      recorder_exists: !noRecorder, recorder_table_present: !noRecorder,
      proves: "p", does_not_prove: "d",
      records: at === undefined ? [] : [{ observed_at_unix: at,
        ...(step === "returned_remote_receipt_observed" ? { trust_state: "lab_peer_transport_unverified" } : {}) }]
    };
  });
  const strongest = [...steps].reverse().find((s) => s.recorded)?.step ?? null;
  return {
    source: "station-sqlite-evidence", observation_id: "st:postfix:ABC:1", message_id: "<m@a.test>",
    postfix_queue_id: "ABC", sender: "alice@a.test", recipients: [{ address: "bob@b.test" }],
    currently_present_in_postfix: false, strongest_recorded_step: strongest, steps, note: "n"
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
