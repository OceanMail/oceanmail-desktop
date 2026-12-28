// Offline: last-known Station data with its read time (DT-17; UI-53, UI-54;
// 0.1 USER-INTERFACE-DESIGN "Offline operation": normal work stays usable
// without the network).
//
// When the Station does not answer, a Space view keeps the values it last
// read and labels them "as of HH:MM", the time this computer finished that
// read. That time is a read time on this computer's clock, never a claim
// about the Station's state then or now: the values were true of the Station
// when read, and nothing here says what the Station is doing now.
//
// Only an unreachable Station falls back (device-client code
// "connection_failed", which covers timeouts). A Station that answers with a
// refusal (401, 403) or an error, or a response that fails validation, is a
// new answer, not silence, so the view shows that answer and no older values.
// A refusal also forgets every value read through that client, so a later
// outage cannot bring back values the Station has since refused (desktop
// #266).
//
// The values live in memory for the life of the page, keyed by the paired
// device client. A new pairing is a new client, so values read from another
// Station (or another pairing) never show. Nothing is written to storage.

const caches = new WeakMap();

function cacheFor(client) {
  let cache = caches.get(client);
  if (!cache) {
    cache = new Map();
    caches.set(client, cache);
  }
  return cache;
}

export function isUnreachable(error) {
  return Boolean(error) && error.code === "connection_failed";
}

export function isRefusal(error) {
  return Boolean(error) && ["unauthorized", "waiting_for_approval", "forbidden"].includes(error.code);
}

/**
 * Reads through the paired client. On success, remembers the value and its
 * read time. When the Station is unreachable, returns the last value read
 * through this client, if any, with its read time.
 *
 * @param {object} client - the paired device client (any object; used as the key)
 * @param {string} name - which read, e.g. "link"
 * @param {() => Promise<any>} read
 * @param {{ nowUnix?: () => number }} [opts]
 * @returns {Promise<{ value: any, readAtUnix: number|null, live: boolean, error: any }>}
 *   live is true only for a value read just now. A recalled value has
 *   live false, its readAtUnix and the error that made this read fail.
 */
export async function readWithLastKnown(client, name, read, { nowUnix = () => Math.floor(Date.now() / 1000) } = {}) {
  const cache = cacheFor(client);
  try {
    const value = await read();
    const readAtUnix = nowUnix();
    cache.set(name, { value, readAtUnix });
    return { value, readAtUnix, live: true, error: null };
  } catch (error) {
    if (isRefusal(error)) {
      cache.clear();
      return { value: null, readAtUnix: null, live: false, error };
    }
    const last = isUnreachable(error) ? cache.get(name) : undefined;
    if (last) return { value: last.value, readAtUnix: last.readAtUnix, live: false, error };
    return { value: null, readAtUnix: null, live: false, error };
  }
}

/**
 * Forgets every value read through this client (for example when results
 * shown so far belong to a pairing that has just changed).
 * @param {object} client
 */
export function forgetLastKnown(client) {
  if (client) caches.delete(client);
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

const MONTHS = Object.freeze(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);

/**
 * "as of 14:05" in this computer's local time; "as of 11 Dec 14:05" when the
 * read was on another local day than now.
 * @param {number} readAtUnix
 * @param {number} [nowUnix]
 */
export function formatAsOf(readAtUnix, nowUnix = Math.floor(Date.now() / 1000)) {
  const read = new Date(readAtUnix * 1000);
  const now = new Date(nowUnix * 1000);
  const time = `${pad2(read.getHours())}:${pad2(read.getMinutes())}`;
  const sameDay =
    read.getFullYear() === now.getFullYear() && read.getMonth() === now.getMonth() && read.getDate() === now.getDate();
  return sameDay ? `as of ${time}` : `as of ${read.getDate()} ${MONTHS[read.getMonth()]} ${time}`;
}

/**
 * The sentence that goes with recalled values.
 * @param {number} readAtUnix
 * @param {number} [nowUnix]
 */
export function lastKnownNote(readAtUnix, nowUnix) {
  return `The Station did not answer. Showing the last values read, ${formatAsOf(readAtUnix, nowUnix)}; they are not current.`;
}
