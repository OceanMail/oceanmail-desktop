import test from "node:test";
import assert from "node:assert/strict";
import { buildLinkStatusBar, formatMinutesAgo, STATUS_FIELD_IDS } from "./link-status-bar-model.js";
import {
  FIXTURE_NOW_UNIX as NOW, healthyLinkFixture, unobservedLinkFixture, staleLinkFixture, queueSummaryFixture
} from "../fixtures/link-status-bar-fixtures.js";

const texts = (bar) => bar.fields.map((f) => f.text);
const byId = (bar, id) => bar.fields.find((f) => f.id === id);

test("healthy link: five fields, Station first, then the design order", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture(), stationState: "ok" });
  assert.deepEqual(bar.fields.map((f) => f.id), [...STATUS_FIELD_IDS]);
  assert.deepEqual(STATUS_FIELD_IDS, ["station", "internet", "radio", "grid", "queue"]);
  assert.deepEqual(texts(bar), [
    "Station: answering",
    "Internet: unverified",
    "Radio: rig answering, read just now",
    "Grid: not reported",
    "Queued: not reported"
  ]);
  assert.equal(bar.summary, texts(bar).join(", "));
});

test("Grid and Queued read 'not reported': Station serves no Grid freshness, and no queue read was given", () => {
  for (const link of [healthyLinkFixture(), staleLinkFixture(), unobservedLinkFixture(), null]) {
    const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link });
    assert.equal(bar.fields.find((f) => f.id === "grid").text, "Grid: not reported");
    assert.equal(bar.fields.find((f) => f.id === "queue").text, "Queued: not reported");
    assert.doesNotMatch(bar.summary, /no contact recorded|queued$/);
  }
});

test("Grid never claims a connected state", () => {
  for (const link of [healthyLinkFixture(), staleLinkFixture(), unobservedLinkFixture(), null]) {
    const grid = buildLinkStatusBar({ nowUnix: NOW, online: true, link }).fields.find((f) => f.id === "grid");
    assert.doesNotMatch(grid.text, /connected/i);
  }
});

test("nothing observed: every field says so in words", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: unobservedLinkFixture() });
  assert.deepEqual(texts(bar), [
    "Station: not read yet", "Internet: unverified", "Radio: not observed", "Grid: not reported", "Queued: not reported"
  ]);
});

test("no Station link read (unpaired or unreachable): not reported, not invented", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: false, link: null, stationState: "not_paired" });
  assert.deepEqual(texts(bar), [
    "Station: not paired", "Internet: offline", "Radio: not reported", "Grid: not reported", "Queued: not reported"
  ]);
});

test("stale rig reading is called stale, with its age", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: staleLinkFixture() });
  assert.equal(bar.fields.find((f) => f.id === "radio").text, "Radio: stale, last read 30 min ago");
  assert.equal(bar.fields.find((f) => f.id === "radio").tone, "warn");
});

test("every field carries state in text, not colour only", () => {
  const cases = [healthyLinkFixture(), staleLinkFixture(), unobservedLinkFixture(), null];
  for (const link of cases) {
    for (const f of buildLinkStatusBar({ nowUnix: NOW, online: true, link }).fields) {
      assert.ok(f.value.length > 0, `${f.id} has a text value`);
      assert.ok(f.text.includes(f.value), `${f.id} text shows its value`);
    }
  }
});

test("formatMinutesAgo", () => {
  assert.equal(formatMinutesAgo(1000, 1000), "just now");
  assert.equal(formatMinutesAgo(1000, 1001), "just now");
  assert.equal(formatMinutesAgo(1000, 940), "1 min ago");
  assert.equal(formatMinutesAgo(1000, 1000 - 7 * 60 - 30), "7 min ago");
  assert.equal(formatMinutesAgo(10_000, 10_000 - 3 * 3600), "3 h ago");
  assert.equal(formatMinutesAgo(1_000_000, 1_000_000 - 3 * 86400), "3 d ago");
});

