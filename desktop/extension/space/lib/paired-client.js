// The paired device client a page reads the Station through, kept until the
// stored pairing changes (#328). Split out of space.js so it can be tested.
//
// Restoring a pairing takes a lock and several reads, so the result (a
// client, or null when there is none) is kept. A pairing stored, replaced or
// forgotten in any OceanMail tab changes PAIRING_KEY in browser.storage.local;
// the page then calls reset() and the next get() restores again.

import { PAIRING_KEY } from "../../station/device-store.js";

/** @param {() => Promise<{ client: object|null } | null>} restore */
export function createPairedClientCache(restore) {
  let restored = null;
  return Object.freeze({
    get() {
      restored ??= (async () => (await restore())?.client ?? null)().catch(() => null);
      return restored;
    },
    reset() {
      restored = null;
    }
  });
}

/**
 * Calls `onChange` whenever the stored pairing changes, in this tab or
 * another one.
 * @param {{ onChanged?: { addListener: Function } } | undefined} storage - browser.storage
 */
export function watchPairing(storage, onChange) {
  storage?.onChanged?.addListener?.((changes, areaName) => {
    if (areaName === "local" && changes && Object.hasOwn(changes, PAIRING_KEY)) onChange();
  });
}
