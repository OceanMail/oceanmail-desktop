import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mapStationHistoryEntryToRow,
  buildRealSentStatusRows,
  sortForDisplay,
  validNextActions,
  combineSentStatusRows,
  SENT_STATE_LABEL,
  sentStateLabel
} from "./sent-status-model.js";

test("mapStationHistoryEntryToRow maps a still-queued Postfix entry to state=queued", () => {
  const row = mapStationHistoryEntryToRow({
    observation_id: "obs-1",
    queue_id: "ABC123",
    arrival_time_unix: 1000,
    first_seen_at_unix: 1000,
    last_seen_at_unix: 1005,
    sender: "alice@station.test",
    message_size: 4096,
    recipients: [{ address: "bob@station.test" }],
    present_in_postfix: true,
    left_postfix_at_unix: null,
    evidence_state: "first_seen"
  });
  assert.equal(row.state, "queued");
  assert.equal(row.direction, "outgoing");
  assert.equal(row.transportClass, "unclassified");
  assert.equal(row.important, null);
  assert.equal(row.bytesTransferred, 0);
  assert.equal(row.transmittedAtUnix, null);
  assert.equal(row.isFixture, false);
  assert.deepEqual(row.recipients, ["bob@station.test"]);
});

test("mapStationHistoryEntryToRow maps a departed Postfix entry to left_local_queue, never transmitted/delivered", () => {
  const row = mapStationHistoryEntryToRow({
    observation_id: "obs-2",
    queue_id: "DEF456",
    arrival_time_unix: 1000,
    first_seen_at_unix: 1000,
    last_seen_at_unix: 1100,
    sender: "alice@station.test",
    message_size: 2048,
    recipients: [{ address: "bob@station.test" }],
    present_in_postfix: false,
    left_postfix_at_unix: 1099,
    evidence_state: "left_postfix_queue"
  });
  assert.equal(row.state, "left_local_queue");
  // Critical truthfulness rule: leaving Postfix is local handoff evidence
  // only — never claim full bytes transferred or a transport-completion
  // timestamp from it. The raw evidence is kept separately.
  assert.equal(row.bytesTransferred, null);
  assert.equal(row.transmittedAtUnix, null);
  assert.equal(row.leftLocalQueueAtUnix, 1099);
  assert.equal(row.confirmedReceiptAtUnix, null);
});

test("mapStationHistoryEntryToRow reports unknown state when evidence is inconclusive", () => {
  const row = mapStationHistoryEntryToRow({
    observation_id: "obs-3",
    sender: "alice@station.test",
    message_size: 10,
    recipients: [],
    present_in_postfix: false,
    left_postfix_at_unix: null
  });
  assert.equal(row.state, "unknown");
  assert.equal(row.bytesTransferred, null);
});

test("buildRealSentStatusRows maps a whole history array and marks all rows non-fixture", () => {
  const rows = buildRealSentStatusRows([
    { observation_id: "a", sender: "x", message_size: 1, recipients: [], present_in_postfix: true },
    { observation_id: "b", sender: "y", message_size: 1, recipients: [], present_in_postfix: false, left_postfix_at_unix: 5 }
  ]);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.isFixture === false));
});

test("buildRealSentStatusRows tolerates an empty/missing history array", () => {
  assert.deepEqual(buildRealSentStatusRows([]), []);
  assert.deepEqual(buildRealSentStatusRows(undefined), []);
});

function row(overrides) {
  return {
    id: "r",
    direction: "outgoing",
    transportClass: "ordinary",
    important: null,
    state: "queued",
    sender: "s",
    recipients: [],
    bytesTotal: 0,
    bytesTransferred: 0,
    firstSeenUnix: 0,
    lastSeenUnix: null,
    transmittedAtUnix: null,
    confirmedReceiptAtUnix: null,
    isFixture: false,
    waitingReason: null,
    nextAction: null,
    ...overrides
  };
}

test("sortForDisplay orders Emergency ahead of ordinary/unclassified traffic", () => {
  const rows = [
    row({ id: "ordinary-1", transportClass: "ordinary", firstSeenUnix: 1 }),
    row({ id: "unclassified-1", transportClass: "unclassified", firstSeenUnix: 2 }),
    row({ id: "emergency", transportClass: "emergency", firstSeenUnix: 5 })
  ];
  const sorted = sortForDisplay(rows).map((r) => r.id);
  assert.deepEqual(sorted, ["emergency", "ordinary-1", "unclassified-1"]);
});

