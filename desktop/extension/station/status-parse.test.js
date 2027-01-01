import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAttempts, parseEvidenceTrail, parseLinkSummary, parseOutboundQueueSummary, TRAIL_STEP_RECORD_MAX } from "./status-parse.js";
import { rawQueueSummary } from "../space/fixtures/link-status-bar-fixtures.js";
import { rawLiveSession } from "../space/fixtures/live-session-fixtures.js";
import { linkFixture, spoolOnlyTrailFixture, stepRecord, trailFixture } from "../space/fixtures/station-status-fixtures.js";

const at = (trail, step) => trail.steps.find((s) => s.step === step);
const rejects = (value) => assert.throws(() => parseEvidenceTrail(value), { code: "invalid_response" });

test("trail parse accepts the Station's nine-step trail, keeps empty steps empty, drops addresses", () => {
  const trail = parseEvidenceTrail(trailFixture({
    accepted_into_station_postfix: 100, ocp_custody_received_by_next_hop: 300
  }));
  assert.deepEqual(trail.steps.map((s) => s.step), [
    "ocp_custody_given", "handed_to_postfix", "accepted_into_station_postfix", "left_postfix_queue",
    "sent_over_link", "ocp_custody_received_by_next_hop", "remote_mailbox_receipt_observed",
    "returned_remote_receipt_observed", "read_by_recipient"]);
  assert.deepEqual(trail.steps.filter((s) => s.recorded).map((s) => s.step),
    ["accepted_into_station_postfix", "ocp_custody_received_by_next_hop"]);
  assert.equal(trail.source, "station-sqlite-evidence");
  assert.equal(trail.postfix_observation_recorded, true);
  assert.equal(trail.strongest_recorded_step, "ocp_custody_received_by_next_hop");
  assert.equal(at(trail, "left_postfix_queue").recorded, false);
  for (const name of ["sent_over_link", "remote_mailbox_receipt_observed",
    "returned_remote_receipt_observed", "read_by_recipient"]) {
    assert.equal(at(trail, name).recorder_exists, false, name);
  }
  assert.deepEqual(at(trail, "ocp_custody_received_by_next_hop").ocp_records,
    [{ observed_at_unix: 300, status: 0, joined_by: "message_id", message_id_conflict: false, fills: true }]);
  const text = JSON.stringify(trail);
  for (const leak of ["alice@a.test", "bob@b.test", "ab12", "stationb"]) assert.equal(text.includes(leak), false, leak);
  assert.ok(Object.isFrozen(trail.steps[0]));
  assert.ok(Object.isFrozen(at(trail, "ocp_custody_received_by_next_hop").ocp_records[0]));
});

test("trail parse rejects the old eight-step trail", () => {
  const old = trailFixture({ accepted_into_station_postfix: 1 });
  old.steps = old.steps.filter((s) => !["ocp_custody_given", "handed_to_postfix",
    "ocp_custody_received_by_next_hop"].includes(s.step));
  old.steps.splice(2, 0, { ...old.steps[2], step: "uucp_job_created" },
    { ...old.steps[2], step: "queued_at_transport_attempt_start" });
  assert.equal(old.steps.length, 8);
  rejects(old);
});

test("trail parse accepts a spool-only trail with only the OCP steps", () => {
  const trail = parseEvidenceTrail(spoolOnlyTrailFixture({ ocp_custody_given: 190, handed_to_postfix: 200 }));
  assert.equal(trail.source, "ocp-spool-only");
  assert.equal(trail.observation_id, null);
  assert.equal(trail.postfix_queue_id, null);
  assert.equal(trail.postfix_observation_recorded, false);
  assert.equal(trail.currently_present_in_postfix, null);
  assert.equal(trail.message_id, "<m@a.test>");
  assert.deepEqual(trail.steps.map((s) => s.step),
    ["ocp_custody_given", "handed_to_postfix", "ocp_custody_received_by_next_hop"]);
  assert.equal(trail.strongest_recorded_step, "handed_to_postfix");
  assert.equal(at(trail, "handed_to_postfix").ocp_records[0].status, null);

  const cases = [];
  let t = spoolOnlyTrailFixture(); t.steps.push(trailFixture().steps[2]); cases.push(t); // extra step
  t = spoolOnlyTrailFixture(); t.observation_id = "st:postfix:ABC:1"; cases.push(t);
  t = spoolOnlyTrailFixture(); delete t.postfix_observation_recorded; cases.push(t);
  t = spoolOnlyTrailFixture(); t.message_id = null; cases.push(t);
  t = spoolOnlyTrailFixture({}); cases.push(t); // Station answers 404, never an empty spool-only trail
  // The full nine steps under the spool-only source.
  t = trailFixture({ handed_to_postfix: 1 }); t.source = "ocp-spool-only"; t.observation_id = null;
  t.postfix_observation_recorded = false; cases.push(t);
  for (const c of cases) rejects(c);
});

