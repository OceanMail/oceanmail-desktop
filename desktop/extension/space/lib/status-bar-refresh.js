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
//
// DT-17: when the Station does not answer, the bar keeps the radio reading
// last read through this pairing, marked with that read's time
// (lib/last-known.js, models/link-status-bar-model.js).
//
// #69: the Station field tells the outcomes of the read apart: answering,
// not answering (no answer or a timeout), answered with an error, refused
// this computer (401/403), not paired (no read at all), or a local error.
//
// Queued: a second read through the same client, of the outbound queue
// summary. It runs alongside the link read. Only a read that succeeded in this
// refresh gives a count; any failure or refusal shows "not reported", and no
// count is kept from an earlier read (#69 AC 3).

import { buildLinkStatusBar } from "../models/link-status-bar-model.js";
import { applyLinkStatusBar } from "../views/link-status-bar-view.js";
import { readWithLastKnown } from "./last-known.js";
import { errorKind } from "../views/watch-view.js";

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
 * @param {() => Promise<{ link: Function, outboundQueueSummary?: Function } | null>} opts.getClient - the paired device client, or null
 * @param {() => boolean | undefined} [opts.online] - navigator.onLine, when there is one
 * @param {() => number} [opts.now] - milliseconds since the epoch
 * @returns {() => Promise<void>} refresh; a call overtaken by a newer one renders nothing
 */
export function createStatusBarRefresher({ doc, getClient, online = () => undefined, now = () => Date.now() }) {
  let generation = 0;
  let shownClient = null;
  return async function refresh() {
    const mine = ++generation;
    const client = await readOrNull(getClient);
    const nowUnix = () => Math.floor(now() / 1000);
    if (mine !== generation) return;
    // #328: a different pairing. What the bar shows came from the old one, so
    // it goes now, not when the new Station answers.
    if (client && shownClient && client !== shownClient) {
      applyLinkStatusBar(doc, buildLinkStatusBar({ nowUnix: nowUnix(), online: online(), stationState: "not_read" }));
    }
    shownClient = client;
    const queueRead = client && typeof client.outboundQueueSummary === "function"
      ? readOrNull(() => client.outboundQueueSummary())
      : null;
    const read = client ? await readWithLastKnown(client, "link", () => client.link(), { nowUnix }) : null;
    const queue = queueRead ? await queueRead : null;
    if (mine !== generation) return;
    const stationState = !read ? "not_paired" : read.error ? errorKind(read.error) : "ok";
    const bar = buildLinkStatusBar({
      nowUnix: nowUnix(),
      online: online(),
      stationState,
      link: read ? read.value : null,
      linkReadAtUnix: read && read.value != null && !read.live ? read.readAtUnix : null,
      queue
    });
    applyLinkStatusBar(doc, bar);
  };
}
