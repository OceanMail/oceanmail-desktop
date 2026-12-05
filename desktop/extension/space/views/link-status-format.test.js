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
  assert.match(text, /mercury_modem_state/);
  const none = linkFixture();
  none.radio = { ...none.radio, observer: "not_configured", last_snapshot: null };
  assert.match(formatLinkStatus(parseLinkSummary(none), 1000), /State unknown, not idle/);
  const stale = linkFixture();
  stale.radio = { ...stale.radio, consecutive_failures: 3, last_error: "connect failed" };
  assert.match(formatLinkStatus(parseLinkSummary(stale), 1000), /STALE: last 3 poll/);
});
