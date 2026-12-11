import { test } from "node:test";
import assert from "node:assert/strict";
import { formatEvidenceTrail, formatLinkStatus } from "./link-status-format.js";
import { parseEvidenceTrail, parseLinkSummary } from "../../station/status-parse.js";
import { linkFixture, trailFixture } from "../fixtures/station-status-fixtures.js";

test("evidence text marks only recorded steps", () => {
  const text = formatEvidenceTrail(parseEvidenceTrail(trailFixture({
    accepted_into_station_postfix: 100, remote_mailbox_receipt_observed: 200
  })), 300);
  const lines = text.split("\n");
  assert.ok(lines.some((l) => l.startsWith("[x] Accepted into Station mail queue: RECORDED")));
  assert.ok(lines.some((l) => l.startsWith("[ ] Left Station mail queue: no record")));
  assert.ok(lines.some((l) => l.startsWith("[ ] Sent over the link: no record (OceanMail has no way")));
  assert.ok(lines.some((l) => l.startsWith("[ ] Read by recipient: no record")));
  assert.equal(lines.filter((l) => l.startsWith("[x]")).length, 2);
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