test("OCP steps fill only from a stored, non-conflicting record", () => {
  // Custody with only mismatch/refused records never fills the step.
  let t = trailFixture({ accepted_into_station_postfix: 1 });
  let s = t.steps[0];
  s.records = [stepRecord("ocp_custody_given", 5, { status: 1 })];
  rejects(t); // listed as unrecorded, but not a conflicting record
  s.records[0].message_id_conflict = true;
  const ok = parseEvidenceTrail(t);
  assert.equal(at(ok, "ocp_custody_given").recorded, false);
  assert.equal(at(ok, "ocp_custody_given").ocp_records[0].message_id_conflict, true);
  s.recorded = true; s.first_observed_at_unix = 5; t.strongest_recorded_step = "accepted_into_station_postfix";
  rejects(t); // a conflicting record cannot make the step recorded

  // A recorded custody step may list mismatch/refused records next to a stored one.
  t = trailFixture({ ocp_custody_given: 10 });
  t.steps[0].records.push(stepRecord("ocp_custody_given", 9, { status: 2 }));
  const listed = parseEvidenceTrail(t);
  assert.deepEqual(at(listed, "ocp_custody_given").ocp_records.map((r) => [r.status, r.fills]), [[0, true], [2, false]]);

  // Unknown status, join key or conflict flag.
  t = trailFixture({ ocp_custody_given: 10 }); t.steps[0].records[0].status = 7; rejects(t);
  t = trailFixture({ ocp_custody_given: 10 }); delete t.steps[0].records[0].status; rejects(t);
  t = trailFixture({ handed_to_postfix: 10 }); t.steps[1].records[0].joined_by = "subject"; rejects(t);
  t = trailFixture({ handed_to_postfix: 10 }); t.steps[1].records[0].message_id_conflict = false; rejects(t);
});

test("left_postfix_queue is recorded only by a departure row", () => {
  let t = trailFixture({ left_postfix_queue: 20 });
  t.steps[3].records.push(stepRecord("left_postfix_queue", 30, { event_type: "reappeared" }));
  assert.equal(at(parseEvidenceTrail(t), "left_postfix_queue").reappeared_count, 1);
  t = trailFixture({ left_postfix_queue: 20 });
  t.steps[3].records[0].event_type = "reappeared"; rejects(t);
  t = trailFixture({ left_postfix_queue: 20 });
  t.steps[3].records[0].event_type = "transmitted"; rejects(t);
});

