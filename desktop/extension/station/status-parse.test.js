import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAttempts, parseEvidenceTrail, parseLinkSummary } from "./status-parse.js";
import { linkFixture, trailFixture } from "../space/fixtures/station-status-fixtures.js";

test("trail parse keeps empty steps empty and drops addresses", () => {
  const trail = parseEvidenceTrail(trailFixture({
    accepted_into_station_postfix: 100, returned_remote_receipt_observed: 300
  }));
  assert.deepEqual(trail.steps.filter((s) => s.recorded).map((s) => s.step),
    ["accepted_into_station_postfix", "returned_remote_receipt_observed"]);
  assert.equal(trail.steps[1].recorded, false);
  assert.deepEqual(trail.steps[6].trust_states, ["lab_peer_transport_unverified"]);
  assert.equal(JSON.stringify(trail).includes("alice@a.test"), false);
  assert.equal(JSON.stringify(trail).includes("bob@b.test"), false);
  assert.ok(Object.isFrozen(trail.steps[0]));
});

test("trail parse rejects inconsistent or reordered evidence", () => {
  const cases = [];
  let t = trailFixture({ accepted_into_station_postfix: 1 });
  t.steps[1].recorded = true; cases.push(t); // recorded without rows
  t = trailFixture({ accepted_into_station_postfix: 1 });
  t.steps[4].recorded = true; t.steps[4].records = [{}]; t.steps[4].first_observed_at_unix = 2; cases.push(t);
  t = trailFixture({ accepted_into_station_postfix: 1 });
  [t.steps[0], t.steps[1]] = [t.steps[1], t.steps[0]]; cases.push(t);
  t = trailFixture({ accepted_into_station_postfix: 1 });
  t.strongest_recorded_step = "read_by_recipient"; cases.push(t);
  t = trailFixture({}); t.steps.pop(); cases.push(t);
  t = trailFixture({}); t.source = "other"; cases.push(t);
  for (const c of cases) assert.throws(() => parseEvidenceTrail(c), { code: "invalid_response" });
});

test("link parse keeps unknown radio fields unknown", () => {
  const link = parseLinkSummary(linkFixture());
  assert.equal(link.radio.last_snapshot.ptt_active, null);
  assert.equal(link.radio.last_snapshot.frequency_hz, 8414500);
  assert.equal(link.remote_systems[0].last_process_failure_at_unix, null);
  const bad = linkFixture(); bad.radio.observer = "guess"; 
  assert.throws(() => parseLinkSummary(bad), { code: "invalid_response" });
});

test("link parse keeps OCP spool counts and Station warnings", () => {
  const link = parseLinkSummary(linkFixture());
  assert.equal(link.ocp_spool.custody_received.custody_stored, 2);
  assert.equal(link.ocp_spool.custody_given.latest_record_at_unix, null);
  assert.equal(link.ocp_spool.handed_to_postfix.custody_stored, null);
  assert.equal(link.ocp_spool.handed_to_postfix.truncated, true);
  assert.equal(link.ocp_spool.max_lines_read_per_file, 20000);
  assert.deepEqual(link.warnings, [linkFixture().warnings[0]]);
  assert.ok(Object.isFrozen(link.ocp_spool.custody_received));
  assert.ok(Object.isFrozen(link.warnings));
  const extra = linkFixture(); extra.ocp_spool.spool_path = "/var/spool/x";
  assert.equal(JSON.stringify(parseLinkSummary(extra)).includes("/var/spool/x"), false);
});

test("link parse leaves fields an older Station does not send as not reported", () => {
  const old = linkFixture(); delete old.ocp_spool; delete old.warnings;
  const link = parseLinkSummary(old);
  assert.equal(link.ocp_spool, null);
  assert.equal(link.warnings, null);
  const none = linkFixture(); none.warnings = [];
  assert.deepEqual(parseLinkSummary(none).warnings, []);
});

test("link parse rejects inconsistent OCP spool counts and bad warnings", () => {
  const cases = [
    (l) => { l.ocp_spool.custody_received.custody_stored = 4; }, // more stored than read
    (l) => { l.ocp_spool.custody_received.records = -1; },
    (l) => { l.ocp_spool.handed_to_postfix.custody_stored = 1; }, // not a custody file
    (l) => { l.ocp_spool.custody_given.records = 1; }, // records without a file
    (l) => { l.ocp_spool.custody_received.latest_record_at_unix = null; }, // records without a time
    (l) => { l.ocp_spool.custody_given.latest_record_at_unix = 5; }, // time without records
    (l) => { l.ocp_spool.state_dir_readable = false; }, // disagrees with transport_recorder_present
    (l) => { l.ocp_spool.handed_to_postfix = null; },
    (l) => { l.ocp_spool.custody_received.truncated = "yes"; },
    (l) => { l.ocp_spool = []; },
    (l) => { l.warnings = "legacy"; },
    (l) => { l.warnings = [42]; },
    (l) => { l.warnings = ["x".repeat(1025)]; }
  ];
  for (const change of cases) {
    const l = linkFixture(); change(l);
    assert.throws(() => parseLinkSummary(l), { code: "invalid_response" });
  }
});

test("link parse accepts an unreadable spool directory with no files", () => {
  const l = linkFixture();
  l.transport_recorder_present = false;
  l.ocp_spool.state_dir_readable = false;
  for (const kind of ["custody_received", "custody_given", "handed_to_postfix"]) {
    l.ocp_spool[kind] = { file_present: false, records: 0, malformed_lines: 0, truncated: false,
      latest_record_at_unix: null };
  }
  const link = parseLinkSummary(l);
  assert.equal(link.ocp_spool.custody_received.custody_stored, null);
});

test("attempt parse rejects unknown recorded states", () => {
  const attempt = { attempt_id: "A1", remote_system: "b", adapter: "h", started_at_unix: 1,
    finished_at_unix: null, process_exit_code: null, recorded_state: "no_finish_recorded",
    mapped_jobs_queued_at_start: 0, events: [] };
  const ok = parseAttempts({ source: "station-sqlite-transport-evidence", attempts: [attempt] });
  assert.equal(ok[0].recorded_state, "no_finish_recorded");
  assert.throws(() => parseAttempts({ source: "station-sqlite-transport-evidence",
    attempts: [{ ...attempt, recorded_state: "connected" }] }), { code: "invalid_response" });
});
