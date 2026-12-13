// DT-15 (UI-59; 0.1 USER-INTERFACE-DESIGN "Background communications UX"):
// notification categories are configurable, and Grid-status notifications
// are on by default.
//
// Each category is one on/off preference, saved in browser.storage.local
// through lib/preferences.js. Each one is its own top-level storage key
// (`prefKey`), so two OceanMail windows changing two different categories
// at the same time never undo each other: browser.storage.local.set()
// merges by top-level key (see createPreferencesStore).
//
// Category ids are the notice kinds of DT-14's notice policy
// (NOTICE_KINDS in lib/notice-policy.js: "emergency", "arrival",
// "grid-status", "weather"; a test keeps the two lists equal). The
// notifier asks `categoryAllows(prefs, notice.kind)` before it keeps a
// non-Emergency notice, and drops the notice when its category is off.
//
// Emergency cannot be turned off. It is listed so the settings page says
// so, but it has no preference key, and `categoryAllows` always lets an
// Emergency notice through, whatever is stored.
//
// Weather notices: how emergency weather reaches the user is owner
// question Q21. This setting only turns ordinary weather notices on or off
// on this computer.
//
// A kind this module does not know is allowed. Turning categories off can
// only hide the notices the user chose to hide, never an unknown one.

export const NOTIFICATION_CATEGORIES = Object.freeze([
  Object.freeze({
    id: "emergency",
    label: "Emergency",
    description: "Emergency notices from the Station. These are always on and may interrupt you.",
    locked: true,
    prefKey: null,
    defaultOn: true
  }),
  Object.freeze({
    id: "grid-status",
    label: "Grid status",
    description: "When this Station's Grid contact starts, stops or goes stale.",
    locked: false,
    prefKey: "notifyGridStatus",
    defaultOn: true
  }),
  Object.freeze({
    id: "arrival",
    label: "New mail",
    description: "New mail in Available or your Inbox.",
    locked: false,
    prefKey: "notifyArrival",
    defaultOn: true
  }),
  Object.freeze({
    id: "weather",
    label: "Weather notices",
    description: "Ordinary weather notices received over the Grid.",
    locked: false,
    prefKey: "notifyWeather",
    defaultOn: true
  })
]);

/** The preference defaults for every category that can be turned off. */
export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze(
  Object.fromEntries(
    NOTIFICATION_CATEGORIES.filter((c) => !c.locked).map((c) => [c.prefKey, c.defaultOn])
  )
);

/** @returns {object|undefined} the category with this id. */
export function categoryById(id) {
  return NOTIFICATION_CATEGORIES.find((c) => c.id === id);
}

/**
 * Whether a notice of this kind may be shown, given loaded preferences.
 *
 * @param {object} prefs - from preferences.load()
 * @param {string} kind - a notice kind, the same as a category id
 * @returns {boolean}
 */
export function categoryAllows(prefs, kind) {
  const category = categoryById(kind);
  if (!category || category.locked) {
    return true;
  }
  const value = prefs ? prefs[category.prefKey] : undefined;
  return typeof value === "boolean" ? value : category.defaultOn;
}

/**
 * Replace each category value that is not a boolean with its default.
 * Used by preferences.mergeWithDefaults.
 *
 * @param {object} merged - modified in place
 */
export function normalizeNotificationPreferences(merged) {
  for (const [key, fallback] of Object.entries(DEFAULT_NOTIFICATION_PREFERENCES)) {
    if (typeof merged[key] !== "boolean") {
      merged[key] = fallback;
    }
  }
  return merged;
}
