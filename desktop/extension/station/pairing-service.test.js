import { test } from "node:test";
import assert from "node:assert/strict";
import { keyFingerprint } from "./device-pairing.js";
import { createPairingService } from "./pairing-service.js";
import { fakePairingStation } from "./test-support/fake-pairing-station.js";

// STATIC / UNIT: pairing sequence and cleanup with fake storage, IndexedDB,
// permissions, CA-trust bridge and Station. No Thunderbird, NSS or network.

const FP = "ab".repeat(32);
const FORM = { address: "192.168.4.1:8443", code: "7k3qz-9mxr2", fingerprint: FP, label: "Nav laptop" };

function fakeStorage() {
  const data = {};
  return { data, get: async (k) => (k in data ? { [k]: data[k] } : {}),
    set: async (o) => Object.assign(data, o), remove: async (k) => { delete data[k]; } };
}

function fakeIdb() {
  const rows = new Map();
  const req = (fn) => { const r = {}; queueMicrotask(() => { r.result = fn(); }); return r; };
  return { rows, open: () => {
    const request = {};
    queueMicrotask(() => {
      request.result = { close() {}, createObjectStore() {}, transaction() {
        const tx = {};
        const store = { put: (v, k) => req(() => rows.set(k, v)), get: (k) => req(() => rows.get(k)),
          delete: (k) => req(() => rows.delete(k)) };
        setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
        return Object.assign(tx, { objectStore: () => store });
      } };
      request.onsuccess && request.onsuccess();
    });
    return request;
  } };
}

function fakeTrust(result = { ok: true, code: "trusted" }) {
  const calls = [];
  const trusted = new Set();
  // Mirrors the Experiment's journal: a "trusted" change stays pending
  // until released or undone.
  const journal = new Map();
  return { calls, trusted, journal,
    trustStationCa: async (...args) => {
      calls.push(["trust", ...args]);
      if (result.ok) trusted.add(args[2]);
      if (result.code === "trusted") {
        journal.set(args[2], Number.isInteger(result.previousTrust) ? result.previousTrust : null);
      }
      return result;
    },
    isStationCaTrusted: async (fp) => trusted.has(fp),
    restoreStationCaTrust: async (fp, bits) => { calls.push(["restore", fp, bits]); trusted.delete(fp); journal.delete(fp); return true; },
    removeStationCa: async (fp) => { calls.push(["remove", fp]); journal.delete(fp); return trusted.delete(fp); },
    pendingStationCaChanges: async () => [...journal].map(([caSha256, bits]) =>
      (bits === null ? { caSha256 } : { caSha256, previousTrust: bits })),
    releaseStationCaChange: async (fp) => { calls.push(["release", fp]); return journal.delete(fp); } };
}

function fakeFetch({ pairStatus = 201, paired = {} } = {}) {
  const station = fakePairingStation({ code: "7K3QZ9MXR2", caSha256: FP,
    onPaired: (_key, label) => ({ device_id: "dev-1", station_id: "station-1", label, permissions: [] }) });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(new URL(url).pathname);
    const step = station(new URL(url).pathname, JSON.parse(init.body));
    if (step) {
      const status = step.status === 201 ? pairStatus : step.status;
      return { status, ok: status < 300, json: async () => ({ ...step.value, ...paired }) };
    }
    return { status: 404, ok: false, json: async () => ({}) };
  };
  return { calls, fetchImpl };
}

function service(overrides = {}) {
  const deps = { storage: fakeStorage(), idb: fakeIdb(), trust: fakeTrust(), ...fakeFetch(),
    permissions: { requested: [], removed: [],
      granted: new Set(),
      contains: async (p) => deps.permissions.granted.has(p.origins[0]),
      request: async (p) => { deps.permissions.requested.push(p); deps.permissions.granted.add(p.origins[0]); return true; },
      remove: async (p) => { deps.permissions.removed.push(p); return true; } },
    nowUnix: () => 1234, ...overrides };
  return { deps, svc: createPairingService(deps) };
}

