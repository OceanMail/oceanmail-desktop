// Orchestrates ADR-013 pairing for the Station page: trust the Station CA in
// this profile, create the device key, pair, persist, and build the
// authenticated client. Platform objects are injected so the sequence can
// be unit-tested without Thunderbird.

import {
  createDeviceClient, failure, generateDeviceKeyPair, keyFingerprint, normalizeCaFingerprint,
  normalizePairingCode, pairDevice, parseStationAddress, validDeviceLabel
} from "./device-pairing.js";
import {
  clearPairing, deleteKeyPair, loadKeyPair, loadPairing, saveKeyPair, savePairing
} from "./device-store.js";

const LOCK_NAME = "oceanmail-station-pairing";
// As long as a pairing code lives on the Station (Station
// docs/DEVICE_PAIRING.md): a key kept for a retry is not used after that.
const RESUME_SECONDS = 300;

export function createPairingService({ storage, idb, permissions, trust, fetchImpl, subtle,
  locks = globalThis.navigator && globalThis.navigator.locks,
  nowUnix = () => Math.floor(Date.now() / 1000) }) {
  // Pairing and forgetting change profile-wide state (one device key, one
  // record, CA trust), so they run one at a time across every page of this
  // extension. Without the Web Locks API they still run one at a time per
  // page.
  let localQueue = Promise.resolve();
  function exclusive(fn) {
    if (locks && typeof locks.request === "function") return locks.request(LOCK_NAME, fn);
    const run = localQueue.then(fn, fn);
    localQueue = run.catch(() => {});
    return run;
  }

  // Validates the form synchronously, so the caller can request the host
  // permission inside the click handler (WebExtension permission prompts
  // need the user's gesture) before anything asynchronous happens.
  function prepare({ address, code, fingerprint, label }) {
    const station = parseStationAddress(address);
    const normalizedCode = normalizePairingCode(code);
    const caSha256 = normalizeCaFingerprint(fingerprint);
    if (!validDeviceLabel(label)) throw failure("invalid_label");
    return Object.freeze({ station, code: normalizedCode, caSha256, label: label.trim() });
  }

  // Whether each prepared attempt's host permission was already granted
  // before this attempt asked, so a failed attempt removes only a grant it
  // obtained itself.
  const hadPermission = new WeakMap();

  function requestHostPermission(prepared) {
    const origins = { origins: [prepared.station.permissionPattern] };
    // contains() is started before request() so it sees the state before
    // the prompt; request() still runs synchronously in the user's gesture.
    const before = typeof permissions.contains === "function"
      ? Promise.resolve(permissions.contains(origins)).catch(() => true)
      : Promise.resolve(true);
    hadPermission.set(prepared, before);
    return permissions.request(origins);
  }

  async function dropNewPermission(prepared) {
    const before = hadPermission.get(prepared);
    if (!before || (await before)) return;
    await permissions.remove({ origins: [prepared.station.permissionPattern] }).catch(() => {});
  }

  // The key of an attempt whose answer was lost (#383). The Station may have
  // paired it: the same code with the same key, within the code's 5 minutes,
  // resumes that pairing (Station docs/DEVICE_PAIRING.md, "Resuming"), and
  // any other key is refused. Kept in memory only, never in the profile,
  // for one retry with the same address and code.
  let resumable = null;

  // The kept key for this address and code, if any, and until when it may be
  // used; a fresh key gets the code's whole 5 minutes. Takes it either way.
  function takeResumableKey({ station, code }) {
    const kept = resumable;
    resumable = null;
    if (kept && kept.origin === station.origin && kept.code === code && kept.untilUnix >= nowUnix()) return kept;
    return null;
  }

  function pair(prepared) {
    return exclusive(() => pairExclusive(prepared));
  }

  async function pairExclusive(prepared) {
    const { station, code, caSha256, label } = prepared;
    // Finish undoing an earlier attempt's CA trust first. Otherwise this
    // attempt would see that CA as already trusted and never clean it up.
    await retryCaCleanup();
    // One pairing per profile: a form left open in another page must not
    // overwrite a pairing made since. Forget that Station first.
    if (await loadPairing(storage)) throw failure("already_paired");
    // From here on, a failed attempt also gives back a host permission it
    // was granted (one that existed before is kept).
    let keyPair;
    let resumeUntilUnix;
    let trustResult;
    try {
      // Everything that can fail without touching the profile happens first.
      const kept = takeResumableKey(prepared);
      keyPair = kept ? kept.keyPair : await generateDeviceKeyPair(subtle);
      resumeUntilUnix = kept ? kept.untilUnix : nowUnix() + RESUME_SECONDS;
      trustResult = await trust.trustStationCa(station.host, station.port, caSha256);
    } catch (err) {
      await dropNewPermission(prepared);
      throw err;
    }
    if (!trustResult || !trustResult.ok) {
      await dropNewPermission(prepared);
      const error = failure(trustResult ? trustResult.code : "connection_failed");
      if (trustResult && trustResult.detail) error.detail = trustResult.detail;
      throw error;
    }
    // The Experiment journaled this trust change before making it, so if
    // this page goes away before the pairing record is saved, the next
    // pair, restore or forget undoes it.
    // From here on, any failure undoes this attempt completely: local state
    // is cleared and the CA goes back to how it was (removed if this attempt
    // imported it, prior trust restored if it was already in the profile),
    // so a retry starts clean and keeps cleanup ownership.
    let record;
    try {
      const paired = await pairDevice({ origin: station.origin, code, label, caSha256, keyPair, fetchImpl, subtle })
        .catch((err) => {
          // No answer (a dropped connection or a timeout): the Station may
          // have paired this key, so a retry with this code keeps it.
          if (err?.code === "connection_failed") {
            resumable = { origin: station.origin, code, keyPair, untilUnix: resumeUntilUnix };
          }
          throw err;
        });
      record = { origin: station.origin, stationId: paired.stationId, deviceId: paired.deviceId,
        caSha256, label: paired.label, pairedAtUnix: nowUnix() };
      // Remember a pre-existing CA's prior trust so forgetting the Station
      // restores it instead of deleting a certificate this app did not add.
      if (trustResult.code === "trusted" && Number.isInteger(trustResult.previousTrust)) {
        record.caPreviousTrust = trustResult.previousTrust;
      }
      // A CA that already verified before pairing was left untouched:
      // forgetting this Station must leave it untouched too.
      if (trustResult.code === "already_trusted") record.caPreexisting = true;
      await saveKeyPair(idb, keyPair);
      await savePairing(storage, record);
    } catch (err) {
      await deleteKeyPair(idb).catch(() => {});
      await clearPairing(storage).catch(() => {});
      if (trustResult.code === "trusted") {
        // If the undo fails the journal entry stays, and the next pair,
        // restore or forget retries it.
        await retryCaCleanup().catch(() => {});
      }
      await dropNewPermission(prepared);
      throw err;
    }
    // The pairing record now owns the CA cleanup. If releasing fails, the
    // next retryCaCleanup releases it, since the record owns it.
    if (trustResult.code === "trusted") await trust.releaseStationCaChange(caSha256).catch(() => {});
    return { record: await loadPairing(storage), client: clientFor(record, keyPair),
      keyFingerprint: await fingerprintOf(keyPair) };
  }

  // Undoes every journaled CA trust change that no saved pairing record
  // owns, and releases the one the record owns. Throws if an undo fails;
  // its journal entry then stays for the next try.
  async function retryCaCleanup() {
    const pending = await trust.pendingStationCaChanges();
    if (!pending || pending.length === 0) return;
    const record = await loadPairing(storage);
    for (const change of pending) {
      if (record && record.caSha256 === change.caSha256) {
        await trust.releaseStationCaChange(change.caSha256);
      } else {
        await undoTrust(change.caSha256, change.previousTrust);
      }
    }
  }

  async function undoTrust(caSha256, previousTrust) {
    if (Number.isInteger(previousTrust)) {
      await trust.restoreStationCaTrust(caSha256, previousTrust);
    } else {
      await trust.removeStationCa(caSha256);
    }
  }

  function clientFor(record, keyPair) {
    return createDeviceClient({ origin: record.origin, stationId: record.stationId,
      deviceId: record.deviceId, privateKey: keyPair.privateKey, fetchImpl, subtle, nowUnix });
  }

  // What a Station admin compares with the approval page. The pairing works
  // without it, so a failure only leaves it out (null).
  function fingerprintOf(keyPair) {
    return keyFingerprint(keyPair.publicKey, subtle).catch(() => null);
  }

  // Restores a saved pairing on page load. Returns null when there is none
  // or it is incomplete (for example the key store was cleared).
  // Runs under the same lock as pair(), so a page opened during another
  // page's pairing attempt never mistakes that attempt's cleanup record for
  // an abandoned one.
  function restore() {
    return exclusive(restoreExclusive);
  }

  async function restoreExclusive() {
    await retryCaCleanup().catch(() => {});
    const record = await loadPairing(storage);
    if (!record) return null;
    const keyPair = await loadKeyPair(idb);
    if (!keyPair) return { record, client: null, problem: "missing_device_key" };
    const fingerprint = await fingerprintOf(keyPair);
    const trusted = await trust.isStationCaTrusted(record.caSha256);
    if (!trusted) return { record, client: null, problem: "ca_not_trusted", keyFingerprint: fingerprint };
    return { record, client: clientFor(record, keyPair), problem: null, keyFingerprint: fingerprint };
  }

  // Remembers that this device waits for approval and until when, or (null)
  // that it no longer does. So a pairing that is gone at the next start can
  // be told from a wrong credential. Does nothing if another
  // page has replaced or forgotten the pairing.
  function noteWaiting(expected, waitingUntilUnix) {
    return exclusive(async () => {
      const { waitingUntilUnix: before, ...record } = await loadPairing(storage) ?? {};
      if (record.origin !== expected.origin || record.deviceId !== expected.deviceId ||
          (before ?? null) === waitingUntilUnix) return;
      await savePairing(storage, waitingUntilUnix === null ? record : { ...record, waitingUntilUnix });
    });
  }

  // Forgets the Station on this computer only. The Station keeps the device
  // record until an admin revokes it there.
  // `expected` is the pairing the caller shows ({ origin, deviceId }). If
  // another page has since replaced it, nothing is removed and the caller
  // gets pairing_changed, so a stale page never forgets a newer pairing.
  function forget(expected) {
    return exclusive(() => forgetExclusive(expected));
  }

  async function forgetExclusive(expected) {
    const current = await loadPairing(storage);
    if (expected && current &&
        (current.origin !== expected.origin || current.deviceId !== expected.deviceId)) {
      throw failure("pairing_changed");
    }
    await retryCaCleanup();
    const record = await loadPairing(storage);
    // Undo CA trust and the host permission first: if either fails the
    // record stays, so a later forget() can retry with the fingerprint and
    // ownership it needs.
    if (record) {
      if (!record.caPreexisting) await undoTrust(record.caSha256, record.caPreviousTrust);
      await permissions.remove({ origins: [record.permissionPattern] });
    }
    await deleteKeyPair(idb);
    await clearPairing(storage);
  }

  return Object.freeze({ prepare, requestHostPermission, pair, restore, noteWaiting, forget });
}