test("sortForDisplay treats ordinary and unclassified as the same band, ordered only by age", () => {
  const rows = [
    row({ id: "unclassified", transportClass: "unclassified", firstSeenUnix: 100 }),
    row({ id: "ordinary", transportClass: "ordinary", firstSeenUnix: 50 })
  ];
  const sorted = sortForDisplay(rows).map((r) => r.id);
  assert.deepEqual(sorted, ["ordinary", "unclassified"]);
});

test("sortForDisplay breaks ties within a band by first-seen time", () => {
  const rows = [
    row({ id: "later", transportClass: "ordinary", firstSeenUnix: 200 }),
    row({ id: "earlier", transportClass: "ordinary", firstSeenUnix: 100 })
  ];
  const sorted = sortForDisplay(rows).map((r) => r.id);
  assert.deepEqual(sorted, ["earlier", "later"]);
});

test("important metadata never affects sortForDisplay's order", () => {
  const rows = [
    row({ id: "important-later", transportClass: "ordinary", important: true, firstSeenUnix: 200 }),
    row({ id: "not-important-earlier", transportClass: "ordinary", important: false, firstSeenUnix: 100 })
  ];
  const sorted = sortForDisplay(rows).map((r) => r.id);
  // Order follows age alone — marking a later message Important must not
  // move it ahead of an earlier, non-Important one.
  assert.deepEqual(sorted, ["not-important-earlier", "important-later"]);
});

test("an Important ordinary message never outranks an Emergency message regardless of importance", () => {
  const rows = [
    row({ id: "ordinary-important", transportClass: "ordinary", important: true, firstSeenUnix: 1 }),
    row({ id: "emergency-not-important", transportClass: "emergency", important: false, firstSeenUnix: 999 })
  ];
  const sorted = sortForDisplay(rows).map((r) => r.id);
  assert.deepEqual(sorted, ["emergency-not-important", "ordinary-important"]);
});

test("Important and non-Important ordinary messages remain the same transport class", () => {
  const important = row({ id: "a", transportClass: "ordinary", important: true });
  const notImportant = row({ id: "b", transportClass: "ordinary", important: false });
  assert.equal(important.transportClass, notImportant.transportClass);
});

test("validNextActions exposes only actions valid for the row's current state", () => {
  assert.deepEqual(validNextActions(row({ state: "queued" })), ["cancel"]);
  assert.deepEqual(validNextActions(row({ state: "left_local_queue" })), []);
  assert.deepEqual(validNextActions(row({ state: "failed" })), ["retry"]);
  assert.deepEqual(validNextActions(row({ state: "cancelled" })), ["restart"]);
});

test("#387 states and classes that are Object members read as unknown, with no actions", () => {
  for (const state of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    assert.equal(sentStateLabel(state), "Unknown / unconfirmed", state);
    assert.deepEqual(validNextActions(row({ state })), [], state);
  }
  // A class named after an Object member sorts as an unknown class: after
  // the known ones, and the order does not depend on where it started.
  const odd = row({ id: "odd", transportClass: "constructor", firstSeenUnix: 1 });
  const known = row({ id: "known", transportClass: "ordinary", firstSeenUnix: 2 });
  assert.deepEqual(sortForDisplay([odd, known]).map((r) => r.id), ["known", "odd"]);
  assert.deepEqual(sortForDisplay([known, odd]).map((r) => r.id), ["known", "odd"]);
});

test("combineSentStatusRows marks fixture rows and applies display ordering across both sources", () => {
  const real = [row({ id: "real-ordinary", transportClass: "ordinary", isFixture: false })];
  const fixture = [row({ id: "fixture-emergency", transportClass: "emergency", isFixture: false })];
  const combined = combineSentStatusRows(real, fixture);
  assert.equal(combined.length, 2);
  assert.equal(combined[0].id, "fixture-emergency");
  assert.equal(combined[0].isFixture, true, "fixture rows must always be marked");
  assert.equal(combined[1].isFixture, false);
});