test("prepare validates the whole form before any prompt or network", () => {
  const { svc } = service();
  const prepared = svc.prepare(FORM);
  assert.equal(prepared.station.origin, "https://192.168.4.1:8443");
  assert.equal(prepared.code, "7K3QZ9MXR2");
  for (const [field, value, code] of [["address", "192.168.4.1", "invalid_address"],
    ["code", "nope", "invalid_code"], ["fingerprint", "12", "invalid_fingerprint"], ["label", " ", "invalid_label"]]) {
    assert.throws(() => svc.prepare({ ...FORM, [field]: value }), { code });
  }
});

test("host permission is requested for the Station host only", async () => {
  const { svc, deps } = service();
  await svc.requestHostPermission(svc.prepare(FORM));
  assert.deepEqual(deps.permissions.requested, [{ origins: ["https://192.168.4.1/*"] }]);
});

test("pair trusts the CA first, then pairs, then persists record and key", async () => {
  const { svc, deps } = service();
  const { record, client, keyFingerprint: shown } = await svc.pair(svc.prepare(FORM));
  assert.deepEqual(deps.trust.calls[0], ["trust", "192.168.4.1", 8443, FP]);
  assert.deepEqual(deps.calls, ["/api/v1/devices/pair/start", "/api/v1/devices/pair/finish"]);
  assert.equal(record.deviceId, "dev-1");
  assert.equal(record.pairedAtUnix, 1234);
  assert.ok(client && typeof client.link === "function");
  assert.equal(deps.idb.rows.get("device").privateKey.extractable, false);
  const restored = await svc.restore();
  assert.equal(restored.problem, null);
  assert.equal(restored.record.stationId, "station-1");
  // #366: the fingerprint is of the stored key, after pairing and after a restart.
  assert.equal(shown, await keyFingerprint(deps.idb.rows.get("device").publicKey));
  assert.equal(restored.keyFingerprint, shown);
});

test("CA mismatch stops before any pairing request", async () => {
  const { svc, deps } = service({ trust: fakeTrust({ ok: false, code: "ca_mismatch" }) });
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "ca_mismatch" });
  assert.deepEqual(deps.calls, []);
  assert.equal(await svc.restore(), null);
});

test("rejected code removes the CA this attempt trusted and stores nothing", async () => {
  const { svc, deps } = service(fakeFetch({ pairStatus: 403 }));
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.deepEqual(deps.trust.calls.at(-1), ["remove", FP]);
  assert.equal(deps.idb.rows.size, 0);
  assert.equal(await svc.restore(), null);
});

test("a Station that can't prove the code is not trusted and not kept", async () => {
  const { svc, deps } = service(fakeFetch({ paired: { cB: "00".repeat(32) } }));
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "exchange_refused" });
  assert.deepEqual(deps.trust.calls.at(-1), ["remove", FP]);
  assert.equal(deps.idb.rows.size, 0);
  assert.equal(await svc.restore(), null);
});

test("a CA that was already trusted is kept when pairing fails", async () => {
  const { svc, deps } = service({ trust: fakeTrust({ ok: true, code: "already_trusted" }), ...fakeFetch({ pairStatus: 403 }) });
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.equal(deps.trust.calls.some((c) => c[0] === "remove"), false);
});

test("restore reports a missing key or an untrusted CA instead of a client", async () => {
  const { svc, deps } = service();
  await svc.pair(svc.prepare(FORM));
  deps.trust.trusted.clear();
  const untrusted = await svc.restore();
  assert.equal(untrusted.problem, "ca_not_trusted");
  assert.match(untrusted.keyFingerprint, /^([0-9a-f]{4} ){15}[0-9a-f]{4}$/);
  deps.idb.rows.clear();
  assert.equal((await svc.restore()).problem, "missing_device_key");
});

test("forget removes key, record, CA and host permission on this computer", async () => {
  const { svc, deps } = service();
  await svc.pair(svc.prepare(FORM));
  await svc.forget();
  assert.equal(deps.idb.rows.size, 0);
  assert.deepEqual(deps.storage.data, {});
  assert.deepEqual(deps.trust.calls.at(-1), ["remove", FP]);
  assert.deepEqual(deps.permissions.removed, [{ origins: ["https://192.168.4.1/*"] }]);
  assert.equal(await svc.restore(), null);
});

