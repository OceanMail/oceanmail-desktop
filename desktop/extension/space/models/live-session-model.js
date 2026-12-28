// The Active transfer card's view-model (#229): the OCP session that runs on
// the Station now, from `session` in /api/v1/link (station #810).
//
// Pure: it makes no reads. The rules it keeps:
//  - Bytes handed to the modem are not sent, and only what the other Station
//    reported counts as progress of outgoing items.
//  - A session is shown as running only from an answer of this read. A
//    recalled last-known answer (lib/last-known.js) never shows one.
//  - A rate and a time left are averages since the transfer began. They are
//    null ("not known") until enough time and bytes make them mean something.

/** Shorter transfers than this give no average rate yet. */
export const MIN_RATE_SECONDS = 20;

const PHASES = Object.freeze({
  hello: "Starting",
  offer: "Exchanging lists",
  want: "Exchanging lists",
  items: "Moving items",
  custody: "Waiting for confirmation",
  "return-items": "Moving items the other way",
  "return-custody": "Waiting for confirmation",
  bye: "Finishing"
});

function progress(doneBytes, side) {
  const rate = side.elapsed_s >= MIN_RATE_SECONDS && doneBytes > 0 ? doneBytes / side.elapsed_s : null;
  return {
    items: side.items,
    totalBytes: side.wanted_bytes,
    doneBytes,
    rateBytesPerSecond: rate,
    etaSeconds: rate === null || doneBytes >= side.wanted_bytes ? null : (side.wanted_bytes - doneBytes) / rate
  };
}

/**
 * @param {object} params
 * @param {string} params.stationState - "ok" only when this read was answered
 * @param {object|null} params.session - parseLinkSummary().session: null when
 *   the Station does not report sessions (an older Station)
 * @returns {{state: "not_read"|"not_reported"|"none"|"unknown"|"running"}}
 *   For "running" also: `placed`, `phaseText`, `updatedAtUnix`,
 *   `modemBacklogBytes`, and `receiving` and `sending`, each null or
 *   `{items, totalBytes, doneBytes, rateBytesPerSecond, etaSeconds}`, with
 *   `handedToModemBytes` on `sending`. `sending.doneBytes` is null until the
 *   other Station has reported.
 */
export function buildLiveSession({ stationState, session }) {
  if (stationState !== "ok") return { state: "not_read" };
  if (!session) return { state: "not_reported" };
  if (session.state === "none") return { state: "none" };
  if (session.state !== "running") return { state: "unknown" };
  const { receiving: r, sending: s } = session;
  return {
    state: "running",
    placed: session.side === "placed",
    phaseText: Object.hasOwn(PHASES, session.phase) ? PHASES[session.phase] : "In progress",
    updatedAtUnix: session.updated_at_unix,
    modemBacklogBytes: session.modem_backlog_bytes,
    receiving: r ? progress(r.received_bytes, r) : null,
    sending: s
      ? {
          ...(s.peer_reported_bytes === null
            ? { ...progress(0, s), doneBytes: null }
            : progress(s.peer_reported_bytes, s)),
          handedToModemBytes: s.handed_to_modem_bytes
        }
      : null
  };
}