// DT-09: a message the Station accepted is queued there, not sent or delivered.
test("a message accepted by the Station reads \"Queued at Station\", never Sent or Delivered", () => {
  const accepted = mapStationHistoryEntryToRow({
    observation_id: "obs-q",
    present_in_postfix: true,
    sender: "ship@station.test",
    recipients: [{ address: "harbor.office@example.test" }]
  });
  assert.equal(accepted.state, "queued");
  const label = sentStateLabel(accepted.state);
  assert.equal(label, "Queued at Station");
  assert.doesNotMatch(label, /\bsent\b|delivered/i);
});

test("only the delivered state says Delivered, and no state reads plain Sent", () => {
  for (const [state, label] of Object.entries(SENT_STATE_LABEL)) {
    assert.doesNotMatch(label, /\bsent\b/i, `${state} must not read "Sent"`);
    if (state !== "delivered") {
      assert.doesNotMatch(label, /delivered/i, `${state} must not read "Delivered"`);
    }
  }
});

test("Station acceptance never upgrades to a sent or delivered label as evidence weakens", () => {
  const leftQueue = mapStationHistoryEntryToRow({ observation_id: "obs-l", present_in_postfix: false, left_postfix_at_unix: 5 });
  assert.doesNotMatch(sentStateLabel(leftQueue.state), /\bsent\b|delivered/i);
  const nothingKnown = mapStationHistoryEntryToRow({ observation_id: "obs-u", present_in_postfix: false });
  assert.equal(sentStateLabel(nothingKnown.state), "Unknown / unconfirmed");
  assert.equal(sentStateLabel("made_up_state"), "Unknown / unconfirmed");
});

// #106 (#13 item 3, Decision 0009): Important is display-only. Rows that
// differ only in Important must keep the same State, sort order and next
// actions, and Station evidence never gains an Important value it doesn't
// carry. A mutation that sorts by Important (primary key or tie-break)
// fails the tests below.

const IMPORTANT_VALUES = [true, false, null];
const ALL_STATES = Object.keys(SENT_STATE_LABEL);
const ALL_TRANSPORT_CLASSES = ["emergency", "ordinary", "unclassified"];

// Every way of giving `count` rows an Important value of true, false or null.
function importantAssignments(count) {
  let assignments = [[]];
  for (let i = 0; i < count; i += 1) {
    assignments = assignments.flatMap((prefix) => IMPORTANT_VALUES.map((value) => [...prefix, value]));
  }
  return assignments;
}

function withImportant(rows, assignment) {
  return rows.map((r, index) => ({ ...r, important: assignment[index] }));
}

test("rows that differ only in Important keep the same state label and next actions, in every state and transport class", () => {
  for (const state of ALL_STATES) {
    for (const transportClass of ALL_TRANSPORT_CLASSES) {
      const [baseline, ...variants] = IMPORTANT_VALUES.map((important) => row({ state, transportClass, important }));
      for (const variant of variants) {
        const context = `${state}/${transportClass}, important=${variant.important}`;
        assert.equal(variant.state, baseline.state, context);
        assert.equal(sentStateLabel(variant.state), sentStateLabel(baseline.state), context);
        assert.deepEqual(validNextActions(variant), validNextActions(baseline), context);
      }
    }
  }
});

// Rows chosen so any Important-based ordering shows: an older and a newer
// row in each band, and two ordinary rows first seen at the same second
// (only a tie-break on Important could reorder those).
const ORDER_PROBE_ROWS = [
  row({ id: "ordinary-newest", transportClass: "ordinary", firstSeenUnix: 300 }),
  row({ id: "emergency-newer", transportClass: "emergency", firstSeenUnix: 250 }),
  row({ id: "unclassified-mid", transportClass: "unclassified", firstSeenUnix: 200 }),
  row({ id: "tie-a", transportClass: "ordinary", firstSeenUnix: 150 }),
  row({ id: "tie-b", transportClass: "ordinary", firstSeenUnix: 150 }),
  row({ id: "emergency-older", transportClass: "emergency", firstSeenUnix: 120 }),
  row({ id: "ordinary-oldest", transportClass: "ordinary", firstSeenUnix: 100 })
];
const ORDER_PROBE_EXPECTED = [
  "emergency-older",
  "emergency-newer",
  "ordinary-oldest",
  "tie-a",
  "tie-b",
  "unclassified-mid",
  "ordinary-newest"
];

