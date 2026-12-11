// Pure model for the persistent link status bar: Internet, Radio, Grid last
// contact, and queued count. No DOM/browser dependency so it is directly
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
//  - Grid: "last contact N min ago" is the newest recorded successful UUCP
//    exchange with any remote system (`last_process_success_at_unix` in
//    /api/v1/link `remote_systems`). It is never "Grid Connected": the Grid
//    is intermittent and process success is not delivery.
//  - Queued: entries in the Station's outbound queue
//    (/api/v1/queues/outbound). Unknown when that read fails.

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

function radioField(link, nowUnix) {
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

/** Newest recorded successful exchange with any remote system, or null. */
export function gridLastContactUnix(link) {
  if (!link || !link.transport_recorder_present) return null;
  let newest = null;
  for (const s of link.remote_systems) {
    const at = s.last_process_success_at_unix;
    if (at !== null && (newest === null || at > newest)) newest = at;
  }
  return newest;
}

function gridField(link, nowUnix) {
  if (!link) return field("grid", "Grid", "not reported", "none");
  const last = gridLastContactUnix(link);
  if (last === null) return field("grid", "Grid", "no contact recorded", "none");
  return field("grid", "Grid", `last contact ${formatMinutesAgo(nowUnix, last)}`, "neutral");
}

function queueField(outboundQueue) {
  if (!outboundQueue || !Array.isArray(outboundQueue.entries)) {
    return field("queue", "Queued", "not observed", "none");
  }
  const count = outboundQueue.entries.length;
  return field("queue", "Queued", String(count), "neutral", `↑ ${count} queued`);
}

/**
 * @param {object} input
 * @param {number} input.nowUnix
 * @param {boolean|undefined} input.online - navigator.onLine, if known
 * @param {object|null} input.link - parsed /api/v1/link summary
 *   (station/status-parse.js parseLinkSummary), or null if not read
 * @param {object|null} input.outboundQueue - /api/v1/queues/outbound, or null
 * @returns {{ fields: object[], summary: string }}
 */
export function buildLinkStatusBar({ nowUnix, online, link = null, outboundQueue = null }) {
  const fields = [
    internetField(online),
    radioField(link, nowUnix),
    gridField(link, nowUnix),
    queueField(outboundQueue)
  ];
  return Object.freeze({ fields: Object.freeze(fields), summary: fields.map((f) => f.text).join(", ") });
}
