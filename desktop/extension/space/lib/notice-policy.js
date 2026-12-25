// DT-14 (UI-57; 0.1 USER-INTERFACE-DESIGN "Background communications UX"):
// OceanMail Desktop delivers every notice quietly. A notice (an ordinary
// mail arrival, a Grid status change, anything unknown) may be shown where
// the user looks, but it raises no system alert, plays no sound, and never
// moves focus or raises a window.
//
// Desktop shows no Emergency notice and has no interrupting path (#340,
// ADR-030; owner 2026-12-24: the alarm appears on the Station, a helm
// tablet or a connected NMEA device only). Nothing a user marks on ordinary
// mail changes how a notice is delivered: Important is conventional
// metadata only (AGENTS.md, "Emergency, Ordinary, and Important").
//
// How emergency weather notices reach the user is owner question Q21
// (station-ui-traceability.md). Until Q21 is answered a weather notice is
// delivered quietly, like any other notice.
//
// A notice whose kind this module does not know, "emergency" included, is
// kept quietly like any other. Nothing calls the notifier yet (the Station
// has no notice feed). When Q21 is answered, the first caller that can
// receive emergency weather must decide its path there, not let it fall
// through to this quiet default (#340 review).

import { categoryAllows } from "./notification-categories.js";

export const NOTICE_KINDS = Object.freeze({
  ARRIVAL: "arrival",
  GRID_STATUS: "grid-status",
  WEATHER: "weather"
});

// Quiet notices kept for a view to show; the oldest are dropped first.
export const QUIET_NOTICE_LIMIT = 50;

/**
 * Keeps notices quietly for a view to show.
 *
 * @param {object} deps
 * @param {(notice: object) => void} [deps.onQuiet]
 *   Called with each kept notice, for a view that shows them in place.
 * @param {() => Promise<object>} [deps.loadPreferences]
 *   Loads the user's preferences (lib/preferences.js) for the notification
 *   categories of DT-15. Read for each notice, so a change made on the
 *   settings page applies to the next notice. A notice whose category is
 *   off is dropped: not kept, not shown. If loading fails the notice is
 *   kept, as with every category on.
 *
 * Notices are kept (and reach onQuiet) in the order they arrived, even when
 * their settings reads finish out of order: each read starts at once, and
 * each notice is placed only after the one before it.
 *
 * notify() resolves to { kept: true }, or { kept: false, reason:
 * "category_off" } for a notice the user's settings drop.
 */
export function createNotifier({ onQuiet, loadPreferences } = {}) {
  const quiet = [];
  // Settles when the last notice has been placed or dropped.
  let quietTail = Promise.resolve();

  function notify(notice) {
    const allowedNow = allowed(notice);
    const placed = quietTail.then(async () => {
      if (!(await allowedNow)) {
        return { kept: false, reason: "category_off" };
      }
      keepQuiet(notice);
      return { kept: true };
    });
    // A notice whose onQuiet throws still rejects for its caller, but does
    // not hold up the notices after it.
    quietTail = placed.then(() => undefined, () => undefined);
    return placed;
  }

  // DT-15: whether the user's notification categories let this notice
  // through. Fails open: an error reading preferences keeps the notice,
  // because a setting that cannot be read was never a choice to hide it.
  async function allowed(notice) {
    if (typeof loadPreferences !== "function") {
      return true;
    }
    let prefs;
    try {
      prefs = await loadPreferences();
    } catch (err) {
      console.error("[OceanMail] could not read notification settings; keeping the notice:", err);
      return true;
    }
    return categoryAllows(prefs, notice && notice.kind);
  }

  function keepQuiet(notice) {
    quiet.push(notice);
    if (quiet.length > QUIET_NOTICE_LIMIT) {
      quiet.splice(0, quiet.length - QUIET_NOTICE_LIMIT);
    }
    if (typeof onQuiet === "function") {
      onQuiet(notice);
    }
  }

  return {
    notify,
    quietNotices: () => quiet.slice()
  };
}
