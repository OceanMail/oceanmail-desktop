// DT-14 (UI-57): only Emergency interrupts.

import test from "node:test";
import assert from "node:assert/strict";
import {
  DELIVERY,
  NOTICE_KINDS,
  QUIET_NOTICE_LIMIT,
  createNotifier,
  deliveryFor
} from "./notice-policy.js";

function fakeNotifications() {
  const created = [];
  return {
    created,
    async create(id, options) {
      created.push({ id, options });
      return id;
    }
  };
}

test("only an Emergency notice interrupts", () => {
  assert.equal(deliveryFor({ kind: NOTICE_KINDS.EMERGENCY }), DELIVERY.INTERRUPT);
  assert.equal(deliveryFor({ kind: NOTICE_KINDS.ARRIVAL }), DELIVERY.QUIET);
  assert.equal(deliveryFor({ kind: NOTICE_KINDS.GRID_STATUS }), DELIVERY.QUIET);
});

test("an emergency weather notice stays quiet until Q21 is answered", () => {
  assert.equal(deliveryFor({ kind: NOTICE_KINDS.WEATHER }), DELIVERY.QUIET);
});

test("an Important ordinary arrival is still quiet", () => {
  assert.equal(deliveryFor({ kind: NOTICE_KINDS.ARRIVAL, important: true }), DELIVERY.QUIET);
});

test("unknown, misspelt or missing kinds are quiet, never interrupting", () => {
  for (const notice of [{}, { kind: "Emergency" }, { kind: "EMERGENCY" }, { kind: "priority" }, null, undefined]) {
    assert.equal(deliveryFor(notice), DELIVERY.QUIET, JSON.stringify(notice));
  }
});

test("an ordinary arrival raises no system notification and is kept for a view", async () => {
  const notifications = fakeNotifications();
  const shown = [];
  const notifier = createNotifier({ notifications, onQuiet: (n) => shown.push(n) });
  const notice = { kind: NOTICE_KINDS.ARRIVAL, title: "New mail", message: "From Alice" };

  const result = await notifier.notify(notice);

  assert.deepEqual(result, { delivery: DELIVERY.QUIET, interrupted: false });
  assert.equal(notifications.created.length, 0);
  assert.deepEqual(shown, [notice]);
  assert.deepEqual(notifier.quietNotices(), [notice]);
});

test("an Emergency notice raises one system notification", async () => {
  const notifications = fakeNotifications();
  const notifier = createNotifier({ notifications, iconUrl: "icons/oceanmail-32.svg" });

  const result = await notifier.notify({
    kind: NOTICE_KINDS.EMERGENCY,
    title: "Emergency from Windward",
    message: "Man overboard, 12 nm NW"
  });

  assert.equal(result.delivery, DELIVERY.INTERRUPT);
  assert.equal(result.interrupted, true);
  assert.deepEqual(notifications.created, [{
    id: result.id,
    options: {
      type: "basic",
      title: "Emergency from Windward",
      message: "Man overboard, 12 nm NW",
      iconUrl: "icons/oceanmail-32.svg"
    }
  }]);
  assert.deepEqual(notifier.quietNotices(), []);
});

test("each Emergency gets its own notification id", async () => {
  const notifications = fakeNotifications();
  const notifier = createNotifier({ notifications });
  const a = await notifier.notify({ kind: NOTICE_KINDS.EMERGENCY });
  const b = await notifier.notify({ kind: NOTICE_KINDS.EMERGENCY });
  assert.notEqual(a.id, b.id);
  assert.equal(notifications.created[0].options.title, "Emergency");
});

test("an Emergency with no notifications API is kept, and says it did not interrupt", async () => {
  const notifier = createNotifier({});
  const notice = { kind: NOTICE_KINDS.EMERGENCY, title: "Emergency" };
  const result = await notifier.notify(notice);
  assert.deepEqual(result, {
    delivery: DELIVERY.QUIET,
    interrupted: false,
    reason: "notifications_unavailable"
  });
  assert.deepEqual(notifier.quietNotices(), [notice]);
});