// DT-17: a radio reading recalled because the Station did not answer keeps
// its value, says so with the read time, and is never shown as current.
test("last-known link: radio keeps its reading, marked 'Station not answering, as of HH:MM', warn tone", () => {
  const readAt = NOW - 300;
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture(), linkReadAtUnix: readAt });
  const radio = bar.fields.find((f) => f.id === "radio");
  assert.match(radio.text, /^Radio: rig answering, read (just now|\d+ min ago); Station not answering, as of \d\d:\d\d$/);
  assert.equal(radio.tone, "warn");
  assert.doesNotMatch(bar.summary, /connected|online|contact/i);
  // Grid and Queued are unchanged; a live read carries no note.
  assert.equal(bar.fields.find((f) => f.id === "grid").text, "Grid: not reported");
  const live = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture() });
  assert.doesNotMatch(live.fields.find((f) => f.id === "radio").text, /as of/);
});

test("last-known link: an unobserved radio stays neutral, still marked with the read time", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: unobservedLinkFixture(), linkReadAtUnix: NOW - 60 });
  assert.match(bar.fields.find((f) => f.id === "radio").text, /^Radio: not observed; Station not answering, as of \d\d:\d\d$/);
  assert.equal(bar.fields.find((f) => f.id === "radio").tone, "none");
});

// #69: the Station field tells the read's outcomes apart, in the Dashboard
// and Watch words; never "online", "connected", "contact" or "reachable".
const STATION_CASES = [
  ["ok", "Station: answering", "ok"],
  ["not_paired", "Station: not paired", "none"],
  ["unreachable", "Station: not answering", "down"],
  ["error", "Station: answered with an error", "down"],
  ["unauthorized", "Station: refused this computer (401)", "down"],
  ["waiting_for_approval", "Station: waiting for an admin's approval", "none"],
  ["forbidden", "Station: missing a permission (403)", "down"],
  ["local", "Station: not read (local error)", "none"],
  ["not_found", "Station: does not offer this read (404)", "down"],
  ["rate_limited", "Station: busy, try again shortly (429)", "none"],
  [undefined, "Station: not read yet", "none"],
  ["made-up", "Station: not read yet", "none"]
];

test("Station field: each read outcome has its own words and tone", () => {
  for (const [stationState, text, tone] of STATION_CASES) {
    const station = byId(buildLinkStatusBar({ nowUnix: NOW, online: true, link: null, stationState }), "station");
    assert.equal(station.text, text, String(stationState));
    assert.equal(station.tone, tone, String(stationState));
  }
  const texts = new Set(STATION_CASES.slice(0, 9).map(([, text]) => text));
  assert.equal(texts.size, 9, "no two outcomes share words");
});

test("Station field: a Station error and a refusal are never 'not answering'; no live-link words", () => {
  for (const stationState of ["error", "unauthorized", "forbidden", "not_found", "rate_limited", "local", "not_paired"]) {
    const text = byId(buildLinkStatusBar({ nowUnix: NOW, online: true, stationState }), "station").text;
    assert.doesNotMatch(text, /not answering/, stationState);
  }
  for (const [stationState] of STATION_CASES) {
    const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture(), stationState });
    assert.doesNotMatch(bar.summary, /online|connected|contact|reachable/i, String(stationState));
  }
});

test("Queued shows the count from a queue summary read, 0 included", () => {
  for (const [items, text] of [[2, "Queued: 2"], [0, "Queued: 0"]]) {
    const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture(), stationState: "ok",
      queue: queueSummaryFixture(items) });
    assert.equal(byId(bar, "queue").text, text);
    assert.equal(byId(bar, "queue").tone, "neutral");
    assert.doesNotMatch(bar.summary, /sent|delivered/i);
  }
});

test("Queued: a Station that could not read its queue is 'unknown', never 0", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, queue: queueSummaryFixture(null) });
  assert.equal(byId(bar, "queue").text, "Queued: unknown (the Station could not read its queue)");
  assert.equal(byId(bar, "queue").tone, "none");
});
