import { test } from "node:test";
import assert from "node:assert/strict";
import { OVERVIEW_QUESTION_IDS, buildStationOverview } from "./station-overview-model.js";
import { SAMPLE_NOW_UNIX, sampleLinkSummary, sampleApprovals } from "../fixtures/station-preview-fixtures.js";

// STATIC / UNIT: what the top of the Station page says for each Station
// answer (DT-18). Not layout or Thunderbird behaviour.

const NOW = SAMPLE_NOW_UNIX;
const byId = (overview) => Object.fromEntries(overview.answers.map((a) => [a.id, a]));
const all = (a) => [a.value, ...a.details].join("\n");
const sample = () => byId(buildStationOverview({ nowUnix: NOW, link: sampleLinkSummary(), approvals: sampleApprovals() }));

test("answers the three operator questions, in order", () => {
  const o = buildStationOverview({ nowUnix: NOW, link: sampleLinkSummary(), approvals: sampleApprovals() });
  assert.deepEqual(o.answers.map((a) => a.id), OVERVIEW_QUESTION_IDS);
  assert.deepEqual(o.answers.map((a) => a.question), ["Is mail moving?", "Grid", "What's waiting?"]);
  for (const a of o.answers) assert.ok(a.value.length > 0, `${a.id} has a value in words`);
});

