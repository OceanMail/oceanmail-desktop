// DT-14 (UI-57): every notice is quiet. Desktop has no Emergency notice
// and no interrupting path (#340).

import test from "node:test";
import assert from "node:assert/strict";
import { NOTICE_KINDS, QUIET_NOTICE_LIMIT, createNotifier } from "./notice-policy.js";

test("an ordinary arrival is kept quietly for a view", async () => {
  const shown = [];
  const notifier = createNotifier({ onQuiet: (n) => shown.push(n) });
  const notice = { kind: NOTICE_KINDS.ARRIVAL, title: "New mail", message: "From Alice" };

  assert.deepEqual(await notifier.notify(notice), { kept: true });
  assert.deepEqual(shown, [notice]);
  assert.deepEqual(notifier.quietNotices(), [notice]);
});

test("there is no Emergency notice kind (#340)", () => {
  assert.deepEqual(Object.values(NOTICE_KINDS).sort(), ["arrival", "grid-status", "weather"]);
});

test("a notice that calls itself Emergency gets no system alert and no special path (#340)", async () => {
  // The notifier no longer takes browser.notifications at all; a caller
  // that still passes one must not see it used.
  const created = [];
  const notifications = { create: async (id, options) => { created.push({ id, options }); return id; } };
  let loads = 0;
  const notifier = createNotifier({ notifications, loadPreferences: async () => { loads += 1; return {}; } });
  for (const kind of ["emergency", "Emergency", "EMERGENCY"]) {
    assert.deepEqual(await notifier.notify({ kind, title: "Emergency" }), { kept: true }, kind);
  }
  assert.equal(created.length, 0);
  assert.equal(loads, 3, "it waits on the settings like any other notice");
});

test("an Important arrival and a weather notice are kept like any other (Q21 open)", async () => {
  const notifier = createNotifier();
  assert.deepEqual(await notifier.notify({ kind: NOTICE_KINDS.ARRIVAL, important: true }), { kept: true });
  assert.deepEqual(await notifier.notify({ kind: NOTICE_KINDS.WEATHER }), { kept: true });
  assert.equal(notifier.quietNotices().length, 2);
});

test("quiet notices are capped, dropping the oldest", async () => {
  const notifier = createNotifier();
  for (let i = 0; i < QUIET_NOTICE_LIMIT + 5; i += 1) {
    await notifier.notify({ kind: NOTICE_KINDS.ARRIVAL, n: i });
  }
  const kept = notifier.quietNotices();
  assert.equal(kept.length, QUIET_NOTICE_LIMIT);
  assert.equal(kept[0].n, 5);
  assert.equal(kept.at(-1).n, QUIET_NOTICE_LIMIT + 4);
});

// DT-15: notification categories. A notice whose category the user turned
// off is dropped.
test("a notice whose category is off is dropped, others are kept", async () => {
  const quietSeen = [];
  const notifier = createNotifier({
    onQuiet: (n) => quietSeen.push(n),
    loadPreferences: async () => ({ notifyArrival: false })
  });
  const arrival = { kind: NOTICE_KINDS.ARRIVAL, title: "New mail" };
  const grid = { kind: NOTICE_KINDS.GRID_STATUS, title: "Grid contact" };
  assert.deepEqual(await notifier.notify(arrival), { kept: false, reason: "category_off" });
  assert.deepEqual(await notifier.notify(grid), { kept: true });
  assert.deepEqual(notifier.quietNotices(), [grid]);
  assert.deepEqual(quietSeen, [grid]);
});

test("settings are read for each notice, so a change applies to the next one", async () => {
  let prefs = { notifyWeather: true };
  const notifier = createNotifier({ loadPreferences: async () => prefs });
  const weather = { kind: NOTICE_KINDS.WEATHER };
  assert.equal((await notifier.notify(weather)).reason, undefined);
  prefs = { notifyWeather: false };
  assert.equal((await notifier.notify(weather)).reason, "category_off");
  prefs = { notifyWeather: true };
  assert.equal((await notifier.notify(weather)).reason, undefined);
  assert.equal(notifier.quietNotices().length, 2);
});

test("settings that cannot be read keep the notice", async (t) => {
  t.mock.method(console, "error", () => {});
  const notifier = createNotifier({
    loadPreferences: async () => {
      throw new Error("storage unavailable");
    }
  });
  const notice = { kind: NOTICE_KINDS.ARRIVAL };
  assert.deepEqual(await notifier.notify(notice), { kept: true });
  assert.deepEqual(notifier.quietNotices(), [notice]);
});

test("unknown kinds are kept whatever the settings say", async () => {
  const notifier = createNotifier({
    loadPreferences: async () => ({ notifyArrival: false, notifyGridStatus: false, notifyWeather: false })
  });
  const notice = { kind: "priority" };
  await notifier.notify(notice);
  assert.deepEqual(notifier.quietNotices(), [notice]);
});

test("quiet notices keep their arrival order when settings reads finish out of order (#148 N1)", async () => {
  // The first read is slow, the second fast: without ordering, the second
  // notice would be kept first.
  const pending = [];
  const notifier = createNotifier({
    loadPreferences: () => new Promise((resolve) => pending.push(resolve)),
    onQuiet: (notice) => seen.push(notice.title)
  });
  const seen = [];
  const first = notifier.notify({ kind: NOTICE_KINDS.ARRIVAL, title: "first" });
  const second = notifier.notify({ kind: NOTICE_KINDS.GRID_STATUS, title: "second" });
  assert.equal(pending.length, 2, "both settings reads start when the notices arrive");
  pending[1]({});
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, [], "the second notice waits for the first");
  pending[0]({});
  await Promise.all([first, second]);
  assert.deepEqual(seen, ["first", "second"]);
  assert.deepEqual(notifier.quietNotices().map((notice) => notice.title), ["first", "second"]);
});

test("a dropped or failing quiet notice does not hold up the next one (#148 N1)", async () => {
  let calls = 0;
  const notifier = createNotifier({
    loadPreferences: async () => ({ notifyArrival: false }),
    onQuiet: (notice) => {
      calls += 1;
      if (notice.title === "boom") {
        throw new Error("view failed");
      }
    }
  });
  const dropped = notifier.notify({ kind: NOTICE_KINDS.ARRIVAL, title: "off" });
  const failing = notifier.notify({ kind: NOTICE_KINDS.GRID_STATUS, title: "boom" });
  const after = notifier.notify({ kind: NOTICE_KINDS.GRID_STATUS, title: "after" });
  assert.equal((await dropped).reason, "category_off");
  await assert.rejects(failing, /view failed/);
  assert.deepEqual(await after, { kept: true });
  assert.equal(calls, 2);
  assert.deepEqual(notifier.quietNotices().map((notice) => notice.title), ["boom", "after"]);
});
