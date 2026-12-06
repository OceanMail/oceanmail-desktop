// Local persistence for this profile's Station pairing (project ADR-013).
//
// - The pairing record (Station address, ids, CA fingerprint, label) is
//   public material and lives in browser.storage.local.
// - The device key pair lives in the extension's IndexedDB as CryptoKey
//   objects. The private key was generated non-extractable, so it can sign
//   challenges but its bytes cannot be read back out of this profile.
// - Access tokens are never stored (device-pairing.js keeps them in memory).

import { parseStoredPairing } from "./device-pairing.js";

const PAIRING_KEY = "oceanmailStationPairing";
const CA_CLEANUP_KEY = "oceanmailStationCaCleanup";
const DB_NAME = "oceanmail-station-device";
const STORE = "keys";
const KEY_ID = "device";

export async function loadPairing(storage) {
  const stored = await storage.get(PAIRING_KEY);
  return parseStoredPairing(stored ? stored[PAIRING_KEY] : null);
}

export async function savePairing(storage, record) {
  if (!parseStoredPairing(record)) throw new Error("refusing to store an invalid pairing record");
  await storage.set({ [PAIRING_KEY]: record });
}

export async function clearPairing(storage) {
  await storage.remove(PAIRING_KEY);
}

// A CA trust change that a pairing attempt made and has not undone yet:
// the fingerprint plus the trust bits to restore (null means the attempt
// imported the CA and undoing it removes it). Kept until the undo succeeds,
// so a failed rollback can be retried instead of orphaning profile trust.
function parseCaCleanup(value) {
  if (!value || typeof value !== "object") return null;
  if (typeof value.caSha256 !== "string" || !/^[0-9a-f]{64}$/.test(value.caSha256)) return null;
  if (value.previousTrust !== null && !Number.isInteger(value.previousTrust)) return null;
  return { caSha256: value.caSha256, previousTrust: value.previousTrust };
}

export async function loadCaCleanup(storage) {
  const stored = await storage.get(CA_CLEANUP_KEY);
  return parseCaCleanup(stored ? stored[CA_CLEANUP_KEY] : null);
}

export async function saveCaCleanup(storage, caSha256, previousTrust) {
  const value = parseCaCleanup({ caSha256,
    previousTrust: Number.isInteger(previousTrust) ? previousTrust : null });
  if (!value) throw new Error("refusing to store an invalid CA cleanup record");
  await storage.set({ [CA_CLEANUP_KEY]: value });
}

export async function clearCaCleanup(storage) {
  await storage.remove(CA_CLEANUP_KEY);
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
