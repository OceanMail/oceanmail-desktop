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
    const trustResult = await trust.trustStationCa(station.host, station.port, caSha256);
    if (!trustResult || !trustResult.ok) {
      const error = failure(trustResult ? trustResult.code : "connection_failed");
      if (trustResult && trustResult.detail) error.detail = trustResult.detail;
      throw error;
    }
    const keyPair = await generateDeviceKeyPair(subtle);
    let paired;
    try {
      paired = await pairDevice({ origin: station.origin, code, label, keyPair, fetchImpl, subtle });
    } catch (err) {
      // Undo what this attempt did to the CA: remove one it imported, or
      // put back the prior trust of one that was already in the profile.
      if (trustResult.code === "trusted") await undoTrust(caSha256, trustResult.previousTrust);
      throw err;
    }
    const record = { origin: station.origin, stationId: paired.stationId, deviceId: paired.deviceId,
      caSha256, label, pairedAtUnix: nowUnix() };
    // Remember a pre-existing CA's prior trust so forgetting the Station
    // restores it instead of deleting a certificate this app did not add.
    if (trustResult.code === "trusted" && Number.isInteger(trustResult.previousTrust)) {
      record.caPreviousTrust = trustResult.previousTrust;
    }
    // A CA that already verified before pairing was left untouched: forgetting
    // this Station must leave it untouched too.
    if (trustResult.code === "already_trusted") record.caPreexisting = true;
    try {
      await saveKeyPair(idb, keyPair);
      await savePairing(storage, record);
    } catch (err) {
      // Nothing half-saved: drop local state and undo this attempt's CA
      // change, so a retry starts clean and keeps cleanup ownership.
      await deleteKeyPair(idb).catch(() => {});
      await clearPairing(storage).catch(() => {});
      if (trustResult.code === "trusted") await undoTrust(caSha256, trustResult.previousTrust);
      throw err;
    }
    return { record: await loadPairing(storage), client: clientFor(record, keyPair) };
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
    await deleteKeyPair(idb);
    await clearPairing(storage);
    if (record) {
      if (!record.caPreexisting) await undoTrust(record.caSha256, record.caPreviousTrust);
      await permissions.remove({ origins: [record.permissionPattern] });
    }
  }

  return Object.freeze({ prepare, requestHostPermission, pair, restore, forget });
}