test("a CA already in the profile gets its prior trust back, never deleted, when pairing fails", async () => {
  const { svc, deps } = service({ trust: fakeTrust({ ok: true, code: "trusted", previousTrust: 2 }),
    ...fakeFetch({ pairStatus: 403 }) });
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.deepEqual(deps.trust.calls.at(-1), ["restore", FP, 2]);
  assert.equal(deps.trust.calls.some((c) => c[0] === "remove"), false);
});

test("forget restores a pre-existing CA's prior trust instead of deleting it", async () => {
  const { svc, deps } = service({ trust: fakeTrust({ ok: true, code: "trusted", previousTrust: 2 }) });
  const { record } = await svc.pair(svc.prepare(FORM));
  assert.equal(record.caPreviousTrust, 2);
  await svc.forget();
  assert.deepEqual(deps.trust.calls.at(-1), ["restore", FP, 2]);
  assert.equal(deps.trust.calls.some((c) => c[0] === "remove"), false);
});

test("forget leaves a CA alone that was already trusted before pairing", async () => {
  const { svc, deps } = service({ trust: fakeTrust({ ok: true, code: "already_trusted" }) });
  const { record } = await svc.pair(svc.prepare(FORM));
  assert.equal(record.caPreexisting, true);
  await svc.forget();
  assert.equal(deps.trust.calls.some((c) => c[0] === "remove" || c[0] === "restore"), false);
  assert.deepEqual(deps.permissions.removed, [{ origins: ["https://192.168.4.1/*"] }]);
});

test("a failed save undoes the CA trust and leaves no partial pairing", async () => {
  const { svc, deps } = service();
  deps.storage.set = async () => { throw new Error("quota"); };
  await assert.rejects(svc.pair(svc.prepare(FORM)), /quota/);
  assert.deepEqual(deps.trust.calls.at(-1), ["remove", FP]);
  assert.equal(deps.idb.rows.size, 0);
});

test("a failed device-key generation changes no CA trust", async () => {
  const { svc, deps } = service({ subtle: { generateKey: async () => { throw new Error("no webcrypto"); } } });
  await assert.rejects(svc.pair(svc.prepare(FORM)), /no webcrypto/);
  assert.deepEqual(deps.trust.calls, []);
});

test("a failed CA cleanup keeps the record so forget can be retried", async () => {
  const { svc, deps } = service();
  await svc.pair(svc.prepare(FORM));
  const remove = deps.trust.removeStationCa;
  deps.trust.removeStationCa = async () => { throw new Error("cert store busy"); };
  await assert.rejects(svc.forget(), /cert store busy/);
  assert.ok((await svc.restore()).record, "record kept after failed cleanup");
  deps.trust.removeStationCa = remove;
  await svc.forget();
  assert.deepEqual(deps.trust.calls.at(-1), ["remove", FP]);
  assert.equal(await svc.restore(), null);
});

test("a failed rollback keeps a cleanup record; the next attempt undoes it first", async () => {
  const { svc, deps } = service(fakeFetch({ pairStatus: 403 }));
  const remove = deps.trust.removeStationCa;
  deps.trust.removeStationCa = async () => { throw new Error("cert store busy"); };
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.ok(deps.trust.journal.has(FP), "journal entry kept");
  assert.equal(await svc.restore(), null);
  deps.trust.removeStationCa = remove;
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  const kinds = deps.trust.calls.map((c) => c[0]);
  assert.deepEqual(kinds, ["trust", "remove", "trust", "remove"]);
  assert.equal(deps.trust.journal.size, 0);
});

