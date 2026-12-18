import { test } from "node:test";
import assert from "node:assert/strict";
import { formatEvidenceTrail, formatLinkStatus } from "./link-status-format.js";
import { parseEvidenceTrail, parseLinkSummary, TRAIL_STEP_RECORD_MAX } from "../../station/status-parse.js";
import { linkFixture, spoolOnlyTrailFixture, stepRecord, trailFixture } from "../fixtures/station-status-fixtures.js";

test("evidence text marks only recorded steps", () => {
  const text = formatEvidenceTrail(parseEvidenceTrail(trailFixture({
    accepted_into_station_postfix: 100, ocp_custody_received_by_next_hop: 200
  })), 300);
  const lines = text.split("\n");
  assert.match(text, /Currently in Station mail queue: no/);
  assert.ok(lines.some((l) => l.startsWith("[x] Accepted into Station mail queue: RECORDED")));
  assert.ok(lines.some((l) => l.startsWith("[x] Stored by the next hop: RECORDED")));
  assert.ok(lines.some((l) => l.startsWith("[ ] Left Station mail queue: no record")));
  assert.ok(lines.some((l) => l.startsWith("[ ] Sent over the link: no record (OceanMail has no way")));
  assert.ok(lines.some((l) => l.startsWith("[ ] Reached the recipient's mailbox: no record (OceanMail has no way")));
  assert.ok(lines.some((l) => l.startsWith("[ ] Read by recipient: no record")));
  assert.equal(lines.filter((l) => l.startsWith("[x]")).length, 2);
  assert.equal(lines.filter((l) => /^\[[ x]\] /.test(l)).length, 9);
});

test("evidence text explains spool-only trails and OCP records that fill nothing", () => {
  const spool = spoolOnlyTrailFixture({ handed_to_postfix: 200 });
  spool.steps[0].records = [stepRecord("ocp_custody_given", 190, { joined_by: "fingerprint", message_id_conflict: true })];
  const text = formatEvidenceTrail(parseEvidenceTrail(spool), 300);
  assert.match(text, /mail queue has no record of this message/);
  assert.doesNotMatch(text, /Currently in Station mail queue/);
  assert.match(text, /\[ \] Taken in from another station: no record \[1 record with this fingerprint name a different Message-ID\]/);
  assert.match(text, /\[x\] Handed to this Station's mail server: RECORDED/);
  assert.equal(text.split("\n").filter((l) => /^\[[ x]\] /.test(l)).length, 3);

  const t = trailFixture({ ocp_custody_given: 10, left_postfix_queue: 20 });
  t.steps[0].records = [stepRecord("ocp_custody_given", 10, { joined_by: "fingerprint" }),
    stepRecord("ocp_custody_given", 9, { status: 1 })];
  t.steps[3].records.push(stepRecord("left_postfix_queue", 25, { event_type: "reappeared" }));
  const notes = formatEvidenceTrail(parseEvidenceTrail(t), 300);
  assert.match(notes, /1 custody record not stored \(mismatch or refused\); matched by fingerprint, not Message-ID/);
  assert.match(notes, /Left Station mail queue: RECORDED .*\[reappeared in the queue 1 time\]/);
});

test("link text says unknown, never idle or off, when not observed", () => {
  const link = parseLinkSummary(linkFixture());
  const text = formatLinkStatus(link, 1000);
  assert.match(text, /Frequency 8414\.5 kHz, mode USB, PTT unknown/);
  assert.match(text, /Radio did not answer: get_ptt: RPRT -11/);
  assert.match(text, /1 without a recorded finish/);
  assert.doesNotMatch(text, /UUCP/);
  assert.match(text, /mercury_modem_state/);
  const none = linkFixture();
  none.radio = { ...none.radio, observer: "not_configured", last_snapshot: null };
  assert.match(formatLinkStatus(parseLinkSummary(none), 1000), /State unknown, not idle/);
  const stale = linkFixture();
  stale.radio = { ...stale.radio, consecutive_failures: 3, last_error: "connect failed" };
  assert.match(formatLinkStatus(parseLinkSummary(stale), 1000), /STALE: last 3 poll/);
});

test("link text shows OCP spool counts and Station warnings", () => {
  const text = formatLinkStatus(parseLinkSummary(linkFixture()), 1000);
  assert.match(text, /LINK RECORDS \(OCP spool on this Station\)/);
  assert.match(text, /Custody reported by the next hop \(custody-received\): 3 record\(s\), 2 stored/);
  assert.match(text, /1 unreadable line\(s\) skipped/);
  assert.match(text, /Custody taken from a peer \(custody-given\): no file, no records/);
  assert.match(text, /handed-to-postfix\): 4 record\(s\)\n/);
  assert.match(text, /Older lines not read \(read cap reached\); counts are partial\./);
  assert.match(text, /not delivery, mailbox receipt or reading/);
  assert.match(text, /STATION WARNINGS\n {2}! legacy_answered_call_custody: /);
});

test("link text says when spool counts or warnings are missing or empty", () => {
  const old = linkFixture(); delete old.ocp_spool; delete old.warnings;
  const oldText = formatLinkStatus(parseLinkSummary(old), 1000);
  assert.match(oldText, /This Station does not report OCP spool counts\./);
  assert.match(oldText, /STATION WARNINGS\n {2}Not reported by this Station\./);
  const quiet = linkFixture(); quiet.warnings = [];
  assert.doesNotMatch(formatLinkStatus(parseLinkSummary(quiet), 1000), /STATION WARNINGS/);
  const off = linkFixture();
  off.transport_recorder_present = false; off.remote_systems = []; off.ocp_spool = null;
  assert.match(formatLinkStatus(parseLinkSummary(off), 1000), /No OCP spool state directory is readable/);
});

test("#265: a truncated step says its counts are partial", () => {
  const t = trailFixture({ accepted_into_station_postfix: 20 });
  t.steps[2].records = Array.from({ length: TRAIL_STEP_RECORD_MAX + 2 }, (_, i) => stepRecord("accepted_into_station_postfix", 20 + i));
  const text = formatEvidenceTrail(parseEvidenceTrail(t), 5000);
  assert.match(text, new RegExp(`only the first ${TRAIL_STEP_RECORD_MAX} of ${TRAIL_STEP_RECORD_MAX + 2} records read, so the counts here are partial`));
  assert.equal((text.match(/counts here are partial/g) || []).length, 1);
});

