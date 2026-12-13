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

/**
 * Station states, from a read through the paired client. "not_paired"
 * means no read was made. The others match the Watch view's states
 * (views/watch-view.js errorKind): unreachable is "did not answer".
 */
export const STATION_STATES = Object.freeze([
  "not_paired",
  "ok",
  "unauthorized",
  "forbidden",
  "unreachable",
  "error",
  "not_found",
  "rate_limited",
  "local"
]);

/**
 * @param {object} params
 * @param {{state: string, link?: object|null, linkReadAtUnix?: number|null}} params.station
 *   - the paired-client read (views/dashboard-view.js readDashboardStation).
 *   `link` is the parsed /api/v1/link summary, or null; `linkReadAtUnix` is
 *   set only when `link` is a last-known value recalled because the Station
 *   did not answer (lib/last-known.js, DT-17).
 * @param {boolean} params.internetOnline - navigator.onLine (this device's own signal, not Station-reported)
 * @returns {object} dashboard view-model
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
 * @param {{stationConnectivity: {state: string}}} params
 * @returns {{severity: "warning"|"info", message: string}[]}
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
