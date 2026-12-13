// DT-14 (UI-57; 0.1 USER-INTERFACE-DESIGN "Background communications UX"):
// only Emergency interrupts. Every other notice (an ordinary mail arrival,
// a Grid status change, anything unknown) is delivered quietly: it may be
// shown where the user looks, but it raises no system alert, plays no
// sound, and never moves focus or raises a window.
//
// Emergency here means a notice the Station reports as Emergency (Band 0,
// ADR-008). Nothing a user marks on ordinary mail makes it Emergency:
// Important is conventional metadata only and never changes how a notice
// is delivered (AGENTS.md, "Emergency, Ordinary, and Important").
//
// Emergency weather notices may also interrupt under UI-57, but how they
// reach the user is owner question Q21 (station-ui-traceability.md). Until
// Q21 is answered a weather notice is delivered quietly, like any other
// non-Emergency notice.
//
// A kind this module does not recognise is quiet. The policy can only
// fail towards not interrupting, never towards interrupting.

import { categoryAllows } from "./notification-categories.js";

export const NOTICE_KINDS = Object.freeze({
  EMERGENCY: "emergency",
  ARRIVAL: "arrival",
  GRID_STATUS: "grid-status",
  WEATHER: "weather"
});

export const DELIVERY = Object.freeze({
  INTERRUPT: "interrupt",
  QUIET: "quiet"
});

/**
 * @param {{kind?: string}} notice
 * @returns {"interrupt"|"quiet"}
 */
export function deliveryFor(notice) {
  if (notice && notice.kind === NOTICE_KINDS.EMERGENCY) {
    return DELIVERY.INTERRUPT;
  }
  return DELIVERY.QUIET;
}

// Quiet notices kept for a view to show; the oldest are dropped first.
export const QUIET_NOTICE_LIMIT = 50;

/**
 * Delivers notices by the policy above.
 *
 * @param {object} deps
 * @param {{create: (id: string, options: object) => Promise<string>}} [deps.notifications]
 *   browser.notifications, used only for an interrupting (Emergency) notice.
 * @param {(notice: object) => void} [deps.onQuiet]
 *   Called with each quiet notice, for a view that shows them in place.
 * @param {string} [deps.iconUrl]
 * @param {() => Promise<object>} [deps.loadPreferences]
 *   Loads the user's preferences (lib/preferences.js) for the notification
 *   categories of DT-15. Read for each non-Emergency notice, so a change
 *   made on the settings page applies to the next notice. A notice whose
 *   category is off is dropped: not kept, not shown. Never read for an
 *   Emergency, which cannot be turned off and must not wait on storage.
 *   If loading fails the notice is kept, as with every category on.
 *
 * Non-Emergency notices reach the quiet list (and onQuiet) in the order they
 * arrived, even when their settings reads finish out of order: each read
 * starts at once, and each notice is placed only after the one before it.
 * An Emergency kept here because it could not interrupt is placed at once,
 * ahead of any ordinary notice still waiting on its read.
 */
export function createNotifier({ notifications, onQuiet, iconUrl, loadPreferences } = {}) {
  const quiet = [];
  let sequence = 0;
  // Settles when the last non-Emergency notice has been placed or dropped.
  let quietTail = Promise.resolve();

  async function notify(notice) {
    const delivery = deliveryFor(notice);
    if (delivery === DELIVERY.INTERRUPT) {
      if (!notifications || typeof notifications.create !== "function") {
        // An Emergency that cannot raise a system alert must not vanish:
        // keep it with the quiet notices and say it did not interrupt.
        // The same holds when create() fails, below.
        keepQuiet(notice);
        return { delivery: DELIVERY.QUIET, interrupted: false, reason: "notifications_unavailable" };
      }
      sequence += 1;
      const id = `oceanmail-emergency-${sequence}`;
      const options = {
        type: "basic",
        title: notice.title || "Emergency",
        message: notice.message || ""
      };
      if (iconUrl) {
        options.iconUrl = iconUrl;
      }
      try {
        await notifications.create(id, options);
      } catch {
        // create() can reject (system notifications turned off for
        // Thunderbird, the OS refuses, the icon fails to load) or throw.
        // The Emergency must still not vanish: keep it as above.
        keepQuiet(notice);
        return { delivery: DELIVERY.QUIET, interrupted: false, reason: "notifications_failed" };
      }
      return { delivery, interrupted: true, id };
    }
    const allowedNow = allowed(notice);
    const placed = quietTail.then(async () => {
      if (!(await allowedNow)) {
        return { delivery, interrupted: false, kept: false, reason: "category_off" };
      }
      keepQuiet(notice);
      return { delivery, interrupted: false };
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