test("restore finishes a pending CA cleanup", async () => {
  const { svc, deps } = service({ trust: fakeTrust({ ok: true, code: "trusted", previousTrust: 2 }),
    ...fakeFetch({ pairStatus: 403 }) });
  const restoreTrust = deps.trust.restoreStationCaTrust;
  deps.trust.restoreStationCaTrust = async () => { throw new Error("cert store busy"); };
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  deps.trust.restoreStationCaTrust = restoreTrust;
  assert.equal(await svc.restore(), null);
  assert.deepEqual(deps.trust.calls.at(-1), ["restore", FP, 2]);
  assert.equal(deps.trust.journal.size, 0);
});

test("a successful pairing releases the journal entry to the pairing record", async () => {
  const { svc, deps } = service();
  await svc.pair(svc.prepare(FORM));
  assert.equal(deps.trust.journal.size, 0);
  assert.ok(deps.storage.data.oceanmailStationPairing);
});

test("a stale form cannot pair over an existing pairing", async () => {
  const shared = service();
  const other = createPairingService({ ...shared.deps });
  await shared.svc.pair(shared.svc.prepare(FORM));
  const trustCalls = shared.deps.trust.calls.length;
  await assert.rejects(other.pair(other.prepare({ ...FORM, address: "192.168.4.2:8443" })),
    { code: "already_paired" });
  assert.equal(shared.deps.trust.calls.length, trustCalls, "no CA trust change");
  assert.equal(shared.deps.storage.data.oceanmailStationPairing.origin, "https://192.168.4.1:8443");
});

test("concurrent pair calls on one lock run one at a time", async () => {
  const held = [];
  let tail = Promise.resolve();
  const locks = { request: (name, fn) => { const run = tail.then(() => { held.push(name); return fn(); });
    tail = run.catch(() => {}); return run; } };
  const { svc, deps } = service({ locks });
  const results = await Promise.allSettled([svc.pair(svc.prepare(FORM)),
    svc.pair(svc.prepare({ ...FORM, address: "192.168.4.2:8443" }))]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].reason.code, "already_paired");
  assert.deepEqual(held, ["oceanmail-station-pairing", "oceanmail-station-pairing"]);
  assert.equal(deps.trust.calls.filter((c) => c[0] === "trust").length, 1);
});

test("restore from another page waits for an active pairing attempt", async () => {
  let tail = Promise.resolve();
  const locks = { request: (name, fn) => { const run = tail.then(fn); tail = run.catch(() => {}); return run; } };
  let release;
  const gate = new Promise((r) => { release = r; });
  const base = fakeFetch();
  const fetchImpl = async (url, init) => { if (url.endsWith("/pair")) await gate; return base.fetchImpl(url, init); };
  const { svc, deps } = service({ locks, fetchImpl });
  const other = createPairingService({ ...deps });
  const pairing = svc.pair(svc.prepare(FORM));
  await new Promise((r) => setTimeout(r, 10));
  const restoring = other.restore();
  release();
  await pairing;
  const restored = await restoring;
  assert.equal(restored.problem, null);
  assert.equal(deps.trust.calls.some((c) => c[0] === "remove"), false);
});

test("forget from a stale page never removes a newer pairing", async () => {
  const { svc, deps } = service();
  const other = createPairingService({ ...deps });
  const { record: a } = await svc.pair(svc.prepare(FORM));
  await other.forget({ origin: a.origin, deviceId: a.deviceId });
  await other.pair(other.prepare({ ...FORM, address: "192.168.4.2:8443" }));
  const calls = deps.trust.calls.length;
  await assert.rejects(svc.forget({ origin: a.origin, deviceId: a.deviceId }), { code: "pairing_changed" });
  assert.equal(deps.trust.calls.length, calls);
  assert.equal(deps.storage.data.oceanmailStationPairing.origin, "https://192.168.4.2:8443");
});

test("a trust change left by a closed page is undone by the next restore", async () => {
  const { svc, deps } = service();
  deps.trust.journal.set(FP, null); // the page closed after trustStationCa
  deps.trust.trusted.add(FP);
  assert.equal(await svc.restore(), null);
  assert.deepEqual(deps.trust.calls.at(-1), ["remove", FP]);
  assert.equal(deps.trust.journal.size, 0);
});

