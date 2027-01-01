// Local persistence for this profile's Station pairing (project ADR-013).
//
// - The pairing record (Station address, ids, CA fingerprint, label) is
//   public material and lives in browser.storage.local.
// - The device key pair lives in the extension's IndexedDB as CryptoKey
//   objects. The private key was generated non-extractable, so it can sign
//   challenges but its bytes cannot be read back out of this profile.
// - Access tokens are never stored (device-pairing.js keeps them in memory).

import { parseStoredPairing } from "./device-pairing.js";

export const PAIRING_KEY = "oceanmailStationPairing";
// Written after a mail account is signed in to or out of the Station, so the
// background page reads the Sent column again at once. The value is a time and
// names no account.
export const ACCOUNTS_CHANGED_KEY = "oceanmailStationAccountsChanged";
const DB_NAME = "oceanmail-station-device";
const STORE = "keys";
const KEY_ID = "device";

export async function loadPairing(storage) {
  const stored = await storage.get(PAIRING_KEY);
  return parseStoredPairing(stored ? stored[PAIRING_KEY] : null);
}

// Only the fields parseStoredPairing() reads back are stored. Any other
// field on `record` (for example one a caller added by mistake) is dropped,
// and so are the address parts parseStoredPairing() derives from `origin`.
const STORED_FIELDS = ["origin", "stationId", "deviceId", "caSha256", "label", "pairedAtUnix",
  "caPreviousTrust", "caPreexisting", "waitingUntilUnix"];

export async function savePairing(storage, record) {
  const parsed = parseStoredPairing(record);
  if (!parsed) throw new Error("refusing to store an invalid pairing record");
  const stored = {};
  for (const key of STORED_FIELDS) if (parsed[key] !== undefined) stored[key] = parsed[key];
  await storage.set({ [PAIRING_KEY]: stored });
}

export async function clearPairing(storage) {
  await storage.remove(PAIRING_KEY);
}

function openDb(idb) {
  return new Promise((resolve, reject) => {
    const request = idb.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(idb, mode, fn) {
  const db = await openDb(idb);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const result = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function saveKeyPair(idb, keyPair) {
  return withStore(idb, "readwrite", (store) => store.put(keyPair, KEY_ID));
}

export async function loadKeyPair(idb) {
  const value = await withStore(idb, "readonly", (store) => store.get(KEY_ID));
  return value && value.privateKey && value.publicKey ? value : null;
}

export function deleteKeyPair(idb) {
  return withStore(idb, "readwrite", (store) => store.delete(KEY_ID));
}
