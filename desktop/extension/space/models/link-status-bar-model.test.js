import test from "node:test";
import assert from "node:assert/strict";
import { buildLinkStatusBar, formatMinutesAgo, gridLastContactUnix, STATUS_FIELD_IDS } from "./link-status-bar-model.js";
import {
  FIXTURE_NOW_UNIX as NOW, healthyLinkFixture, unobservedLinkFixture, staleLinkFixture, outboundQueueFixture
} from "../fixtures/link-status-bar-fixtures.js";

const texts = (bar) => bar.fields.map((f) => f.text);

test("healthy link: four fields in design order, Grid reads 'last contact N min ago'", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture(), outboundQueue: outboundQueueFixture(2) });
  assert.deepEqual(bar.fields.map((f) => f.id), [...STATUS_FIELD_IDS]);
  assert.deepEqual(texts(bar), [
    "Internet: unverified",
    "Radio: rig answering, read just now",
    "Grid: last contact 7 min ago",
    "↑ 2 queued"
  ]);
  assert.equal(bar.summary, texts(bar).join(", "));
});

test("Grid uses the newest recorded process success across remote systems", () => {
  assert.equal(gridLastContactUnix(healthyLinkFixture()), NOW - 420);
  assert.equal(gridLastContactUnix(staleLinkFixture()), null);
  assert.equal(gridLastContactUnix(unobservedLinkFixture()), null);
  assert.equal(gridLastContactUnix(null), null);
});

test("Grid never claims a connected state", () => {
  for (const link of [healthyLinkFixture(), staleLinkFixture(), unobservedLinkFixture(), null]) {
    const grid = buildLinkStatusBar({ nowUnix: NOW, online: true, link }).fields[2];
    assert.doesNotMatch(grid.text, /connected/i);
  }
});

test("nothing observed: every field says so in words", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: unobservedLinkFixture(), outboundQueue: null });
  assert.deepEqual(texts(bar), [
    "Internet: unverified", "Radio: not observed", "Grid: no contact recorded", "Queued: not observed"
  ]);
});

test("no Station link read (unpaired or unreachable): not reported, not invented", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: false, link: null, outboundQueue: null });
  assert.deepEqual(texts(bar), [
    "Internet: offline", "Radio: not reported", "Grid: not reported", "Queued: not observed"
  ]);
});

test("stale rig reading is called stale, with its age", () => {
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: staleLinkFixture(), outboundQueue: outboundQueueFixture(0) });
  assert.equal(bar.fields[1].text, "Radio: stale, last read 30 min ago");
  assert.equal(bar.fields[1].tone, "warn");
  assert.equal(bar.fields[3].text, "↑ 0 queued");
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