test("sortForDisplay gives the same order for every assignment of Important across the rows", () => {
  const assignments = importantAssignments(ORDER_PROBE_ROWS.length);
  assert.equal(assignments.length, 3 ** ORDER_PROBE_ROWS.length);
  for (const assignment of assignments) {
    const sorted = sortForDisplay(withImportant(ORDER_PROBE_ROWS, assignment)).map((r) => r.id);
    assert.deepEqual(sorted, ORDER_PROBE_EXPECTED, `important=${JSON.stringify(assignment)}`);
  }
});

test("marking only the newest ordinary row Important leaves it last, behind older ordinary and unclassified rows", () => {
  const rows = ORDER_PROBE_ROWS.map((r) => ({ ...r, important: r.id === "ordinary-newest" ? true : false }));
  assert.deepEqual(sortForDisplay(rows).map((r) => r.id), ORDER_PROBE_EXPECTED);
});

test("combineSentStatusRows gives the same order and fixture marking whatever Important says on real or fixture rows", () => {
  const real = ORDER_PROBE_ROWS.slice(0, 4);
  const fixture = ORDER_PROBE_ROWS.slice(4);
  const baseline = combineSentStatusRows(real, fixture).map((r) => [r.id, r.isFixture]);
  for (const assignment of importantAssignments(ORDER_PROBE_ROWS.length)) {
    const combined = combineSentStatusRows(withImportant(real, assignment.slice(0, 4)), withImportant(fixture, assignment.slice(4)));
    assert.deepEqual(combined.map((r) => [r.id, r.isFixture]), baseline, `important=${JSON.stringify(assignment)}`);
  }
});

test("sortForDisplay leaves every row's Important, transport class and state as given", () => {
  const rows = withImportant(ORDER_PROBE_ROWS, [true, false, null, true, false, null, true]);
  const before = structuredClone(rows);
  const sorted = sortForDisplay(rows);
  assert.deepEqual(rows, before, "the input array and its rows are not changed");
  for (const sortedRow of sorted) {
    assert.deepEqual(sortedRow, before.find((r) => r.id === sortedRow.id));
  }
});

test("Station evidence with Important-like fields maps to the same row, with Important still unknown", () => {
  const entry = {
    observation_id: "obs-imp",
    queue_id: "IMP1",
    first_seen_at_unix: 1000,
    last_seen_at_unix: 1005,
    sender: "ship@station.test",
    message_size: 512,
    recipients: [{ address: "harbor.office@example.test" }],
    present_in_postfix: true,
    left_postfix_at_unix: null
  };
  const baseline = mapStationHistoryEntryToRow(entry);
  for (const extra of [
    { important: true },
    { important: false },
    { priority: "high" },
    { importance: "high" },
    { x_priority: "1 (Highest)" }
  ]) {
    const mapped = mapStationHistoryEntryToRow({ ...entry, ...extra });
    assert.deepEqual(mapped, baseline, `extra fields ${JSON.stringify(extra)}`);
    assert.equal(mapped.important, null);
    assert.equal(mapped.transportClass, "unclassified");
  }
});

// #13 / #82: a row from the Station's account Sent read never takes
// Important, a transport class or a stronger state from fields on the message.
// The parser drops unknown fields (station/status-parse.js); this pins the
// mapping too, in case one ever reaches it.
test("account Sent rows from the Station keep Important unknown and the class unclassified, whatever the message carries", async () => {
  const { mapAccountSentMessageToRow } = await import("./sent-status-model.js");
  const { normalizeImportance } = await import("../lib/importance.js");
  const base = {
    observation_id: "o1", message_id: "<m@a.test>",
    strongest_recorded_step: "left_postfix_queue", currently_present_in_postfix: false
  };
  const plain = mapAccountSentMessageToRow(base);
  const loud = mapAccountSentMessageToRow({
    ...base, important: true, priority: "highest", transport_class: "emergency", state: "delivered",
    confirmed_receipt_at_unix: 1700000000
  });
  assert.deepEqual(loud, plain);
  assert.equal(loud.important, null);
  assert.equal(normalizeImportance(loud).state, "unknown");
  assert.equal(loud.transportClass, "unclassified");
  assert.equal(loud.state, "left_local_queue");
  assert.equal(loud.confirmedReceiptAtUnix, null);
});
