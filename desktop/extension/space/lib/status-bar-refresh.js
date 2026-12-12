// Periodic refresh of the persistent link status bar (DT-01), split out of
// space.js so the refresh itself can be tested.
//
// DT-13 (UI-55, UI-58; 0.1 USER-INTERFACE-DESIGN "Background communications
// UX"): background work never steals focus. A refresh only reads (the paired
// client's /api/v1/link) and rewrites the bar's text, dot classes and
// accessible name in place. It never calls focus(), never replaces the bar
// button (so a keyboard user's focus on it survives the refresh), never
// opens or switches a tab or Space, and never raises or focuses a window
// (no windows.update({ focused: true }), no drawAttention). Moving focus is
// for the user's own actions only, such as activating the bar (DT-02,
// lib/status-bar-nav.js).

import { buildLinkStatusBar } from "../models/link-status-bar-model.js";
import { applyLinkStatusBar } from "../views/link-status-bar-view.js";

async function readOrNull(read) {
  try {
    return await read();
  } catch {
    return null;
  }
}

/**
 * @param {object} opts
 * @param {Document|{getElementById: Function}} opts.doc
 * @param {() => Promise<{ link: Function } | null>} opts.getClient - the paired device client, or null
 * @param {() => boolean | undefined} [opts.online] - navigator.onLine, when there is one
 * @param {() => number} [opts.now] - milliseconds since the epoch
 * @returns {() => Promise<void>} refresh; a call overtaken by a newer one renders nothing
 */
export function createStatusBarRefresher({ doc, getClient, online = () => undefined, now = () => Date.now() }) {
  let generation = 0;
  return async function refresh() {
    const mine = ++generation;
    const client = await readOrNull(getClient);
    const link = client ? await readOrNull(() => client.link()) : null;
    if (mine !== generation) return;
    const bar = buildLinkStatusBar({
      nowUnix: Math.floor(now() / 1000),
      online: online(),
      link
    });
    applyLinkStatusBar(doc, bar);
  };
}
