// TEST FIXTURES ONLY. Synthetic /api/v1/link responses for the link status
// bar, shaped like the Station status API (remote_systems is always empty on
// a current Station). Never shown as real data.
import { parseLinkSummary, parseOutboundQueueSummary } from "../../station/status-parse.js";
import { linkFixture } from "./station-status-fixtures.js";

export const FIXTURE_NOW_UNIX = 10_000;

const base = () => {
  const link = linkFixture();
  link.observed_at_unix = FIXTURE_NOW_UNIX;
  link.remote_systems = [];
  return link;
};

// Rig answering, read 5 seconds ago.
export function healthyLinkFixture() {
  const link = base();
  link.radio.last_attempt_at_unix = FIXTURE_NOW_UNIX - 5;
  link.radio.last_success_at_unix = FIXTURE_NOW_UNIX - 5;
  link.radio.last_snapshot.observed_at_unix = FIXTURE_NOW_UNIX - 5;
  return parseLinkSummary(link);
}

// No rig observer and no transport recorder: nothing to report. Station sets
// transport_recorder_present and ocp_spool.state_dir_readable from one check,
// so the spool is unreadable here too.
export function unobservedLinkFixture() {
  const link = base();
  link.transport_recorder_present = false;
  const nothing = { file_present: false, records: 0, malformed_lines: 0, truncated: false, latest_record_at_unix: null };
  link.ocp_spool = {
    ...link.ocp_spool,
    state_dir_readable: false,
    custody_received: { ...nothing, custody_stored: 0 },
    custody_given: { ...nothing, custody_stored: 0 },
    handed_to_postfix: { ...nothing }
  };
  link.radio = { observer: "not_configured", last_attempt_at_unix: null, last_success_at_unix: null,
    consecutive_failures: 0, last_error: null, last_snapshot: null, last_snapshot_age_seconds: null, note: "n" };
  return parseLinkSummary(link);
}

// Rig reading is old and the last polls failed.
export function staleLinkFixture() {
  const link = base();
  link.radio.consecutive_failures = 4;
  link.radio.last_error = "connection refused";
  link.radio.last_snapshot.observed_at_unix = FIXTURE_NOW_UNIX - 1800;
  return parseLinkSummary(link);
}

// Raw /api/v1/link/outbound-queue/summary body, as Station 9971fca writes it
// (status_api.rs outbound_queue_summary). `items` null gives the "unknown"
// shape: the Station could not read its queue.
export function rawQueueSummary(items = 2) {
  const known = items !== null;
  const oldest = known && items > 0 ? FIXTURE_NOW_UNIX - 600 : null;
  return {
    state: known ? "known" : "unknown",
    ...(known ? {} : { reason: "OCP spool out/ directory could not be read" }),
    item_count: known ? items : null,
    total_bytes: known ? items * 1500 : null,
    oldest_item_queued_at_unix: oldest,
    oldest_item_age_seconds: oldest === null ? null : 600,
    source: "ocp-spool:out",
    evidence_level: "queued",
    observed_at_unix: FIXTURE_NOW_UNIX,
    note: "Evidence level: queued, not sent."
  };
}

export function queueSummaryFixture(items = 2) {
  return parseOutboundQueueSummary(rawQueueSummary(items));
}
