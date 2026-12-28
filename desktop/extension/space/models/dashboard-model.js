// Dashboard view-model: what the paired Station answered (if anything) plus
// one real local browser signal, navigator.onLine, shaped for the summary
// described in docs/design/client-user-experience.md ("Dashboard") and
// docs/design/desktop-interface-inheritance.md ("Dashboard").
//
// Hard rule carried from both documents: "Do not fabricate observations...
// Seeded/demo data must remain visibly fixture/demo data." Every section
// here is either derived from a real answer passed in, or returned as
// `null` and drawn as "not reported" rather than invented. Fixture content,
// where used at all, is applied by the view on the user's request, never by
// this module.
//
// DT-25: Station data comes only from the paired ADR-013 device client
// (station/pairing-service.js), never from unauthenticated loopback reads.
// Loopback is not authorization (AGENTS.md), the Station refuses every
// loopback route but /api/v1/health (Station #116), and its LAN listener
// serves no queue, queue-observer or storage-security routes. So:
//  - not paired: the Dashboard says so and makes no Station reads at all;
//  - paired: the /api/v1/link read through the device client says whether
//    the Station answered, refused this computer, or did not answer;
//  - outgoing queue, queue observer and storage security: not reported
//    until the Station serves them to a paired computer.
// Wording follows the Grid ruling: no "reachable", "connected" or "last
// contact". The Station either answered this read or it did not.
//
// Conventions for the inputs and the returned view-model:
//  - `null` means "not reported": nobody read this value, or the Station
//    does not serve it to a paired computer yet. It is never zero, empty or
//    "nothing wrong", and the view draws it as "not reported".
//  - A read problem is not an error object. It is the station `state`: any
//    STATION_STATES value except "ok" and "not_paired" (where no read was
//    made, which is not a problem). The model passes it through as
//    `stationConnectivity.state`, sets `answered` to false, and adds one
//    warning from computeWarnings.
//    Error details (codes, messages) stay in the caller; none reach the
//    model.
//  - A value recalled after a failed read (lib/last-known.js, DT-17) is
//    marked by its read time, `lastKnownReadAtUnix`, so it is never shown
//    as a live answer.

import { buildLiveSession } from "./live-session-model.js";

/**
 * Station states, from a read through the paired client. "not_paired"
 * means no read was made. "ok" means the Station answered this read. The
 * others are read problems and match the Watch view's states
 * (views/watch-view.js errorKind, from the device-client error code):
 *  - "unauthorized" (401): the Station refused this computer's credential;
 *  - "waiting_for_approval" (401 right after a good login): this computer is
 *    paired, and a Station admin has not approved it yet;
 *  - "forbidden" (403): the credential lacks the Station permission this
 *    read needs;
 *  - "unreachable" (connection_failed): the Station did not answer;
 *  - "not_found": the Station does not offer this read;
 *  - "rate_limited": the Station asked this computer to try again later;
 *  - "local": the error had no code, so this computer could not make the
 *    request and the Station was not read;
 *  - "error": any other code, or an answer that could not be read.
 * @type {ReadonlyArray<string>}
 */
export const STATION_STATES = Object.freeze([
  "not_paired",
  "ok",
  "unauthorized",
  "waiting_for_approval",
  "forbidden",
  "unreachable",
  "error",
  "not_found",
  "rate_limited",
  "local"
]);

