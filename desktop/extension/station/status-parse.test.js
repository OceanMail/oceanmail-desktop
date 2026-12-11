import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAttempts, parseEvidenceTrail, parseLinkSummary } from "./status-parse.js";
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

test("attempt parse rejects unknown recorded states", () => {
  const attempt = { attempt_id: "A1", remote_system: "b", adapter: "h", started_at_unix: 1,
    finished_at_unix: null, process_exit_code: null, recorded_state: "no_finish_recorded",
    mapped_jobs_queued_at_start: 0, events: [] };
  const ok = parseAttempts({ source: "station-sqlite-transport-evidence", attempts: [attempt] });
  assert.equal(ok[0].recorded_state, "no_finish_recorded");
  assert.throws(() => parseAttempts({ source: "station-sqlite-transport-evidence",
    attempts: [{ ...attempt, recorded_state: "connected" }] }), { code: "invalid_response" });
});