test("a journal entry owned by the saved pairing is released, not undone", async () => {
  const { svc, deps } = service();
  await svc.pair(svc.prepare(FORM));
  deps.trust.journal.set(FP, null); // release failed earlier
  const restored = await svc.restore();
  assert.equal(restored.problem, null);
  assert.equal(deps.trust.calls.some((c) => c[0] === "remove"), false);
  assert.equal(deps.trust.journal.size, 0);
});

test("a failed attempt gives back a host permission it was granted", async () => {
  const { svc, deps } = service(fakeFetch({ pairStatus: 403 }));
  const prepared = svc.prepare(FORM);
  await svc.requestHostPermission(prepared);
  await assert.rejects(svc.pair(prepared), { code: "pairing_rejected" });
  assert.deepEqual(deps.permissions.removed, [{ origins: ["https://192.168.4.1/*"] }]);
});

test("a failed attempt keeps a host permission that existed before", async () => {
  const { svc, deps } = service({ trust: fakeTrust({ ok: false, code: "ca_mismatch" }) });
  deps.permissions.granted.add("https://192.168.4.1/*");
  const prepared = svc.prepare(FORM);
  await svc.requestHostPermission(prepared);
  await assert.rejects(svc.pair(prepared), { code: "ca_mismatch" });
  assert.deepEqual(deps.permissions.removed, []);
});

test("refusing over an existing pairing never removes its host permission", async () => {
  const { svc, deps } = service();
  const first = svc.prepare(FORM);
  await svc.requestHostPermission(first);
  await svc.pair(first);
  const again = svc.prepare(FORM);
  await svc.requestHostPermission(again);
  await assert.rejects(svc.pair(again), { code: "already_paired" });
  assert.deepEqual(deps.permissions.removed, []);
});

test("#342 noteWaiting keeps the approval deadline with this pairing only, until it is cleared", async () => {
  const { svc, deps } = service();
  const { record } = await svc.pair(svc.prepare(FORM));
  const mine = { origin: record.origin, deviceId: record.deviceId };
  await svc.noteWaiting(mine, 5000);
  assert.equal((await svc.restore()).record.waitingUntilUnix, 5000);
  await svc.noteWaiting({ ...mine, deviceId: "dev-other" }, 9000);
  assert.equal((await svc.restore()).record.waitingUntilUnix, 5000);
  await svc.noteWaiting(mine, null);
  assert.deepEqual((await svc.restore()).record, record);
  await svc.forget(mine);
  await svc.noteWaiting(mine, 5000);
  assert.deepEqual(deps.storage.data, {});
});

// #383: a Station that marks its code used and resumes it for the same key
// only (Station docs/DEVICE_PAIRING.md, "Resuming"). The first `drops`
// finish requests are answered on the Station and then the connection fails,
// so this computer never sees the answer. The `start` requests counted in
// `busy` (from 0) are answered 429 too_many_waiting_devices, a refusal that
// leaves the code usable.
function resumingFetch({ drops = 1, busy = [] } = {}) {
  let first = null;
  const station = fakePairingStation({ code: "7K3QZ9MXR2", caSha256: FP, onPaired: (key, label) => {
    first ??= { key, label };
    return key === first.key
      ? { device_id: "dev-1", station_id: "station-1", label: first.label, permissions: [] } : { refused: true };
  } });
  const keys = [];
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body);
    calls.push(path);
    if (path.endsWith("/pair/start")) {
      keys.push(body.public_key);
      if (busy.includes(keys.length - 1)) {
        return { status: 429, ok: false, json: async () => ({ error: "too_many_waiting_devices" }) };
      }
    }
    let step = station(path, body);
    if (!step) return { status: 404, ok: false, json: async () => ({}) };
    if (step.status === 201 && step.value.refused) step = { status: 403, value: { error: "pairing_rejected" } };
    if (path.endsWith("/pair/finish") && drops > 0) {
      drops -= 1;
      throw new TypeError("network error");
    }
    return { status: step.status, ok: step.status < 300, json: async () => step.value };
  };
  return { calls, keys, fetchImpl };
}