test("mail moving: newest record time named as a custody record, with stored counts, never a bare yes", () => {
  const moving = sample().moving;
  // custody_received is 1260 s old, custody_given 3480 s, handed_to_postfix 3470 s.
  assert.equal(moving.value, "Last link record 21 min ago");
  assert.match(all(moving), /Outgoing: newest custody record from the next hop 21 min ago \(13 of 14 stored\)/);
  assert.match(all(moving), /Incoming: newest custody record with another station 58 min ago \(9 of 9 stored\)/);
  assert.match(all(moving), /Incoming: last handed to this Station's mail server 57 min ago/);
  assert.match(all(moving), /can be a refusal/);
  assert.match(all(moving), /not delivery/);
  // The sample spool has an unreadable line and is not truncated.
  assert.match(all(moving), /could not be read, so a newer one may be missing/);
  assert.doesNotMatch(all(moving), /Only the newest records were read/);
  assert.doesNotMatch(all(moving), /\b(Yes|delivered|sent)\b/i);
});

test("mail moving: a newest record that is a refusal is never called stored or taken in", () => {
  const link = sampleLinkSummary();
  // Newest outgoing and incoming custody records are refusals: nothing stored.
  link.ocp_spool.custody_received = { ...link.ocp_spool.custody_received, records: 1, custody_stored: 0, latest_record_at_unix: NOW - 60 };
  link.ocp_spool.custody_given = { ...link.ocp_spool.custody_given, records: 1, custody_stored: 0, latest_record_at_unix: NOW - 120 };
  link.ocp_spool.handed_to_postfix = { ...link.ocp_spool.handed_to_postfix, file_present: false, records: 0, latest_record_at_unix: null };
  const moving = byId(buildStationOverview({ nowUnix: NOW, link })).moving;
  assert.match(all(moving), /newest custody record from the next hop 1 min ago \(0 of 1 stored\)/);
  assert.match(all(moving), /newest custody record with another station 2 min ago \(0 of 1 stored\)/);
  assert.match(all(moving), /no record of mail handed to this Station's mail server/);
  assert.doesNotMatch(all(moving), /stored a copy|taken in/i);
});

test("mail moving: no recorder or unreadable spool is not reported, never 'stuck' or 'no'", () => {
  for (const change of [
    (l) => { l.transport_recorder_present = false; },
    (l) => { l.ocp_spool.state_dir_readable = false; },
    (l) => { l.ocp_spool = null; }
  ]) {
    const link = sampleLinkSummary();
    change(link);
    const moving = byId(buildStationOverview({ nowUnix: NOW, link })).moving;
    assert.equal(moving.value, "Not reported");
    assert.equal(moving.tone, "none");
    assert.match(all(moving), /does not mean mail is stuck/);
  }
  assert.equal(byId(buildStationOverview({ nowUnix: NOW })).moving.value, "Not reported");
});

test("mail moving: empty spool files say no records yet, not that nothing moved", () => {
  const link = sampleLinkSummary();
  for (const k of ["custody_received", "custody_given", "handed_to_postfix"]) {
    link.ocp_spool[k] = { ...link.ocp_spool[k], records: 0, malformed_lines: 0, latest_record_at_unix: null };
  }
  const moving = byId(buildStationOverview({ nowUnix: NOW, link })).moving;
  assert.equal(moving.value, "No link records yet");
  assert.match(all(moving), /not proof that nothing moved/);
});

test("mail moving: truncation keeps the newest record, so it only says the counts are short", () => {
  const link = sampleLinkSummary();
  for (const k of ["custody_received", "custody_given", "handed_to_postfix"]) {
    link.ocp_spool[k] = { ...link.ocp_spool[k], malformed_lines: 0, truncated: false };
  }
  link.ocp_spool.custody_received.truncated = true;
  const moving = byId(buildStationOverview({ nowUnix: NOW, link })).moving;
  assert.match(all(moving), /Only the newest records were read; the counts leave out older ones/);
  assert.doesNotMatch(all(moving), /may be missing/);
  assert.equal(moving.value, "Last link record 21 min ago");
});

test("mail moving: a hand-off alone is not a link record, and no refusal line without custody", () => {
  const link = sampleLinkSummary();
  for (const k of ["custody_received", "custody_given"]) {
    link.ocp_spool[k] = { ...link.ocp_spool[k], records: 0, custody_stored: 0, latest_record_at_unix: null };
  }
  const moving = byId(buildStationOverview({ nowUnix: NOW, link })).moving;
  assert.equal(moving.value, "No custody records yet");
  assert.match(all(moving), /last handed to this Station's mail server 57 min ago/);
  assert.doesNotMatch(all(moving), /refusal|Last link record/);
});

test("mail moving: a missing file is ignored even if a time is present", () => {
  const link = sampleLinkSummary();
  link.ocp_spool.custody_received.file_present = false;
  const moving = byId(buildStationOverview({ nowUnix: NOW, link })).moving;
  assert.match(all(moving), /Outgoing: no custody records from the next hop/);
  // custody_given (58 min); the 57 min hand-off is local, not a link record.
  assert.equal(moving.value, "Last link record 58 min ago");
});

test("Grid is not reported, never connected or a contact claim", () => {
  for (const link of [sampleLinkSummary(), null]) {
    const grid = byId(buildStationOverview({ nowUnix: NOW, link })).grid;
    assert.equal(grid.value, "Not reported");
    assert.doesNotMatch(`${grid.question}\n${all(grid)}`, /connected|online|contact|\bago\b/i);
  }
});

test("what's waiting: counts approvals to make and approved mail not yet over the link", () => {
  const waiting = sample().waiting;
  assert.equal(waiting.value, "2 to approve");
  assert.equal(waiting.tone, "attention");
  assert.match(all(waiting), /2 incoming messages waiting for your approval/);
  assert.match(all(waiting), /2 approved messages not yet fully over the link/);
  assert.match(all(waiting), /Outgoing queue: not reported/);
});

test("what's waiting: nothing to approve, one approved; and not read at all", () => {
  const approvals = sampleApprovals();
  approvals.items = approvals.items.filter((i) => i.state !== "notice_received" && i.state !== "download_in_progress");
  const waiting = byId(buildStationOverview({ nowUnix: NOW, approvals })).waiting;
  assert.equal(waiting.value, "1 approved, not yet here");
  assert.match(all(waiting), /Nothing waiting for your approval/);
  assert.match(all(waiting), /1 approved message not yet/);

  approvals.items = [];
  assert.equal(byId(buildStationOverview({ nowUnix: NOW, approvals })).waiting.value, "Nothing to approve");

  const unread = byId(buildStationOverview({ nowUnix: NOW })).waiting;
  assert.equal(unread.value, "Not reported");
  assert.equal(unread.tone, "none");
});

test("answers are frozen", () => {
  const o = buildStationOverview({ nowUnix: NOW });
  assert.ok(Object.isFrozen(o.answers));
  assert.ok(Object.isFrozen(o.answers[0]));
  assert.ok(Object.isFrozen(o.answers[0].details));
});
