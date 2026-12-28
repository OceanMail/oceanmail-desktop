// Pure model for the persistent link status bar: Station, Internet, Radio,
// Grid and queued count. No DOM/browser dependency so it is directly
// unit testable.
//
// Design source: the persistent network/status bar in the 0.1 prototype UI
// design (0.1-prototype@5761fdf, USER-INTERFACE-DESIGN.md:244):
//
//   ● INTERNET    ● RADIO    ◉ GRID • last contact 7m    ↑ 2 queued
//
// Truthfulness rules (AGENTS.md "Evidence and Station/API boundaries"):
//  - Every field carries its state in words; the dot colour only repeats it.
//  - Internet: Station's /api/v1/link does not report Internet reachability
//    and navigator.onLine is not proof of it, so the best this bar can say
//    is "unverified" (device reports a network) or "offline".
//  - Radio: from /api/v1/link `radio`, the read-only rig observer. A rig
//    reading is not message evidence and "not observed" is not "idle".
//  - Grid: "not reported". The Station serves no Grid freshness field:
//    /api/v1/link `remote_systems` is always empty and `grid_peer_state` is
//    listed in `not_available`. "No contact recorded" would be a negative
//    claim the Station cannot back, and OCP spool custody times are link
//    custody, not Grid contact. Never "Grid Connected".
//  - Queued: the item count from the paired device client's read of
//    /api/v1/link/outbound-queue/summary (station_status_read; Station
//    #133 AC 6). Evidence level "queued": waiting in the OCP outbound
//    spool, not sent, and a smaller count is not proof of delivery. When the
//    Station says it could not read its queue the field says so ("unknown"),
//    never 0. Any failed or refused read is "not reported", and a count is
//    never carried over from an earlier read (#69 AC 3).

// DT-17 (offline, last-known data): when the Station does not answer, the
// bar keeps the radio reading it last read, marked with that read's time
// ("as of 14:05", lib/last-known.js) and a "warn" tone. The time is when
// this computer read it, not a claim about the Station now.

import { formatAsOf } from "../lib/last-known.js";

// #69: the Station field says how this computer's read of the Station went,
// in the same words as the Dashboard and Watch Station tiles (DT-25): it
// answered, it did not answer, it answered with an error, it refused this
// computer, it does not offer the read (404), it is busy (429), or there is
// no pairing to read through. A Station that answered with an error is
// never called "not answering", and an authorization refusal is neither. Never "online", "connected", "contact" or
// "reachable": the field is about one read, not a live link.
// States are views/watch-view.js errorKind's, plus "ok" and "not_paired".
const STATION_FIELD = Object.freeze({
  ok: ["answering", "ok"],
  not_paired: ["not paired", "none"],
  unreachable: ["not answering", "down"],
  error: ["answered with an error", "down"],
  unauthorized: ["refused this computer (401)", "down"],
  waiting_for_approval: ["waiting for an admin's approval", "none"],
  forbidden: ["missing a permission (403)", "down"],
  not_found: ["does not offer this read (404)", "down"],
  rate_limited: ["busy, try again shortly (429)", "none"],
  local: ["not read (local error)", "none"],
  not_read: ["not read yet", "none"]
});

export const STATUS_FIELD_IDS = Object.freeze(["station", "internet", "radio", "grid", "queue"]);

function stationField(state) {
  const [value, tone] = STATION_FIELD[state] ?? STATION_FIELD.not_read;
  return field("station", "Station", value, tone);
}

/**
 * "just now", "1 min ago", "7 min ago", "3 h ago", "2 d ago".
 * @param {number} nowUnix
 * @param {number} thenUnix
 */
export function formatMinutesAgo(nowUnix, thenUnix) {
  const seconds = Math.max(0, Math.round(nowUnix - thenUnix));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function field(id, label, value, tone, text = `${label}: ${value}`) {
  return Object.freeze({ id, label, value, tone, text });
}

function internetField(online) {
  if (online === false) return field("internet", "Internet", "offline", "down");
  return field("internet", "Internet", "unverified", "neutral");
}

function lastKnown(f, readAtUnix, nowUnix) {
  const value = `${f.value}; Station not answering, ${formatAsOf(readAtUnix, nowUnix)}`;
  return field(f.id, f.label, value, f.tone === "none" ? "none" : "warn");
}

function radioField(link, nowUnix, linkReadAtUnix) {
  const f = liveRadioField(link, nowUnix);
  return link && linkReadAtUnix != null ? lastKnown(f, linkReadAtUnix, nowUnix) : f;
}

function liveRadioField(link, nowUnix) {
  if (!link) return field("radio", "Radio", "not reported", "none");
  const r = link.radio;
  if (r.observer === "not_configured") return field("radio", "Radio", "not observed", "none");
  if (r.last_snapshot === null) {
    return r.consecutive_failures > 0
      ? field("radio", "Radio", "no answer from rig", "down")
      : field("radio", "Radio", "no reading yet", "none");
  }
  const age = formatMinutesAgo(nowUnix, r.last_snapshot.observed_at_unix);
  if (r.consecutive_failures > 0) return field("radio", "Radio", `stale, last read ${age}`, "warn");
  if (r.last_snapshot.ptt_active === true) return field("radio", "Radio", `transmitting, read ${age}`, "ok");
  return field("radio", "Radio", `rig answering, read ${age}`, "ok");
}

function gridField() {
  return field("grid", "Grid", "not reported", "none");
}

function queueField(queue) {
  if (!queue) return field("queue", "Queued", "not reported", "none");
  if (queue.state !== "known" || !Number.isSafeInteger(queue.item_count)) {
    return field("queue", "Queued", "unknown (the Station could not read its queue)", "none");
  }
  return field("queue", "Queued", String(queue.item_count), "neutral");
}

/**
 * @param {object} input
 * @param {number} input.nowUnix
 * @param {boolean|undefined} input.online - navigator.onLine, if known
 * @param {object|null} input.link - parsed /api/v1/link summary
 *   (station/status-parse.js parseLinkSummary), or null if not read
 * @param {string} [input.stationState] - how the link read went: "ok",
 *   "not_paired", or an errorKind ("unreachable", "error", "unauthorized",
 *   "waiting_for_approval", "forbidden", "not_found", "rate_limited", "local"). Anything else reads "not read yet".
 * @param {number|null} [input.linkReadAtUnix] - set only when `link` is a
 *   last-known value recalled because the Station did not answer: when this
 *   computer read it (lib/last-known.js). Null for a value read just now.
 * @param {object|null} [input.queue] - parsed outbound queue summary
 *   (station/status-parse.js parseOutboundQueueSummary) from a read that
 *   succeeded just now, or null
 * @returns {{ fields: object[], summary: string }}
 */
export function buildLinkStatusBar({ nowUnix, online, link = null, linkReadAtUnix = null, stationState = "not_read",
  queue = null }) {
  const fields = [
    stationField(stationState),
    internetField(online),
    radioField(link, nowUnix, linkReadAtUnix),
    gridField(),
    queueField(queue)
  ];
  return Object.freeze({ fields: Object.freeze(fields), summary: fields.map((f) => f.text).join(", ") });
}