test("trail parse rejects inconsistent or reordered evidence", () => {
  const cases = [];
  let t = trailFixture({ accepted_into_station_postfix: 1 });
  t.steps[3].recorded = true; cases.push(t); // recorded without rows or time
  t = trailFixture({ accepted_into_station_postfix: 1 });
  t.steps[3].recorded = true; t.steps[3].first_observed_at_unix = 2; cases.push(t); // recorded without rows
  for (const index of [4, 6, 7, 8]) { // steps without a recorder
    t = trailFixture({ accepted_into_station_postfix: 1 });
    t.steps[index].recorded = true; t.steps[index].records = [{ observed_at_unix: 2 }];
    t.steps[index].first_observed_at_unix = 2; t.strongest_recorded_step = t.steps[index].step; cases.push(t);
    t = trailFixture({ accepted_into_station_postfix: 1 });
    t.steps[index].recorder_exists = true; cases.push(t);
  }
  t = trailFixture({ accepted_into_station_postfix: 1 });
  [t.steps[0], t.steps[1]] = [t.steps[1], t.steps[0]]; cases.push(t);
  t = trailFixture({ accepted_into_station_postfix: 1 });
  t.strongest_recorded_step = "read_by_recipient"; cases.push(t);
  t = trailFixture({ ocp_custody_given: 1, accepted_into_station_postfix: 2 });
  t.strongest_recorded_step = "ocp_custody_given"; cases.push(t); // strongest is last in list order
  t = trailFixture({}); t.steps.pop(); cases.push(t);
  t = trailFixture({}); t.source = "other"; cases.push(t);
  t = trailFixture({}); t.postfix_queue_id = null; cases.push(t);
  for (const c of cases) rejects(c);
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

test("outbound queue summary: known counts, an empty queue, and unknown with null counts", () => {
  const two = parseOutboundQueueSummary(rawQueueSummary(2));
  assert.equal(two.state, "known");
  assert.equal(two.item_count, 2);
  assert.equal(two.total_bytes, 3000);
  assert.equal(Object.isFrozen(two), true);
  const empty = parseOutboundQueueSummary(rawQueueSummary(0));
  assert.deepEqual([empty.item_count, empty.oldest_item_queued_at_unix], [0, null]);
  const unknown = parseOutboundQueueSummary(rawQueueSummary(null));
  assert.deepEqual([unknown.state, unknown.item_count, unknown.total_bytes], ["unknown", null, null]);
  // A queued item whose time the Station could not read has no oldest time.
  const noTime = { ...rawQueueSummary(1), oldest_item_queued_at_unix: null, oldest_item_age_seconds: null };
  assert.equal(parseOutboundQueueSummary(noTime).item_count, 1);
});

test("outbound queue summary: rejects other sources, unknown with a count, and bad counts", () => {
  const bad = (patch, items = 2) => assert.throws(
    () => parseOutboundQueueSummary({ ...rawQueueSummary(items), ...patch }), { code: "invalid_response" });
  bad({ source: "postfix" });
  bad({ evidence_level: "sent" });
  bad({ state: "connected" });
  bad({ item_count: 0 }, null); // unknown is never zero
  bad({ item_count: -1 });
  bad({ item_count: "2" });
  bad({ total_bytes: null });
  bad({ oldest_item_age_seconds: null }); // age without its time, or the other way
  bad({ oldest_item_queued_at_unix: 5, oldest_item_age_seconds: 1 }, 0); // oldest item in an empty queue
  assert.throws(() => parseOutboundQueueSummary(null), { code: "invalid_response" });
});

// #265: one step with more records than Desktop reads keeps the rest of the trail.
const many = (step, n, extra = {}) => Array.from({ length: n }, (_, i) => stepRecord(step, 100 + i, extra));

test("#265: a step over the record cap is truncated and marked; the other steps stay", () => {
  const t = trailFixture({ ocp_custody_given: 10, accepted_into_station_postfix: 20, left_postfix_queue: 30 });
  t.steps[0].records = many("ocp_custody_given", TRAIL_STEP_RECORD_MAX + 5);
  const trail = parseEvidenceTrail(t);
  const big = at(trail, "ocp_custody_given");
  assert.equal(big.records_truncated, true);
  assert.equal(big.record_count, TRAIL_STEP_RECORD_MAX + 5);
  assert.equal(big.ocp_records.length, TRAIL_STEP_RECORD_MAX);
  assert.equal(big.recorded, true);
  assert.equal(at(trail, "accepted_into_station_postfix").recorded, true);
  assert.equal(at(trail, "left_postfix_queue").recorded, true);
  assert.equal(at(trail, "accepted_into_station_postfix").records_truncated, false);
  assert.equal(trail.strongest_recorded_step, "left_postfix_queue");
});

test("#265: at the cap nothing is truncated; one over is", () => {
  for (const [n, cut] of [[TRAIL_STEP_RECORD_MAX, false], [TRAIL_STEP_RECORD_MAX + 1, true]]) {
    const t = trailFixture({ accepted_into_station_postfix: 20 });
    t.steps[2].records = many("accepted_into_station_postfix", n);
    const step = at(parseEvidenceTrail(t), "accepted_into_station_postfix");
    assert.equal(step.records_truncated, cut, `n ${n}`);
    assert.equal(step.record_count, n);
  }
});

test("#265: a truncated step's filling record may be past the cap; read records are still checked", () => {
  // Recorded, but the first 1,000 custody records are refusals: the stored one was left out.
  let t = trailFixture({ ocp_custody_given: 10 });
  t.steps[0].records = [...many("ocp_custody_given", TRAIL_STEP_RECORD_MAX, { status: 1 }), stepRecord("ocp_custody_given", 10)];
  assert.equal(at(parseEvidenceTrail(t), "ocp_custody_given").recorded, true);
  // Not truncated, same refusals only: still rejected.
  t = trailFixture({ ocp_custody_given: 10 });
  t.steps[0].records = many("ocp_custody_given", 3, { status: 1 });
  rejects(t);
  // Unrecorded but a read record fills it: still rejected when truncated.
  t = trailFixture({ accepted_into_station_postfix: 20 });
  t.steps[0].records = many("ocp_custody_given", TRAIL_STEP_RECORD_MAX + 1);
  rejects(t);
  // A bad record inside the cap still rejects the trail.
  t = trailFixture({ ocp_custody_given: 10 });
  t.steps[0].records = many("ocp_custody_given", TRAIL_STEP_RECORD_MAX + 1);
  t.steps[0].records[3].joined_by = "subject";
  rejects(t);
  // left_postfix_queue: the departure row may be past the cap.
  t = trailFixture({ left_postfix_queue: 20 });
  t.steps[3].records = [...many("left_postfix_queue", TRAIL_STEP_RECORD_MAX, { event_type: "reappeared" }), stepRecord("left_postfix_queue", 20)];
  assert.equal(at(parseEvidenceTrail(t), "left_postfix_queue").records_truncated, true);
  // records not a list still rejects.
  t = trailFixture({}); t.steps[2].records = "x"; rejects(t);
});

test("link parse reads the running session, or says it is unknown; it never fails the read", () => {
  const session = (value, extra = {}) => parseLinkSummary({ ...linkFixture(), session: value, ...extra }).session;
  assert.equal(parseLinkSummary(linkFixture()).session, null, "an older Station");
  assert.deepEqual(session(null), { state: "none" });

  const running = session(rawLiveSession({ peer: "WKRP" }));
  assert.equal(running.updated_at_unix, 1_798_441_325);
  assert.equal(running.sending.peer_reported_bytes, 4_000);
  assert.ok(Object.isFrozen(running) && Object.isFrozen(running.receiving));
  assert.equal("peer" in running, false, "unknown fields are dropped");

  const { receiving, sending } = rawLiveSession();
  for (const bad of [
    "x",
    {},
    { state: "stale", updated_unix: 1 },
    { state: "stopped" },
    rawLiveSession({ side: "x" }),
    rawLiveSession({ phase: "x".repeat(33) }),
    rawLiveSession({ receiving: undefined }),
    rawLiveSession({ receiving: { ...receiving, received_bytes: 40_001 } }),
    // Offered sizes are the other Station's word and may be absurd.
    rawLiveSession({ receiving: { ...receiving, wanted_bytes: 2 ** 64 } }),
    rawLiveSession({ sending: { ...sending, peer_reported_bytes: -1 } }),
    rawLiveSession({ sending: { ...sending, handed_to_modem_bytes: 16_001 } }),
    rawLiveSession({ sending: { ...sending, peer_reported_bytes: 16_001 } }),
    rawLiveSession({ modem_backlog_bytes: "12" })
  ]) {
    assert.deepEqual(session(bad), { state: "unknown" }, JSON.stringify(bad));
  }
  assert.deepEqual(session(null, { session_error: "the live session file is not valid" }), { state: "unknown" });
});