/**
 * Builds the Dashboard view-model from the paired-client read and this
 * device's own online signal. Pure: it makes no reads and invents no
 * values.
 *
 * @param {object} params
 * @param {{state: string, link?: object|null, linkReadAtUnix?: number|null}} params.station
 *   - the paired-client read (views/dashboard-view.js readDashboardStation).
 *   When this computer is not paired, the view passes
 *   `{state: "not_paired", link: null, linkReadAtUnix: null}`.
 *   - `state`: one of STATION_STATES. "ok" is the only answered state; any
 *     other is a read problem (see STATION_STATES). A missing `station`, or
 *     a `state` not in STATION_STATES, is treated as "error", never as "ok".
 *   - `link`: the parsed /api/v1/link summary, or null when nothing was
 *     read. The model reads it to decide `lastKnownReadAtUnix` and, from its
 *     `session`, `liveSession`; no other field is copied into the view-model.
 *   - `linkReadAtUnix`: set only when `link` is a last-known value recalled
 *     because the Station did not answer (lib/last-known.js, DT-17); null
 *     for a live answer and for any other read problem. Kept only when
 *     `link` is not null and it is a safe integer (seconds since the epoch).
 * @param {boolean} params.internetOnline - navigator.onLine (this device's
 *   own signal, not Station-reported). Coerced with Boolean().
 * @returns {{
 *   stationConnectivity: Readonly<{state: string, answered: boolean, lastKnownReadAtUnix: number|null}>,
 *   internet: {online: boolean},
 *   queue: null,
 *   observer: null,
 *   security: null,
 *   liveSession: object,
 *   gridLastCustodyRecordUnix: null,
 *   budgets: null,
 *   regionalDataVersion: null,
 *   warnings: {severity: "warning"|"info", message: string}[]
 * }} dashboard view-model.
 *   - `stationConnectivity.state`: the normalized station state;
 *     `answered` is true only for "ok"; `lastKnownReadAtUnix` is the read
 *     time of a recalled last-known link summary, or null.
 *   - `liveSession`: models/live-session-model.js buildLiveSession().
 *   - `queue`, `observer`, `security`, `gridLastCustodyRecordUnix`,
 *     `budgets`, `regionalDataVersion`: always null ("not reported") for
 *     now, because the Station serves none of them to a paired computer
 *     (docs/STATION_API_CONTRACT_GAPS.md). Never 0 or empty.
 *   - `warnings`: computeWarnings() for this station state; empty only for
 *     "ok".
 */
export function buildDashboardModel({ station, internetOnline }) {
  const state = STATION_STATES.includes(station?.state) ? station.state : "error";
  const stationConnectivity = Object.freeze({
    state,
    answered: state === "ok",
    lastKnownReadAtUnix: station?.link != null && Number.isSafeInteger(station.linkReadAtUnix) ? station.linkReadAtUnix : null
  });

  return {
    stationConnectivity,
    internet: { online: Boolean(internetOnline) },
    // The device client has no outgoing-queue, queue-observer or
    // storage-security read yet, and the Dashboard makes no loopback
    // reads, so these stay null ("not reported"), never zero.
    queue: null,
    observer: null,
    security: null,
    // #229: only a session this read answered; never a recalled one.
    liveSession: buildLiveSession({ stationState: state, session: station?.link?.session ?? null }),
    // Station does not expose Grid freshness, send/receive budgets, or
    // regional/operational data versions either (see
    // docs/STATION_API_CONTRACT_GAPS.md). Grid reads "Grid: not reported"
    // (lib/grid-wording.js).
    gridLastCustodyRecordUnix: null,
    budgets: null,
    regionalDataVersion: null,
    warnings: computeWarnings({ stationConnectivity })
  };
}

/**
 * The Dashboard's warnings for one station state: the read problem as the
 * user sees it.
 *
 * @param {object} params
 * @param {{state: string}} params.stationConnectivity - the view-model's
 *   stationConnectivity (only `state` is read). Any state not named below,
 *   "error" included, gets the generic "could not be read" warning.
 * @returns {{severity: "warning"|"info", message: string}[]} a new array:
 *   empty for "ok"; one "info" entry for "not_paired" (no read was made,
 *   which is not a fault); otherwise one "warning" entry that says the
 *   communications state below is unavailable, not zero.
 */
export function computeWarnings({ stationConnectivity }) {
  switch (stationConnectivity.state) {
    case "ok":
      return [];
    case "not_paired":
      return [
        {
          severity: "info",
          message: "This computer is not paired with the Station, so the Dashboard reads nothing from it. Pair it on this page."
        }
      ];
    case "waiting_for_approval":
      return [
        {
          severity: "info",
          message: "This computer waits for a Station admin's approval. Until then the Dashboard reads nothing from the Station."
        }
      ];
    case "unauthorized":
    case "forbidden":
      return [
        {
          severity: "warning",
          message: "The Station refused this computer's credential. Communications state below is unavailable, not zero."
        }
      ];
    case "unreachable":
      return [
        {
          severity: "warning",
          message: "The Station did not answer. Communications state below is unavailable, not zero."
        }
      ];
    case "not_found":
      return [
        {
          severity: "warning",
          message: "The Station does not offer this read. Communications state below is unavailable, not zero."
        }
      ];
    case "rate_limited":
      return [
        {
          severity: "warning",
          message: "The Station is busy and asked this computer to try again shortly. Communications state below is unavailable, not zero."
        }
      ];
    case "local":
      return [
        {
          severity: "warning",
          message: "This computer could not make the request, so the Station was not read. Communications state below is unavailable, not zero."
        }
      ];
    default:
      return [
        {
          severity: "warning",
          message: "The Station's answer could not be read. Communications state below is unavailable, not zero."
        }
      ];
  }
}
