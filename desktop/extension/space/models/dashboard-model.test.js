import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDashboardModel, computeWarnings, STATION_STATES } from "./dashboard-model.js";

const LINK = Object.freeze({ observed_at_unix: 1_000 });

test("buildDashboardModel: not paired means no Station data and an info note, not a failure", () => {
  const model = buildDashboardModel({ station: { state: "not_paired" }, internetOnline: true });
  assert.equal(model.stationConnectivity.state, "not_paired");
  assert.equal(model.stationConnectivity.answered, false);
  assert.equal(model.queue, null);
  assert.equal(model.observer, null);
  assert.equal(model.security, null);
  assert.deepEqual(model.warnings.map((w) => w.severity), ["info"]);
  assert.match(model.warnings[0].message, /not paired/);
});

test("buildDashboardModel: a paired Station that answered has no warnings", () => {
  const model = buildDashboardModel({ station: { state: "ok", link: LINK, linkReadAtUnix: null }, internetOnline: true });
  assert.equal(model.stationConnectivity.state, "ok");
  assert.equal(model.stationConnectivity.answered, true);
  assert.equal(model.stationConnectivity.lastKnownReadAtUnix, null);
  assert.deepEqual(model.warnings, []);
});

test("buildDashboardModel: a Station that did not answer keeps the last read time only with a recalled link", () => {
  const recalled = buildDashboardModel({ station: { state: "unreachable", link: LINK, linkReadAtUnix: 900 }, internetOnline: true });
  assert.equal(recalled.stationConnectivity.state, "unreachable");
  assert.equal(recalled.stationConnectivity.lastKnownReadAtUnix, 900);
  assert.match(recalled.warnings[0].message, /did not answer/);
  const nothing = buildDashboardModel({ station: { state: "unreachable", link: null, linkReadAtUnix: 900 }, internetOnline: true });
  assert.equal(nothing.stationConnectivity.lastKnownReadAtUnix, null);
});

test("buildDashboardModel: an unknown or missing state is an error, never ok", () => {
  for (const station of [{ state: "bogus" }, {}, null, undefined]) {
    const model = buildDashboardModel({ station, internetOnline: true });
    assert.equal(model.stationConnectivity.state, "error");
    assert.equal(model.stationConnectivity.answered, false);
  }
});

test("buildDashboardModel never invents queue, storage, Grid, budgets or regional data, even when the Station answered", () => {
  const model = buildDashboardModel({ station: { state: "ok", link: LINK }, internetOnline: true });
  assert.equal(model.queue, null);
  assert.equal(model.security, null);
  assert.equal(model.gridLastCustodyRecordUnix, null);
  assert.equal(model.budgets, null);
  assert.equal(model.regionalDataVersion, null);
});

test("buildDashboardModel reflects this device's own internet signal distinctly from Station", () => {
  const station = { state: "not_paired" };
  assert.equal(buildDashboardModel({ station, internetOnline: true }).internet.online, true);
  assert.equal(buildDashboardModel({ station, internetOnline: false }).internet.online, false);
});

test("#342 computeWarnings: waiting for approval is a notice, not a fault", () => {
  const [w] = computeWarnings({ stationConnectivity: { state: "waiting_for_approval" } });
  assert.equal(w.severity, "info");
  assert.match(w.message, /waits for a Station admin's approval/);
});

test("computeWarnings: every failed state warns that state is unavailable, not zero", () => {
  for (const state of ["unauthorized", "forbidden", "unreachable", "error", "not_found", "rate_limited", "local"]) {
    const [w] = computeWarnings({ stationConnectivity: { state } });
    assert.equal(w.severity, "warning", state);
    assert.match(w.message, /unavailable, not zero/, state);
  }
  assert.match(computeWarnings({ stationConnectivity: { state: "forbidden" } })[0].message, /refused/);
  assert.match(computeWarnings({ stationConnectivity: { state: "local" } })[0].message, /was not read/);
  assert.match(computeWarnings({ stationConnectivity: { state: "not_found" } })[0].message, /does not offer this read/);
  assert.match(computeWarnings({ stationConnectivity: { state: "rate_limited" } })[0].message, /try again shortly/);
});

test("Dashboard model wording follows the Grid ruling: no reachable, connected or last contact", () => {
  for (const state of STATION_STATES) {
    for (const w of computeWarnings({ stationConnectivity: { state } })) {
      assert.doesNotMatch(w.message, /reachable|connected|last contact/i, state);
    }
  }
});
