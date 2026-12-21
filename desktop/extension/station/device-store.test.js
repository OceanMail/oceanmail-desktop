import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clearPairing, deleteKeyPair, loadKeyPair, loadPairing, saveKeyPair, savePairing
} from "./device-store.js";
import { generateDeviceKeyPair } from "./device-pairing.js";

// STATIC / UNIT: the Station device store against an in-memory
// browser.storage.local double and a minimal IndexedDB double. No real
// IndexedDB, Thunderbird, Station or network.

const PAIRING_KEY = "oceanmailStationPairing";
const DB_NAME = "oceanmail-station-device";
const STORE = "keys";
const KEY_ID = "device";
const RECORD = Object.freeze({ origin: "https://192.168.4.1:8443", stationId: "station-1",
  deviceId: "dev-1", caSha256: "ab".repeat(32), label: "Nav laptop", pairedAtUnix: 1000 });

// storage.local double: get(key) answers { key: value } or {}, and every
// write is recorded so a test can assert that nothing was written.
function fakeStorage(initial = {}) {
  const data = { ...initial };
  const writes = [];
  return { data, writes,
    get: async (key) => (key in data ? { [key]: data[key] } : {}),
    set: async (items) => { writes.push(snapshot(items)); Object.assign(data, items); },
    remove: async (key) => { delete data[key]; } };
}

function snapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

