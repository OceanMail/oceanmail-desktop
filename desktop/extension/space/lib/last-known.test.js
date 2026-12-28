// DT-17: last-known Station data with its read time.
import test from "node:test";
import assert from "node:assert/strict";
import { readWithLastKnown, forgetLastKnown, formatAsOf, lastKnownNote, isUnreachable, isRefusal } from "./last-known.js";

function codeError(code) {
  return Object.assign(new Error(`Station pairing: ${code}`), { code });
}

// Local time 2026-12-12 14:05:30 on this computer, whatever its zone.
const READ_AT = Math.floor(new Date(2026, 11, 12, 14, 5, 30).getTime() / 1000);

test("a successful read is live and remembered with its read time", async () => {
  const client = {};
  const result = await readWithLastKnown(client, "link", async () => ({ n: 1 }), { nowUnix: () => READ_AT });
  assert.deepEqual(result, { value: { n: 1 }, readAtUnix: READ_AT, live: true, error: null });
});

test("unreachable Station: the last value read through this client comes back, not live, with its read time", async () => {
  const client = {};
  await readWithLastKnown(client, "link", async () => ({ n: 1 }), { nowUnix: () => READ_AT });
  await readWithLastKnown(client, "link", async () => ({ n: 2 }), { nowUnix: () => READ_AT + 60 });
  const err = codeError("connection_failed");
  const result = await readWithLastKnown(client, "link", async () => { throw err; }, { nowUnix: () => READ_AT + 600 });
  assert.deepEqual(result, { value: { n: 2 }, readAtUnix: READ_AT + 60, live: false, error: err });
});

test("unreachable with nothing read yet: no value, the error only", async () => {
  const err = codeError("connection_failed");
  const result = await readWithLastKnown({}, "link", async () => { throw err; });
  assert.deepEqual(result, { value: null, readAtUnix: null, live: false, error: err });
});

test("a Station answer that is a refusal or an error shows no older values", async () => {
  for (const code of ["unauthorized", "forbidden", "unavailable", "invalid_response", undefined]) {
    const client = {};
    await readWithLastKnown(client, "link", async () => ({ n: 1 }));
    const err = code ? codeError(code) : new Error("local");
    const result = await readWithLastKnown(client, "link", async () => { throw err; });
    assert.equal(result.value, null, `code ${code}`);
    assert.equal(result.live, false);
  }
});

test("values are kept per client and per read: another pairing or another read never shows them", async () => {
  const a = {};
  const b = {};
  await readWithLastKnown(a, "link", async () => ({ from: "a" }));
  const down = async () => { throw codeError("connection_failed"); };
  assert.equal((await readWithLastKnown(b, "link", down)).value, null);
  assert.equal((await readWithLastKnown(a, "linkAttempts", down)).value, null);
  assert.deepEqual((await readWithLastKnown(a, "link", down)).value, { from: "a" });
  forgetLastKnown(a);
  assert.equal((await readWithLastKnown(a, "link", down)).value, null);
});

test("isUnreachable is only the device client's connection failure", () => {
  assert.equal(isUnreachable(codeError("connection_failed")), true);
  assert.equal(isUnreachable(codeError("unavailable")), false);
  assert.equal(isUnreachable(null), false);
});

test("formatAsOf: HH:MM local the same day, with the date on another day", () => {
  assert.equal(formatAsOf(READ_AT, READ_AT + 3600), "as of 14:05");
  assert.equal(formatAsOf(READ_AT, READ_AT + 86_400), "as of 12 Dec 14:05");
  const morning = Math.floor(new Date(2026, 11, 12, 7, 3).getTime() / 1000);
  assert.equal(formatAsOf(morning, morning + 60), "as of 07:03");
});

test("the note is a read time, never a claim of live state", () => {
  const note = lastKnownNote(READ_AT, READ_AT + 120);
  assert.equal(note, "The Station did not answer. Showing the last values read, as of 14:05; they are not current.");
  assert.doesNotMatch(note, /connected|online|contact/i);
});

test("a refusal forgets every value read through that client, so a later outage recalls none (#266)", async () => {
  for (const code of ["unauthorized", "forbidden"]) {
    const client = {};
    await readWithLastKnown(client, "link", async () => ({ n: 1 }));
    await readWithLastKnown(client, "attempts", async () => ({ n: 2 }));
    const refused = await readWithLastKnown(client, "link", async () => { throw codeError(code); });
    assert.equal(refused.value, null, `code ${code}`);
    for (const name of ["link", "attempts"]) {
      const offline = await readWithLastKnown(client, name, async () => { throw codeError("connection_failed"); });
      assert.equal(offline.value, null, `${name} after ${code}`);
      assert.equal(offline.readAtUnix, null);
    }
    await readWithLastKnown(client, "link", async () => ({ n: 3 }));
    const again = await readWithLastKnown(client, "link", async () => { throw codeError("connection_failed"); });
    assert.deepEqual(again.value, { n: 3 }, "a read after the refusal is remembered again");
  }
});

test("isRefusal is only 401/403 from the device client", () => {
  assert.equal(isRefusal(codeError("unauthorized")), true);
  assert.equal(isRefusal(codeError("forbidden")), true);
  assert.equal(isRefusal(codeError("waiting_for_approval")), true);
  for (const code of ["connection_failed", "unavailable", "invalid_response"]) assert.equal(isRefusal(codeError(code)), false);
  assert.equal(isRefusal(null), false);
});
