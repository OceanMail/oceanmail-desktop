import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { SENT_COLUMN_NOT_REPORTED, SENT_COLUMN_UNAVAILABLE } from "../station/sent-column.js";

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
