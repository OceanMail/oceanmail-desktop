import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { SENT_COLUMN_CONFLICTING, SENT_COLUMN_NOT_CHECKED, SENT_COLUMN_NOT_REPORTED, SENT_COLUMN_UNAVAILABLE, sentColumnStatusForAccount } from "../station/sent-column.js";
import { ACCOUNT_SENT_MAX } from "../station/status-parse.js";

// Desktop #221: runs the real sentStatusText() from mail-folders.js, with
// only Ci stubbed, to show the column reads nothing but the map the
// background passed (login to Message-ID key to text).
const source = readFileSync(new URL("./mail-folders.js", import.meta.url), "utf8");
const fn = source.match(/function sentStatusText\([^)]*\)\s*{[\s\S]*?\n}/)?.[0];
assert.ok(fn, "sentStatusText function not found");
const context = { Ci: { nsMsgFolderFlags: { SentMail: 0x200 } } };
runInNewContext(`${fn}\nthis.sentStatusText = sentStatusText;`, context);
const { sentStatusText } = context;

const SHIP = { incomingServer: { key: "server1", username: "ship" } };
const accounts = new Map([["server1", SHIP]]);
const header = (messageId, { sent = true, serverKey = "server1" } = {}) => ({
  messageId,
  folder: { server: { key: serverKey }, getFlag: (flag) => sent && flag === 0x200 }
});
const status = { ship: { "q@ship.test": "Queued at Station" } };

test("a listed message shows the text the background passed", () => {
  assert.equal(sentStatusText(header("q@ship.test"), accounts, status), "Queued at Station");
  assert.equal(sentStatusText(header(" <q@ship.test> "), accounts, status), "Queued at Station");
});

test("an account read that does not list the message says not reported", () => {
  assert.equal(sentStatusText(header("other@ship.test"), accounts, status), SENT_COLUMN_NOT_REPORTED);
  assert.equal(sentStatusText(header(""), accounts, status), SENT_COLUMN_NOT_REPORTED);
  assert.equal(sentStatusText(header("toString"), accounts, { ship: {} }), SENT_COLUMN_NOT_REPORTED);
});

test("no read for the account says unavailable", () => {
  for (const given of [undefined, {}, { bob: { "q@ship.test": "Queued at Station" } }]) {
    assert.equal(sentStatusText(header("q@ship.test"), accounts, given), SENT_COLUMN_UNAVAILABLE);
  }
  const noLogin = new Map([["server1", { incomingServer: { key: "server1", username: "" } }]]);
  assert.equal(sentStatusText(header("q@ship.test"), noLogin, status), SENT_COLUMN_UNAVAILABLE);
});

test("non-Sent folders and other accounts stay blank", () => {
  assert.equal(sentStatusText(header("q@ship.test", { sent: false }), accounts, status), "");
  assert.equal(sentStatusText(header("q@ship.test", { serverKey: "server9" }), accounts, status), "");
});

// #269: the background's map for a full read carries the "not checked" text
// under "", and the column uses it for every message the read leaves out.
const fullRead = (count) => ({
  account_id: "ship",
  messages: Array.from({ length: count }, (_, i) => ({
    observation_id: `o${i}`, message_id: `<m${i}@ship.test>`,
    strongest_recorded_step: "accepted_into_station_postfix", currently_present_in_postfix: true
  }))
});

test("#269: a full read says not checked for an unlisted message; one short of full says not reported", () => {
  const full = { ship: sentColumnStatusForAccount(fullRead(ACCOUNT_SENT_MAX), "ship") };
  assert.equal(sentStatusText(header("old@ship.test"), accounts, full), SENT_COLUMN_NOT_CHECKED);
  assert.equal(sentStatusText(header(""), accounts, full), SENT_COLUMN_NOT_CHECKED);
  assert.notEqual(sentStatusText(header("m0@ship.test"), accounts, full), SENT_COLUMN_NOT_CHECKED);
  const short = { ship: sentColumnStatusForAccount(fullRead(ACCOUNT_SENT_MAX - 1), "ship") };
  assert.equal(sentStatusText(header("old@ship.test"), accounts, short), SENT_COLUMN_NOT_REPORTED);
  assert.notEqual(sentStatusText(header("m0@ship.test"), accounts, short), SENT_COLUMN_NOT_REPORTED);
});

test("#280: a Message-ID the Station lists with two states says the records disagree", () => {
  const rows = [
    { observation_id: "o1", message_id: "<dup@ship.test>", strongest_recorded_step: null, currently_present_in_postfix: true },
    { observation_id: "o2", message_id: "<dup@ship.test>", strongest_recorded_step: "left_postfix_queue", currently_present_in_postfix: false }
  ];
  const map = { ship: sentColumnStatusForAccount({ account_id: "ship", messages: rows }, "ship") };
  assert.equal(sentStatusText(header("dup@ship.test"), accounts, map), SENT_COLUMN_CONFLICTING);
  assert.equal(sentStatusText(header("other@ship.test"), accounts, map), SENT_COLUMN_NOT_REPORTED);
});

