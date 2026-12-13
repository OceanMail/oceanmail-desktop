// Persisted OceanMail page preferences: theme, Watch/Compact mode and the
// notification categories (DT-15, lib/notification-categories.js).
// Backed by browser.storage.local so choices survive restarts, but the
// storage area is injected so this module has no hard dependency on the
// `browser` global and is directly unit testable.
//
// `navCollapsed` was removed with the native-Thunderbird-shell pivot
// (docs/decisions/0007-native-thunderbird-shell.md): there is no longer an
// in-page primary navigation rail to collapse — navigation is exclusively
// Thunderbird's native Spaces toolbar.

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  normalizeNotificationPreferences
} from "./notification-categories.js";

export const DEFAULT_PREFERENCES = Object.freeze({
  theme: "system", // "system" | "light" | "dark"
  watchMode: false,
  // One boolean per notification category, e.g. notifyGridStatus: true.
  ...DEFAULT_NOTIFICATION_PREFERENCES
});

const VALID_THEMES = new Set(["system", "light", "dark"]);

/**
 * Merge a possibly-partial/legacy stored object with current defaults so a
 * fresh install, an older snapshot, or a corrupted partial write all produce
 * a complete, valid preferences object.
 *
 * @param {object} [stored]
 * @returns {typeof DEFAULT_PREFERENCES}
 */
export function mergeWithDefaults(stored) {
  const merged = { ...DEFAULT_PREFERENCES, ...(stored || {}) };
  // Drop a legacy `navCollapsed` key from an older stored snapshot rather
  // than carrying it forward as dead state.
  delete merged.navCollapsed;
  if (!VALID_THEMES.has(merged.theme)) {
    merged.theme = DEFAULT_PREFERENCES.theme;
  }
  if (typeof merged.watchMode !== "boolean") {
    merged.watchMode = DEFAULT_PREFERENCES.watchMode;
  }
  normalizeNotificationPreferences(merged);
  return merged;
}

/**
 * @param {{get: (keys: string[]) => Promise<object>, set: (values: object) => Promise<void>}} storageArea
 *   Matches the shape of browser.storage.local. Pass a fake in-memory
 *   implementation in tests.
 */
export function createPreferencesStore(storageArea) {
  async function load() {
    const stored = await storageArea.get(Object.keys(DEFAULT_PREFERENCES));
    return mergeWithDefaults(stored);
  }

  // Serializes writes within this store instance so two overlapping set()
  // calls from the same page (e.g. a user toggling theme and watch mode in
  // quick succession) each apply their partial update against the true
  // latest state rather than a load() snapshot taken before an earlier
  // in-flight set() landed.
  //
  // This queue is local to one module instance, so it does nothing for two
  // separate OceanMail windows, which each get their own store and queue.
  // That cross-window case is instead handled by writing only the keys
  // named in `partial` back to storageArea rather than the whole merged
  // object: browser.storage.local.set() already merges by top-level key,
  // so a window writing `theme` never touches a `watchMode` value a second
  // window wrote concurrently, regardless of which stale copy of the other
  // key this window's load() happened to read. Two windows changing the
  // *same* key at the same time still resolve last-write-wins, same as any
  // single write to that key would.
  let writeQueue = Promise.resolve();

  function set(partial) {
    const next = writeQueue.then(async () => {
      const current = await load();
      const merged = mergeWithDefaults({ ...current, ...partial });
      const toWrite = {};
      for (const key of Object.keys(partial)) {
        if (key in merged) {
          toWrite[key] = merged[key];
        }
      }
      await storageArea.set(toWrite);
      return merged;
    });
    // Keep the chain alive even if this write rejects, so a later queued
    // write still runs against the store's actual current state rather
    // than being permanently blocked behind a failed one.
    writeQueue = next.catch(() => {});
    return next;
  }

  return { load, set };
}

/**
 * A minimal in-memory storage area matching browser.storage.local's Promise
 * based get/set contract. Used as the default when no real extension
 * storage is available (e.g. under node:test, or before browser.storage
 * resolves), and directly reusable by tests.
 */
export function createInMemoryStorageArea(initial = {}) {
  let data = { ...initial };
  return {
    async get(keys) {
      if (!keys) {
        return { ...data };
      }
      const result = {};
      for (const key of keys) {
        if (key in data) {
          result[key] = data[key];
        }
      }
      return result;
    },
    async set(values) {
      data = { ...data, ...values };
    }
  };
}
