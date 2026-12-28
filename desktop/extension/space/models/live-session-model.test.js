import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLiveSession } from "./live-session-model.js";
import { parseLinkSummary } from "../../station/status-parse.js";
import { linkFixture } from "../fixtures/station-status-fixtures.js";
import { rawLiveSession } from "../fixtures/live-session-fixtures.js";

const parsed = (session, extra = {}) => parseLinkSummary({ ...linkFixture(), session, ...extra }).session;
const live = (changes) => buildLiveSession({ stationState: "ok", session: parsed(rawLiveSession(changes)) });

test("a session is shown only from an answer of this read", () => {
  const session = parsed(rawLiveSession());
  assert.equal(buildLiveSession({ stationState: "ok", session }).state, "running");
  for (const stationState of ["unreachable", "not_paired", "forbidden", "error", undefined]) {
    assert.deepEqual(buildLiveSession({ stationState, session }), { state: "not_read" });
  }
});

test("an older Station, no session and an unknown one are told apart", () => {
  const state = (session) => buildLiveSession({ stationState: "ok", session }).state;
  assert.equal(state(parseLinkSummary(linkFixture()).session), "not_reported");
  assert.equal(state(parsed(null)), "none");
  assert.equal(state(parsed({ state: "stale", updated_unix: 1 })), "unknown");
  assert.equal(state(parsed(null, { session_error: "the live session file can't be read" })), "unknown");
});

test("rate and time left are averages of what arrived or was reported", () => {
  const model = live();
  assert.deepEqual(model.receiving, {
    items: 2, totalBytes: 40_000, doneBytes: 10_000, rateBytesPerSecond: 100, etaSeconds: 300
  });
  assert.deepEqual(model.sending, {
    items: 1, totalBytes: 16_000, doneBytes: 4_000, rateBytesPerSecond: 20, etaSeconds: 600, handedToModemBytes: 16_000
  });
  assert.equal(model.placed, true);
  assert.equal(model.phaseText, "Moving items");
  assert.equal(model.modemBacklogBytes, 12_500);
});

test("bytes handed to the modem never count as progress", () => {
  const sending = { ...rawLiveSession().sending, peer_reported_bytes: null };
  const model = live({ sending });
  assert.equal(model.sending.doneBytes, null);
  assert.equal(model.sending.rateBytesPerSecond, null);
  assert.equal(model.sending.etaSeconds, null);
  assert.equal(model.sending.handedToModemBytes, 16_000);
});

test("no rate too early or with nothing moved, no time left when all is there", () => {
  const receiving = (changes) => live({ receiving: { ...rawLiveSession().receiving, ...changes } }).receiving;
  assert.equal(receiving({ elapsed_s: 19 }).rateBytesPerSecond, null);
  assert.equal(receiving({ elapsed_s: 20 }).rateBytesPerSecond, 500);
  assert.equal(receiving({ received_bytes: 0 }).etaSeconds, null);
  const all = receiving({ received_bytes: 40_000 });
  assert.equal(all.rateBytesPerSecond, 400);
  assert.equal(all.etaSeconds, null);
});

test("a phase this version does not know reads as in progress", () => {
  assert.equal(live({ phase: "toString" }).phaseText, "In progress");
  assert.equal(live({ phase: "bye", receiving: null, sending: null }).receiving, null);
});
