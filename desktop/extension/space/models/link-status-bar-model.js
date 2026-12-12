// Pure model for the persistent link status bar: Internet, Radio, Grid and
// queued count. No DOM/browser dependency so it is directly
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
//  - Queued: "not reported". /api/v1/queues/outbound needs a
//    StationStatusRead credential and Desktop makes no unauthenticated
//    loopback reads (#81), so there is no count to show yet. A count needs
//    an authenticated outbound-queue read on the device client.

// DT-17 (offline, last-known data): when the Station does not answer, the
// bar keeps the radio reading it last read, marked with that read's time
// ("as of 14:05", lib/last-known.js) and a "warn" tone. The time is when
// this computer read it, not a claim about the Station now.

import { formatAsOf } from "../lib/last-known.js";

export const STATUS_FIELD_IDS = Object.freeze(["internet", "radio", "grid", "queue"]);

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

function queueField() {
  return field("queue", "Queued", "not reported", "none");
}

/**
 * @param {object} input
 * @param {number} input.nowUnix
 * @param {boolean|undefined} input.online - navigator.onLine, if known
 * @param {object|null} input.link - parsed /api/v1/link summary
 *   (station/status-parse.js parseLinkSummary), or null if not read
 * @param {number|null} [input.linkReadAtUnix] - set only when `link` is a
 *   last-known value recalled because the Station did not answer: when this
 *   computer read it (lib/last-known.js). Null for a value read just now.
 * @returns {{ fields: object[], summary: string }}
 */
export function buildLinkStatusBar({ nowUnix, online, link = null, linkReadAtUnix = null }) {
  const fields = [
    internetField(online),
    radioField(link, nowUnix, linkReadAtUnix),
    gridField(),
    queueField()
  ];
  return Object.freeze({ fields: Object.freeze(fields), summary: fields.map((f) => f.text).join(", ") });
}