// IndexedDB double covering only what device-store.js uses: open() with an
// upgrade on first use, one object store, get/put/delete, transaction
// completion and close(). Databases persist across open() calls like the
// real thing. `openError` makes open() fail; `abortError` aborts every
// transaction after its request ran.
function fakeIdb({ openError = null, abortError = null } = {}) {
  const databases = new Map();
  const log = { opens: [], upgrades: 0, modes: [], closes: 0 };
  function request(run, tx) {
    const req = {};
    queueMicrotask(() => { req.result = run(); if (tx) tx.settle(); });
    return req;
  }
  function open(name, version) {
    log.opens.push({ name, version });
    const req = {};
    queueMicrotask(() => {
      if (openError) { req.error = openError; if (req.onerror) req.onerror(); return; }
      let stores = databases.get(name);
      const db = {
        createObjectStore(storeName) { stores.set(storeName, new Map()); },
        transaction(storeName, mode) {
          const rows = stores.get(storeName);
          if (!rows) throw new Error(`NotFoundError: no object store ${storeName}`);
          log.modes.push(mode);
          const tx = { error: null, settle() {
            setTimeout(() => {
              if (abortError) { tx.error = abortError; if (tx.onabort) tx.onabort(); } else if (tx.oncomplete) tx.oncomplete();
            }, 0);
          } };
          const writable = () => {
            if (mode !== "readwrite") throw new Error("ReadOnlyError: transaction is read-only");
          };
          tx.objectStore = () => ({
            get: (key) => request(() => rows.get(key), tx),
            put: (value, key) => { writable(); return request(() => { rows.set(key, value); return key; }, tx); },
            delete: (key) => { writable(); return request(() => { rows.delete(key); return undefined; }, tx); }
          });
          return tx;
        },
        close() { log.closes += 1; }
      };
      req.result = db;
      if (!stores) {
        stores = new Map();
        databases.set(name, stores);
        log.upgrades += 1;
        if (req.onupgradeneeded) req.onupgradeneeded();
      }
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  }
  return { open, databases, log, rows: () => databases.get(DB_NAME)?.get(STORE) };
}

test("savePairing refuses an invalid record and writes nothing", async () => {
  const invalid = [null, undefined, "pairing", {}, { ...RECORD, origin: "http://192.168.4.1:8443" },
    { ...RECORD, deviceId: "" }, { ...RECORD, caSha256: "AB".repeat(32) },
    { ...RECORD, label: "" }, { ...RECORD, pairedAtUnix: "1000" }, { ...RECORD, caPreviousTrust: 9 },
    { ...RECORD, caPreexisting: false }];
  for (const record of invalid) {
    const storage = fakeStorage();
    await assert.rejects(savePairing(storage, record), /invalid pairing record/);
    assert.deepEqual(storage.writes, []);
    assert.deepEqual(storage.data, {});
  }
});

test("a refused save leaves an existing pairing untouched", async () => {
  const storage = fakeStorage({ [PAIRING_KEY]: { ...RECORD } });
  await assert.rejects(savePairing(storage, { ...RECORD, stationId: "" }));
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(storage.data[PAIRING_KEY], RECORD);
});

test("a valid record round-trips through loadPairing", async () => {
  const storage = fakeStorage();
  await savePairing(storage, { ...RECORD });
  assert.deepEqual(Object.keys(storage.data), [PAIRING_KEY]);
  assert.deepEqual(storage.data[PAIRING_KEY], RECORD);
  const loaded = await loadPairing(storage);
  assert.deepEqual(loaded, { ...RECORD, host: "192.168.4.1", port: 8443,
    permissionPattern: "https://192.168.4.1/*" });
  assert.ok(Object.isFrozen(loaded));
});

test("savePairing stores only the known pairing fields", async () => {
  const storage = fakeStorage();
  await savePairing(storage, { ...RECORD, caPreviousTrust: 2, caPreexisting: true,
    accessToken: "TOKEN-SECRET", privateKey: { d: "KEY-SECRET" }, host: "192.168.4.1", port: 8443,
    permissionPattern: "https://192.168.4.1/*" });
  assert.deepEqual(storage.data[PAIRING_KEY], { ...RECORD, caPreviousTrust: 2, caPreexisting: true });
  assert.equal("accessToken" in storage.data[PAIRING_KEY], false);
  assert.doesNotMatch(JSON.stringify(storage.writes), /SECRET/);
});

test("the optional CA trust fields round-trip", async () => {
  const storage = fakeStorage();
  await savePairing(storage, { ...RECORD, caPreviousTrust: 2, caPreexisting: true });
  const loaded = await loadPairing(storage);
  assert.equal(loaded.caPreviousTrust, 2);
  assert.equal(loaded.caPreexisting, true);
});

test("loadPairing returns null for empty storage and for a malformed stored record", async () => {
  assert.equal(await loadPairing(fakeStorage()), null);
  // storage.local may also answer undefined rather than {}
  assert.equal(await loadPairing({ get: async () => undefined }), null);
  for (const stored of [null, "pairing", 7, {}, { ...RECORD, origin: "https://192.168.4.1:8443/path" },
    { ...RECORD, stationId: "../x" }, { ...RECORD, pairedAtUnix: 1.5 }]) {
    assert.equal(await loadPairing(fakeStorage({ [PAIRING_KEY]: stored })), null);
  }
});

test("loadPairing reads only the pairing key", async () => {
  const asked = [];
  const storage = fakeStorage({ other: { ...RECORD } });
  const get = storage.get;
  storage.get = async (key) => { asked.push(key); return get(key); };
  assert.equal(await loadPairing(storage), null);
  assert.deepEqual(asked, [PAIRING_KEY]);
});

test("clearPairing removes the pairing and leaves other keys alone", async () => {
  const storage = fakeStorage({ unrelated: 1 });
  await savePairing(storage, { ...RECORD });
  await clearPairing(storage);
  assert.deepEqual(storage.data, { unrelated: 1 });
  assert.equal(await loadPairing(storage), null);
  // clearing again is harmless
  await clearPairing(storage);
  assert.equal(await loadPairing(storage), null);
});

test("the key pair round-trips through IndexedDB and the upgrade creates the store", async () => {
  const idb = fakeIdb();
  const keyPair = await generateDeviceKeyPair();
  await saveKeyPair(idb, keyPair);
  assert.deepEqual(idb.log.opens[0], { name: DB_NAME, version: 1 });
  assert.equal(idb.log.upgrades, 1);
  assert.deepEqual([...idb.databases.get(DB_NAME).keys()], [STORE]);
  assert.deepEqual([...idb.rows().keys()], [KEY_ID]);

  const loaded = await loadKeyPair(idb);
  assert.equal(loaded.privateKey, keyPair.privateKey);
  assert.equal(loaded.publicKey, keyPair.publicKey);
  // stored as CryptoKey objects, private key still non-extractable
  assert.equal(loaded.privateKey.extractable, false);

  await deleteKeyPair(idb);
  assert.equal(idb.rows().size, 0);
  assert.equal(await loadKeyPair(idb), null);

  // later opens reuse the database instead of upgrading again
  assert.equal(idb.log.upgrades, 1);
  assert.deepEqual(idb.log.modes, ["readwrite", "readonly", "readwrite", "readonly"]);
  // every connection is closed
  assert.equal(idb.log.closes, idb.log.opens.length);
});

test("loadKeyPair returns null for an empty store and for an incomplete value", async () => {
  const idb = fakeIdb();
  assert.equal(await loadKeyPair(idb), null);
  const keyPair = await generateDeviceKeyPair();
  for (const partial of [{ publicKey: keyPair.publicKey }, { privateKey: keyPair.privateKey }, {}]) {
    await saveKeyPair(idb, partial);
    assert.equal(await loadKeyPair(idb), null);
  }
});

test("saving a key pair replaces the previous one", async () => {
  const idb = fakeIdb();
  const first = await generateDeviceKeyPair();
  const second = await generateDeviceKeyPair();
  await saveKeyPair(idb, first);
  await saveKeyPair(idb, second);
  assert.equal(idb.rows().size, 1);
  assert.equal((await loadKeyPair(idb)).privateKey, second.privateKey);
});

test("deleteKeyPair on an empty store resolves", async () => {
  const idb = fakeIdb();
  await deleteKeyPair(idb);
  assert.equal(await loadKeyPair(idb), null);
});

test("an IndexedDB open error rejects every key pair operation", async () => {
  const openError = new Error("open blocked");
  const idb = fakeIdb({ openError });
  const keyPair = await generateDeviceKeyPair();
  await assert.rejects(saveKeyPair(idb, keyPair), openError);
  await assert.rejects(loadKeyPair(idb), openError);
  await assert.rejects(deleteKeyPair(idb), openError);
  assert.equal(idb.databases.size, 0);
});

test("an aborted transaction rejects and still closes the connection", async () => {
  const abortError = new Error("quota exceeded");
  const idb = fakeIdb({ abortError });
  await assert.rejects(saveKeyPair(idb, await generateDeviceKeyPair()), abortError);
  await assert.rejects(loadKeyPair(idb), abortError);
  assert.equal(idb.log.closes, idb.log.opens.length);
});

test("no access token is ever written to storage", async () => {
  const storage = fakeStorage();
  const idb = fakeIdb();
  const keyPair = await generateDeviceKeyPair();
  await saveKeyPair(idb, keyPair);
  await savePairing(storage, { ...RECORD, caPreviousTrust: 1, caPreexisting: true });
  await loadPairing(storage);
  await loadKeyPair(idb);

  // storage.local holds exactly the pairing record, with only public fields
  const allowed = ["origin", "stationId", "deviceId", "caSha256", "label", "pairedAtUnix",
    "caPreviousTrust", "caPreexisting"];
  assert.equal(storage.writes.length, 1);
  assert.deepEqual(Object.keys(storage.data), [PAIRING_KEY]);
  assert.deepEqual(Object.keys(storage.data[PAIRING_KEY]).sort(), [...allowed].sort());
  assert.doesNotMatch(JSON.stringify(storage.writes), /token|bearer|secret/i);

  // IndexedDB holds exactly the key pair under one id
  assert.deepEqual([...idb.databases.keys()], [DB_NAME]);
  assert.deepEqual([...idb.rows().keys()], [KEY_ID]);
  assert.deepEqual(Object.keys(idb.rows().get(KEY_ID)).sort(), ["privateKey", "publicKey"]);

  await deleteKeyPair(idb);
  await clearPairing(storage);
  assert.deepEqual(storage.data, {});
  assert.equal(idb.rows().size, 0);
  assert.equal(storage.writes.length, 1);
});
