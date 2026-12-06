// Orchestrates ADR-013 pairing for the Station page: trust the Station CA in
// this profile, create the device key, pair, persist, and build the
// authenticated client. Platform objects are injected so the sequence can
// be unit-tested without Thunderbird.

import {
  createDeviceClient, failure, generateDeviceKeyPair, normalizeCaFingerprint,
  normalizePairingCode, pairDevice, parseStationAddress, validDeviceLabel
} from "./device-pairing.js";
import {
  clearPairing, deleteKeyPair, loadKeyPair, loadPairing, saveKeyPair, savePairing
} from "./device-store.js";

export function createPairingService({ storage, idb, permissions, trust, fetchImpl, subtle,
  nowUnix = () => Math.floor(Date.now() / 1000) }) {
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

  function requestHostPermission(prepared) {
    return permissions.request({ origins: [prepared.station.permissionPattern] });
  }

  async function pair(prepared) {
    const { station, code, caSha256, label } = prepared;
    // Everything that can fail without touching the profile happens first.
    const keyPair = await generateDeviceKeyPair(subtle);
    const trustResult = await trust.trustStationCa(station.host, station.port, caSha256);
    if (!trustResult || !trustResult.ok) {
      const error = failure(trustResult ? trustResult.code : "connection_failed");
      if (trustResult && trustResult.detail) error.detail = trustResult.detail;
      throw error;
    }
    // From here on, any failure undoes this attempt completely: local state
    // is cleared and the CA goes back to how it was (removed if this attempt
    // imported it, prior trust restored if it was already in the profile),
    // so a retry starts clean and keeps cleanup ownership.
    try {
      const paired = await pairDevice({ origin: station.origin, code, label, keyPair, fetchImpl, subtle });
      const record = { origin: station.origin, stationId: paired.stationId, deviceId: paired.deviceId,
        caSha256, label, pairedAtUnix: nowUnix() };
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
      return { record: await loadPairing(storage), client: clientFor(record, keyPair) };
    } catch (err) {
      await deleteKeyPair(idb).catch(() => {});
      await clearPairing(storage).catch(() => {});
      if (trustResult.code === "trusted") await undoTrust(caSha256, trustResult.previousTrust);
      throw err;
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

  // Restores a saved pairing on page load. Returns null when there is none
  // or it is incomplete (for example the key store was cleared).
  async function restore() {
    const record = await loadPairing(storage);
    if (!record) return null;
    const keyPair = await loadKeyPair(idb);
    if (!keyPair) return { record, client: null, problem: "missing_device_key" };
    const trusted = await trust.isStationCaTrusted(record.caSha256);
    if (!trusted) return { record, client: null, problem: "ca_not_trusted" };
    return { record, client: clientFor(record, keyPair), problem: null };
  }

  // Forgets the Station on this computer only. The Station keeps the device
  // record until an admin revokes it there.
  async function forget() {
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

  return Object.freeze({ prepare, requestHostPermission, pair, restore, forget });
}