test("#383 a retry after a lost answer reuses the key and resumes the same device", async () => {
  const fetch = resumingFetch();
  const { svc, deps } = service(fetch);
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "connection_failed" });
  // Nothing is saved before pairing succeeds; the CA this attempt trusted is undone.
  assert.equal(deps.idb.rows.size, 0);
  assert.equal(await svc.restore(), null);
  const { record } = await svc.pair(svc.prepare(FORM));
  assert.equal(record.deviceId, "dev-1");
  assert.equal(fetch.keys.length, 2);
  assert.equal(fetch.keys[1], fetch.keys[0]);
  assert.equal(await keyFingerprint(deps.idb.rows.get("device").publicKey),
    (await svc.restore()).keyFingerprint);
});

test("#399 a resumed pairing keeps the first name, also when the form has a new one", async () => {
  const { svc } = service(resumingFetch());
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "connection_failed" });
  const { record } = await svc.pair(svc.prepare({ ...FORM, label: "Galley laptop" }));
  assert.equal(record.label, "Nav laptop");
  assert.equal((await svc.restore()).record.label, "Nav laptop");
});

test("#383 a retry with another code, or another Station, uses a new key", async () => {
  for (const change of [{ code: "AB3QZ-9MXR2" }, { address: "192.168.4.2:8443" }]) {
    const fetch = resumingFetch();
    const { svc } = service(fetch);
    await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "connection_failed" });
    await assert.rejects(svc.pair(svc.prepare({ ...FORM, ...change })), { code: "pairing_rejected" });
    assert.notEqual(fetch.keys[1], fetch.keys[0]);
    // The kept key went with that attempt: the first code no longer resumes.
    await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
    assert.equal(new Set(fetch.keys).size, 3);
  }
});

test("#383 a kept key is not used after the code's 5 minutes, nor after another failure", async () => {
  let now = 1000;
  const late = resumingFetch();
  const first = service({ ...late, nowUnix: () => now });
  await assert.rejects(first.svc.pair(first.svc.prepare(FORM)), { code: "connection_failed" });
  now += 301;
  await assert.rejects(first.svc.pair(first.svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.notEqual(late.keys[1], late.keys[0]);

  // A CA check that fails on the retry drops the kept key too.
  const other = resumingFetch();
  const trust = fakeTrust();
  const second = service({ ...other, trust });
  await assert.rejects(second.svc.pair(second.svc.prepare(FORM)), { code: "connection_failed" });
  const real = trust.trustStationCa;
  trust.trustStationCa = async () => ({ ok: false, code: "ca_mismatch" });
  await assert.rejects(second.svc.pair(second.svc.prepare(FORM)), { code: "ca_mismatch" });
  trust.trustStationCa = real;
  await assert.rejects(second.svc.pair(second.svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.notEqual(other.keys[1], other.keys[0]);
});

test("#383 a retry whose answer is lost again keeps the key, within the first 5 minutes", async () => {
  let now = 1000;
  const fetch = resumingFetch({ drops: 2 });
  const { svc } = service({ ...fetch, nowUnix: () => now });
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "connection_failed" });
  now += 200;
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "connection_failed" });
  now += 200;
  // 400 s after the first attempt: past the code's life, so a new key.
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.equal(fetch.keys[1], fetch.keys[0]);
  assert.notEqual(fetch.keys[2], fetch.keys[0]);
});

test("#383 a retry refused for another reason drops the kept key, even with the same code", async () => {
  const fetch = resumingFetch({ busy: [1] });
  const { svc } = service(fetch);
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "connection_failed" });
  // The retry reuses the key, and the Station answers that too many devices wait.
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "too_many_waiting" });
  assert.equal(fetch.keys[1], fetch.keys[0]);
  // That refusal was an answer, not a lost one: the next try has a new key.
  await assert.rejects(svc.pair(svc.prepare(FORM)), { code: "pairing_rejected" });
  assert.notEqual(fetch.keys[2], fetch.keys[0]);
});