test("an Emergency whose notification fails is kept, and says it did not interrupt", async () => {
  const quietSeen = [];
  const notifier = createNotifier({
    notifications: {
      async create() {
        throw new Error("notifications disabled");
      }
    },
    onQuiet: (n) => quietSeen.push(n)
  });
  const notice = { kind: NOTICE_KINDS.EMERGENCY, title: "Emergency" };
  const result = await notifier.notify(notice);
  assert.deepEqual(result, {
    delivery: DELIVERY.QUIET,
    interrupted: false,
    reason: "notifications_failed"
  });
  assert.deepEqual(notifier.quietNotices(), [notice]);
  assert.deepEqual(quietSeen, [notice]);
});

test("an Emergency whose notification throws synchronously is kept", async () => {
  const notifier = createNotifier({
    notifications: {
      create() {
        throw new Error("icon failed to load");
      }
    }
  });
  const notice = { kind: NOTICE_KINDS.EMERGENCY };
  const result = await notifier.notify(notice);
  assert.equal(result.interrupted, false);
  assert.equal(result.reason, "notifications_failed");
  assert.deepEqual(notifier.quietNotices(), [notice]);
});

test("quiet notices are capped, dropping the oldest", async () => {
  const notifier = createNotifier({ notifications: fakeNotifications() });
  for (let i = 0; i < QUIET_NOTICE_LIMIT + 5; i += 1) {
    await notifier.notify({ kind: NOTICE_KINDS.ARRIVAL, n: i });
  }
  const kept = notifier.quietNotices();
  assert.equal(kept.length, QUIET_NOTICE_LIMIT);
  assert.equal(kept[0].n, 5);
  assert.equal(kept.at(-1).n, QUIET_NOTICE_LIMIT + 4);
});

// DT-15: notification categories. A notice whose category the user turned
// off is dropped; Emergency never reads the settings.
test("a notice whose category is off is dropped, others are kept", async () => {
  const quietSeen = [];
  const notifier = createNotifier({
    notifications: fakeNotifications(),
    onQuiet: (n) => quietSeen.push(n),
    loadPreferences: async () => ({ notifyArrival: false })
  });
  const arrival = { kind: NOTICE_KINDS.ARRIVAL, title: "New mail" };
  const grid = { kind: NOTICE_KINDS.GRID_STATUS, title: "Grid contact" };
  assert.deepEqual(await notifier.notify(arrival), {
    delivery: DELIVERY.QUIET,
    interrupted: false,
    kept: false,
    reason: "category_off"
  });
  assert.deepEqual(await notifier.notify(grid), { delivery: DELIVERY.QUIET, interrupted: false });
  assert.deepEqual(notifier.quietNotices(), [grid]);
  assert.deepEqual(quietSeen, [grid]);
});

test("an Emergency never waits on or obeys the category settings", async () => {
  const notifications = fakeNotifications();
  let loads = 0;
  const notifier = createNotifier({
    notifications,
    loadPreferences: async () => {
      loads += 1;
      return { notifyArrival: false, notifyGridStatus: false, notifyWeather: false };
    }
  });
  const result = await notifier.notify({ kind: NOTICE_KINDS.EMERGENCY, title: "Emergency" });
  assert.equal(result.interrupted, true);
  assert.equal(notifications.created.length, 1);
  assert.equal(loads, 0);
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
  assert.deepEqual(await notifier.notify(notice), { delivery: DELIVERY.QUIET, interrupted: false });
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
  assert.equal((await after).interrupted, false);
  assert.equal(calls, 2);
  assert.deepEqual(notifier.quietNotices().map((notice) => notice.title), ["boom", "after"]);
});

test("an Emergency is not held behind a slow settings read (#148 N1)", async () => {
  const pending = [];
  const notifications = fakeNotifications();
  const notifier = createNotifier({
    notifications,
    loadPreferences: () => new Promise((resolve) => pending.push(resolve))
  });
  const ordinary = notifier.notify({ kind: NOTICE_KINDS.ARRIVAL, title: "slow" });
  const emergency = await notifier.notify({ kind: NOTICE_KINDS.EMERGENCY, title: "now" });
  assert.equal(emergency.interrupted, true);
  pending[0]({});
  await ordinary;
});
