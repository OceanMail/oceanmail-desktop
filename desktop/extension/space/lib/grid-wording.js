// Grid wording (Primary's Grid ruling, squad-ops; Starbuck #7 c179, DT-25).
//
// The Station serves no Grid freshness field: /api/v1/link `remote_systems`
// is always empty and `grid_peer_state` is listed in `not_available`. So a
// Grid line has exactly two forms:
//
//   Grid: not reported
//   Grid: last custody record HH:MMZ
//
// Never "connected", "reachable", "healthy", "last contact" or "no contact
// recorded": a custody record is not proof of contact, and the absence of
// one is not proof of no contact. The time is UTC ("Z"), the time on the
// record, not this computer's local clock.

export const GRID_NOT_REPORTED = "not reported";

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * "06:12Z" (UTC hours and minutes), or null for a value that is not a
 * whole number of seconds since the epoch.
 * @param {number} unix
 * @returns {string|null}
 */
export function formatZulu(unix) {
  if (!Number.isSafeInteger(unix) || unix < 0) return null;
  const d = new Date(unix * 1000);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}Z`;
}

/**
 * The value after "Grid: ".
 * @param {number|null|undefined} lastCustodyRecordUnix
 * @returns {string} "not reported" or "last custody record HH:MMZ"
 */
export function gridValue(lastCustodyRecordUnix) {
  const zulu = lastCustodyRecordUnix == null ? null : formatZulu(lastCustodyRecordUnix);
  return zulu ? `last custody record ${zulu}` : GRID_NOT_REPORTED;
}

/**
 * The whole line, e.g. "Grid: not reported".
 * @param {number|null|undefined} lastCustodyRecordUnix
 */
export function gridText(lastCustodyRecordUnix) {
  return `Grid: ${gridValue(lastCustodyRecordUnix)}`;
}
