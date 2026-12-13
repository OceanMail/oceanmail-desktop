import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NOTIFICATION_CATEGORIES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  categoryAllows,
  categoryById
} from "./notification-categories.js";
import {
  DEFAULT_PREFERENCES,
  mergeWithDefaults,
  createPreferencesStore,
  createInMemoryStorageArea
} from "./preferences.js";
import { NOTICE_KINDS } from "./notice-policy.js";

// STATIC / UNIT: DT-15 (UI-59) category preferences. No Thunderbird.

test("Grid status is on by default (UI-59)", () => {
  assert.equal(DEFAULT_PREFERENCES.notifyGridStatus, true);
  assert.equal(categoryAllows(mergeWithDefaults({}), "grid-status"), true);
  assert.equal(categoryAllows(undefined, "grid-status"), true);
});

test("every category except Emergency has its own preference key and a boolean default", () => {
  const keys = new Set();
  for (const c of NOTIFICATION_CATEGORIES) {
    if (c.locked) {
      assert.equal(c.prefKey, null);
      continue;
    }
    assert.match(c.prefKey, /^notify[A-Z]/);
    assert.ok(!keys.has(c.prefKey), `${c.prefKey} is unique`);
    keys.add(c.prefKey);
    assert.equal(typeof DEFAULT_NOTIFICATION_PREFERENCES[c.prefKey], "boolean");
    assert.ok(c.label && c.description, `${c.id} has text`);
  }
  assert.equal(new Set(NOTIFICATION_CATEGORIES.map((c) => c.id)).size, NOTIFICATION_CATEGORIES.length);
});

test("category ids are exactly DT-14's notice kinds", () => {
  // A kind renamed on one side only would count as "unknown, allowed" and
  // its setting would silently stop working.
  assert.deepEqual(NOTIFICATION_CATEGORIES.map((c) => c.id).sort(), Object.values(NOTICE_KINDS).sort());
  assert.deepEqual(NOTIFICATION_CATEGORIES.map((c) => c.id).sort(), ["arrival", "emergency", "grid-status", "weather"]);
});

test("a category turned off blocks its kind and nothing else", () => {
  const prefs = mergeWithDefaults({ notifyGridStatus: false });
  assert.equal(categoryAllows(prefs, "grid-status"), false);
  assert.equal(categoryAllows(prefs, "arrival"), true);
  assert.equal(categoryAllows(prefs, "weather"), true);
});

test("Emergency cannot be turned off, whatever is stored", () => {
  assert.equal(categoryById("emergency").locked, true);
  const prefs = mergeWithDefaults({ notifyEmergency: false, emergency: false });
  assert.equal(categoryAllows(prefs, "emergency"), true);
});

test("an unknown kind is allowed, so settings never hide what the user did not choose", () => {
  const allOff = mergeWithDefaults({ notifyGridStatus: false, notifyArrival: false, notifyWeather: false });
  assert.equal(categoryAllows(allOff, "something-new"), true);
  assert.equal(categoryAllows(allOff, undefined), true);
});

test("corrupt stored values fall back to the category default", () => {
  const prefs = mergeWithDefaults({ notifyGridStatus: "no", notifyArrival: 0, notifyWeather: null });
  assert.equal(prefs.notifyGridStatus, true);
  assert.equal(prefs.notifyArrival, true);
  assert.equal(prefs.notifyWeather, true);
});

test("a category choice is saved and survives a new store on the same storage", async () => {
  const storageArea = createInMemoryStorageArea();
  await createPreferencesStore(storageArea).set({ notifyGridStatus: false });
  const loaded = await createPreferencesStore(storageArea).load();
  assert.equal(loaded.notifyGridStatus, false);
  assert.equal(loaded.notifyArrival, true);
  assert.equal(loaded.theme, "system");
});

test("changing one category writes only that key, so two windows never undo each other", async () => {
  const writes = [];
  const base = createInMemoryStorageArea();
  const storageArea = { get: (k) => base.get(k), set: (v) => { writes.push(Object.keys(v)); return base.set(v); } };
  await createPreferencesStore(storageArea).set({ notifyWeather: false });
  assert.deepEqual(writes, [["notifyWeather"]]);
});
