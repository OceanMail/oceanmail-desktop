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
