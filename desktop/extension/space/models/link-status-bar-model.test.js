import test from "node:test";
import assert from "node:assert/strict";
import { buildLinkStatusBar, formatMinutesAgo, STATUS_FIELD_IDS } from "./link-status-bar-model.js";
import {
  FIXTURE_NOW_UNIX as NOW, healthyLinkFixture, unobservedLinkFixture, staleLinkFixture
} from "../fixtures/link-status-bar-fixtures.js";

const texts = (bar) => bar.fields.map((f) => f.text);

test("healthy link: four fields in design order", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture() });
  assert.deepEqual(bar.fields.map((f) => f.id), [...STATUS_FIELD_IDS]);
  assert.deepEqual(texts(bar), [
    "Internet: unverified",
    "Radio: rig answering, read just now",
    "Grid: not reported",
    "Queued: not reported"
  ]);
  assert.equal(bar.summary, texts(bar).join(", "));
});

test("Grid and Queued read 'not reported': Station serves no Grid freshness, and the queue read needs auth", () => {
  for (const link of [healthyLinkFixture(), staleLinkFixture(), unobservedLinkFixture(), null]) {
    const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link });
    assert.equal(bar.fields[2].text, "Grid: not reported");
    assert.equal(bar.fields[3].text, "Queued: not reported");
    assert.doesNotMatch(bar.summary, /no contact recorded|queued$/);
  }
});

test("Grid never claims a connected state", () => {
  for (const link of [healthyLinkFixture(), staleLinkFixture(), unobservedLinkFixture(), null]) {
    const grid = buildLinkStatusBar({ nowUnix: NOW, online: true, link }).fields[2];
    assert.doesNotMatch(grid.text, /connected/i);
  }
});

test("nothing observed: every field says so in words", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: unobservedLinkFixture() });
  assert.deepEqual(texts(bar), [
    "Internet: unverified", "Radio: not observed", "Grid: not reported", "Queued: not reported"
  ]);
});

test("no Station link read (unpaired or unreachable): not reported, not invented", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: false, link: null });
  assert.deepEqual(texts(bar), [
    "Internet: offline", "Radio: not reported", "Grid: not reported", "Queued: not reported"
  ]);
});

test("stale rig reading is called stale, with its age", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: staleLinkFixture() });
  assert.equal(bar.fields[1].text, "Radio: stale, last read 30 min ago");
  assert.equal(bar.fields[1].tone, "warn");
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
  const radio = bar.fields[1];
  assert.match(radio.text, /^Radio: rig answering, read (just now|\d+ min ago); Station not answering, as of \d\d:\d\d$/);
  assert.equal(radio.tone, "warn");
  assert.doesNotMatch(bar.summary, /connected|online|contact/i);
  // Grid and Queued are unchanged; a live read carries no note.
  assert.equal(bar.fields[2].text, "Grid: not reported");
  const live = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture() });
  assert.doesNotMatch(live.fields[1].text, /as of/);
});

test("last-known link: an unobserved radio stays neutral, still marked with the read time", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: unobservedLinkFixture(), linkReadAtUnix: NOW - 60 });
  assert.match(bar.fields[1].text, /^Radio: not observed; Station not answering, as of \d\d:\d\d$/);
  assert.equal(bar.fields[1].tone, "none");
});
