import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SENT_COLUMN_CONFLICTING,
  SENT_COLUMN_NOT_CHECKED,
  SENT_COLUMN_NOT_REPORTED,
  SENT_COLUMN_UNAVAILABLE,
  messageIdKey,
  sentColumnStatusForAccount,
  sentColumnText
} from "./sent-column.js";

// Desktop #221: the native Sent column's text comes only from the account's
// own Station Sent read, matched by Message-ID.
const row = (message_id, { step = null, present = false, id = "obs-1" } = {}) => ({
  observation_id: id,
  message_id,
  strongest_recorded_step: step,
  currently_present_in_postfix: present
});

test("messageIdKey strips whitespace and one pair of angle brackets, and nothing else", () => {
  assert.equal(messageIdKey(" <a.1@ship.test> "), "a.1@ship.test");
  assert.equal(messageIdKey("a.1@ship.test"), "a.1@ship.test");
  assert.equal(messageIdKey("A.1@Ship.test"), "A.1@Ship.test", "case is kept");
  for (const bad of [null, undefined, 5, "", "  ", "<>", "a b@x", "<<a@x>>", "a<b@x"]) {
    assert.equal(messageIdKey(bad), null, JSON.stringify(bad));
  }
});

test("each listed message gets the Sent-details wording for its state", () => {
  const status = sentColumnStatusForAccount({
    account_id: "ship",
    messages: [
      row("<q@ship.test>", { present: true }),
      row("left@ship.test", { step: "left_postfix_queue" }),
      row("hop@ship.test", { step: "ocp_custody_received_by_next_hop" }),
      row("u@ship.test", { step: "accepted" })
    ]
  }, "ship");
  assert.deepEqual(status, {
    "q@ship.test": "Queued at Station",
    "left@ship.test": "Left local queue — downstream unconfirmed",
    "hop@ship.test": "Left local queue — downstream unconfirmed",
    "u@ship.test": "Unknown / unconfirmed"
  });
  for (const text of Object.values(status)) {
    assert.doesNotMatch(text, /\b(Sent|Delivered)\b/, "never says more than the evidence");
  }
});

test("a read for another account is not used", () => {
  const sent = { account_id: "bob", messages: [row("x@ship.test", { present: true })] };
  assert.equal(sentColumnStatusForAccount(sent, "ship"), null);
  assert.equal(sentColumnStatusForAccount(sent, ""), null);
  assert.equal(sentColumnStatusForAccount(null, "ship"), null);
});

test("rows without a usable Message-ID are skipped; an id listed with two states says the records disagree", () => {
  const status = sentColumnStatusForAccount({
    account_id: "ship",
    messages: [
      row(null),
      row("bad id"),
      row("dup@ship.test", { present: true }),
      row("<dup@ship.test>", { step: "left_postfix_queue" }),
      row("same@ship.test", { present: true }),
      row("same@ship.test", { present: true, id: "obs-2" })
    ]
  }, "ship");
  assert.deepEqual(status, { "same@ship.test": "Queued at Station", "dup@ship.test": SENT_COLUMN_CONFLICTING });
  assert.equal(sentColumnText(status, "<dup@ship.test>"), SENT_COLUMN_CONFLICTING);
});

test("#280: a conflicting id says the records disagree in a full list too; an id named like an Object method is an ordinary id", async () => {
  const { ACCOUNT_SENT_MAX } = await import("./status-parse.js");
  const messages = Array.from({ length: ACCOUNT_SENT_MAX - 2 }, (_, i) => row(`m${i}@ship.test`));
  messages.push(row("dup@ship.test", { present: true }), row("dup@ship.test", { step: "left_postfix_queue" }));
  const full = sentColumnStatusForAccount({ account_id: "ship", messages }, "ship");
  assert.equal(sentColumnText(full, "dup@ship.test"), SENT_COLUMN_CONFLICTING);
  assert.equal(sentColumnText(full, "older@ship.test"), SENT_COLUMN_NOT_CHECKED);
  const odd = sentColumnStatusForAccount({ account_id: "ship", messages: [row("toString", { present: true })] }, "ship");
  assert.deepEqual(odd, { toString: "Queued at Station" });
});

test("sentColumnText: no read is unavailable, a missing id is not reported", () => {
  const status = { "q@ship.test": "Queued at Station" };
  assert.equal(sentColumnText(null, "q@ship.test"), SENT_COLUMN_UNAVAILABLE);
  assert.equal(sentColumnText(undefined, "q@ship.test"), SENT_COLUMN_UNAVAILABLE);
  assert.equal(sentColumnText(status, "<q@ship.test>"), "Queued at Station");
  assert.equal(sentColumnText(status, "other@ship.test"), SENT_COLUMN_NOT_REPORTED);
  assert.equal(sentColumnText(status, ""), SENT_COLUMN_NOT_REPORTED);
  assert.equal(sentColumnText({}, "toString"), SENT_COLUMN_NOT_REPORTED, "only own keys match");
});

test("#269: a full read marks unlisted messages not checked; a shorter read does not", async () => {
  const { ACCOUNT_SENT_MAX } = await import("./status-parse.js");
  const mod = await import("./sent-column.js");
  const read = (count) => ({
    account_id: "ship",
    messages: Array.from({ length: count }, (_, i) => ({
      observation_id: `o${i}`, message_id: `<m${i}@ship.test>`,
      strongest_recorded_step: "left_postfix_queue", currently_present_in_postfix: false
    }))
  });
  const full = mod.sentColumnStatusForAccount(read(ACCOUNT_SENT_MAX), "ship");
  assert.equal(full[mod.SENT_COLUMN_UNLISTED_KEY], mod.SENT_COLUMN_NOT_CHECKED);
  assert.equal(mod.sentColumnText(full, "<old@ship.test>"), mod.SENT_COLUMN_NOT_CHECKED);
  assert.equal(mod.sentColumnText(full, "m1@ship.test"), full["m1@ship.test"]);
  assert.match(mod.SENT_COLUMN_NOT_CHECKED, new RegExp(`lists only its newest ${ACCOUNT_SENT_MAX} messages$`));
  const short = mod.sentColumnStatusForAccount(read(ACCOUNT_SENT_MAX - 1), "ship");
  assert.equal(Object.hasOwn(short, mod.SENT_COLUMN_UNLISTED_KEY), false);
  assert.equal(mod.sentColumnText(short, "<old@ship.test>"), mod.SENT_COLUMN_NOT_REPORTED);
  assert.equal(mod.messageIdKey(""), null, "no Message-ID can use the unlisted key");
  assert.equal(mod.messageIdKey("<>"), null);
});

