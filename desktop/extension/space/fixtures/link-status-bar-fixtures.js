// TEST FIXTURES ONLY. Synthetic /api/v1/link and /api/v1/queues/outbound
// responses for the link status bar, shaped like the Station status API.
// Never shown as real data.
import { parseLinkSummary } from "../../station/status-parse.js";
import { linkFixture } from "./station-status-fixtures.js";

export const FIXTURE_NOW_UNIX = 10_000;

const base = () => {
  const link = linkFixture();
  link.observed_at_unix = FIXTURE_NOW_UNIX;
  return link;
};

// Rig answering, last Grid contact 7 minutes ago, 2 messages queued.
export function healthyLinkFixture() {
  const link = base();
  link.remote_systems = [
    { remote_system: "peer-a", attempts_recorded: 3, attempts_without_finish: 0,
      last_started_at_unix: FIXTURE_NOW_UNIX - 900, last_finished_at_unix: FIXTURE_NOW_UNIX - 840,
      last_process_success_at_unix: FIXTURE_NOW_UNIX - 840, last_process_failure_at_unix: null,
      last_progress_at_unix: FIXTURE_NOW_UNIX - 850 },
    { remote_system: "peer-b", attempts_recorded: 1, attempts_without_finish: 0,
      last_started_at_unix: FIXTURE_NOW_UNIX - 480, last_finished_at_unix: FIXTURE_NOW_UNIX - 420,
      last_process_success_at_unix: FIXTURE_NOW_UNIX - 420, last_process_failure_at_unix: null,
      last_progress_at_unix: FIXTURE_NOW_UNIX - 430 }
  ];
  link.radio.last_attempt_at_unix = FIXTURE_NOW_UNIX - 5;
  link.radio.last_success_at_unix = FIXTURE_NOW_UNIX - 5;
  link.radio.last_snapshot.observed_at_unix = FIXTURE_NOW_UNIX - 5;
  return parseLinkSummary(link);
}

// No rig observer and no transport recorder: nothing to report.
export function unobservedLinkFixture() {
  const link = base();
  link.transport_recorder_present = false;
  link.remote_systems = [];
  link.radio = { observer: "not_configured", last_attempt_at_unix: null, last_success_at_unix: null,
    consecutive_failures: 0, last_error: null, last_snapshot: null, last_snapshot_age_seconds: null, note: "n" };
  return parseLinkSummary(link);
}

// Rig reading is old and the last polls failed; attempts never succeeded.
export function staleLinkFixture() {
  const link = base();
  link.remote_systems = [{ remote_system: "peer-a", attempts_recorded: 2, attempts_without_finish: 1,
    last_started_at_unix: FIXTURE_NOW_UNIX - 600, last_finished_at_unix: FIXTURE_NOW_UNIX - 550,
    last_process_success_at_unix: null, last_process_failure_at_unix: FIXTURE_NOW_UNIX - 550,
    last_progress_at_unix: null }];
  link.radio.consecutive_failures = 4;
  link.radio.last_error = "connection refused";
  link.radio.last_snapshot.observed_at_unix = FIXTURE_NOW_UNIX - 1800;
  return parseLinkSummary(link);
}

export function outboundQueueFixture(count = 2) {
  return {
    observed_at_unix: FIXTURE_NOW_UNIX - 10,
    entries: Array.from({ length: count }, (_, i) => ({ queue_id: `FIXTURE${i}` }))
  };
}
