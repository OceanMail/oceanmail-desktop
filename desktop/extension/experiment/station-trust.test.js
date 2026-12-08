// Runs the privileged station-trust.js Experiment in a Node vm sandbox with
// fake Thunderbird globals (Cc/Ci/ChromeUtils/ExtensionAPI and a scripted
// network channel). STATIC / UNIT only: proves the decision logic (which
// certificate is trusted, when the import is undone), not NSS or Gecko
// networking behaviour, which need a live Thunderbird.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("./station-trust.js", import.meta.url), "utf8");
const FP_CA = "aa".repeat(32);
const FP_SERVER = "bb".repeat(32);
const FP_OTHER = "cc".repeat(32);

const colon = (hex) => hex.toUpperCase().match(/../g).join(":");
const cert = (hex, { selfSigned = true } = {}) => ({
  sha256Fingerprint: colon(hex),
  subjectName: `CN=${hex.slice(0, 4)}`,
  issuerName: selfSigned ? `CN=${hex.slice(0, 4)}` : "CN=issuer",
  getBase64DERString: () => `der-${hex.slice(0, 4)}`
});

function load(probes) {
  const db = { certs: [], added: [], deleted: [], retrusted: [], restored: [], priorBits: 7, prefs: {}, saves: 0 };
  const prefs = {
    getStringPref: (name, fallback) => (name in db.prefs ? db.prefs[name] : fallback),
    setStringPref: (name, value) => { db.prefs[name] = value; },
    clearUserPref: (name) => { delete db.prefs[name]; },
    savePrefFile: () => { db.saves++; }
  };
  const remaining = [...probes];
  const sandbox = {
    Cc: { "@mozilla.org/preferences-service;1": { getService: () => prefs },
      "@mozilla.org/security/x509certdb;1": { getService: () => ({
      getCerts: () => db.certs,
      addCertFromBase64: (der, trust) => { db.added.push({ der, trust }); db.certs.push(cert(FP_CA)); },
      setCertTrustFromString: (c, trust) => { db.retrusted.push({ c, trust }); },
      deleteCertificate: (c) => { db.deleted.push(c); db.certs = db.certs.filter((x) => x !== c); },
      setCertTrust: (c, type, bits) => { db.restored.push({ c, type, bits }); },
      isCertTrusted: (c, type, bit) => {
        // NSS throws for object-signing trust; the Experiment must not ask
        if (bit === 4) throw new Error("NS_ERROR_FAILURE");
        return Boolean(db.priorBits & bit);
      }
    }) } },
    Ci: { nsIX509CertDB: { TRUSTED_SSL: 1, TRUSTED_EMAIL: 2, TRUSTED_OBJSIGN: 4 }, nsIX509Cert: { CA_CERT: 1 }, nsIRequest: { LOAD_BYPASS_CACHE: 1, INHIBIT_CACHING: 2, LOAD_ANONYMOUS: 4 },
      nsIPrefBranch: {}, nsIPrefService: {} },
    ChromeUtils: {
      generateQI: () => () => {},
      importESModule: (url) => url.includes("Timer")
        ? { setTimeout: () => 0, clearTimeout: () => {} }
        : { NetUtil: {
            readInputStreamToString: () => "",
            newChannel: () => {
              const next = remaining.shift();
              assert.ok(next, "unexpected extra network probe");
              const channel = { loadFlags: 0, cancel() {}, securityInfo: next.securityInfo,
                asyncOpen(listener) {
                  if (next.deferred) {
                    next.deferred.then((r) => { channel.securityInfo = r.securityInfo;
                      listener.onStopRequest(channel, r.ok ? 0 : 0x805a1ff3); });
                  } else {
                    listener.onStopRequest(channel, next.ok ? 0 : 0x805a1ff3);
                  }
                } };
              return channel;
            }
          } }
    },
    ExtensionAPI: class {}
  };
  vm.createContext(sandbox);
  vm.runInContext(`${SOURCE}\nthis.api = new oceanmailStationTrust().getAPI().oceanmailStationTrust;`, sandbox);
  return { api: sandbox.api, db, remaining };
}

const failedWith = (...certs) => ({ ok: false, securityInfo: { failedCertChain: certs } });

test("trusts the presented CA whose fingerprint matches, then verifies", async () => {
  const { api, db, remaining } = load([failedWith(cert(FP_SERVER, { selfSigned: false }), cert(FP_CA)),
    { ok: true, securityInfo: { succeededCertChain: [cert(FP_SERVER, { selfSigned: false }), cert(FP_CA)] } }]);
  assert.deepEqual({ ...(await api.trustStationCa("192.168.4.1", 8443, FP_CA)) }, { ok: true, code: "trusted" });
  assert.deepEqual(db.added, [{ der: "der-aaaa", trust: "C,," }]);
  assert.equal(remaining.length, 0);
});

test("reads the presented chain from handshakeCertificates (Thunderbird 153 ESR)", async () => {
  const { api, db } = load([
    { ok: false, securityInfo: { handshakeCertificates: [cert(FP_SERVER, { selfSigned: false }), cert(FP_CA)] } },
    { ok: true, securityInfo: { succeededCertChain: [cert(FP_SERVER, { selfSigned: false }), cert(FP_CA)] } }]);
  assert.deepEqual({ ...(await api.trustStationCa("192.168.4.1", 8443, FP_CA)) }, { ok: true, code: "trusted" });
  assert.equal(db.added.length, 1);
});

test("refuses when no presented certificate matches the shown fingerprint", async () => {
  const { api, db } = load([failedWith(cert(FP_SERVER, { selfSigned: false }), cert(FP_OTHER))]);
  assert.equal((await api.trustStationCa("192.168.4.1", 8443, FP_CA)).code, "ca_mismatch");
  assert.equal(db.added.length, 0);
});

test("refuses a matching certificate that is not self-signed (not a root CA)", async () => {
  const { api, db } = load([failedWith(cert(FP_CA, { selfSigned: false }))]);
  assert.equal((await api.trustStationCa("192.168.4.1", 8443, FP_CA)).code, "ca_mismatch");
  assert.equal(db.added.length, 0);
});

test("undoes the import when the fresh connection still fails", async () => {
  const { api, db } = load([failedWith(cert(FP_CA)),
    { ok: false, securityInfo: { failedCertChain: [cert(FP_CA)], errorCodeString: "SSL_ERROR_BAD_CERT_DOMAIN" } }]);
  const result = await api.trustStationCa("oceanmail-station.boat", 8443, FP_CA);
  assert.deepEqual({ ...result }, { ok: false, code: "verification_failed", detail: "SSL_ERROR_BAD_CERT_DOMAIN" });
  assert.equal(db.added.length, 1);
  assert.equal(db.deleted.length, 1);
  assert.equal(db.certs.length, 0);
});

test("no TLS chain at all is a connection failure, not a trust decision", async () => {
  const { api, db } = load([{ ok: false, securityInfo: null }]);
  assert.equal((await api.trustStationCa("192.168.4.1", 8443, FP_CA)).code, "connection_failed");
  assert.equal(db.added.length, 0);
});

test("an already-verifying server is accepted only through the expected CA", async () => {
  const good = load([{ ok: true, securityInfo: { succeededCertChain: [cert(FP_SERVER), cert(FP_CA)] } }]);
  assert.equal((await good.api.trustStationCa("192.168.4.1", 8443, FP_CA)).code, "already_trusted");
  const other = load([{ ok: true, securityInfo: { succeededCertChain: [cert(FP_SERVER), cert(FP_OTHER)] } }]);
  assert.equal((await other.api.trustStationCa("192.168.4.1", 8443, FP_CA)).code, "ca_mismatch");
});

test("rejects malformed host and fingerprint without touching the network", async () => {
  const { api } = load([]);
  assert.equal((await api.trustStationCa("bad host/x", 8443, FP_CA)).code, "invalid_argument");
  assert.equal((await api.trustStationCa("192.168.4.1", 8443, "AA".repeat(32))).code, "invalid_argument");
});

test("remove and query operate only on the exact fingerprint", async () => {
  const { api, db } = load([]);
  db.certs.push(cert(FP_CA), cert(FP_OTHER));
  assert.equal(await api.isStationCaTrusted(FP_CA), true);
  assert.equal(await api.removeStationCa(FP_SERVER), false);
  assert.equal(await api.removeStationCa(FP_CA), true);
  assert.deepEqual(db.certs.map((c) => c.sha256Fingerprint), [colon(FP_OTHER)]);
});

test("a CA already in the store is re-trusted, not re-added, kept on failure with its prior trust restored", async () => {
  const { api, db } = load([failedWith(cert(FP_CA)),
    { ok: false, securityInfo: { failedCertChain: [cert(FP_CA)], errorCodeString: "SSL_ERROR_BAD_CERT_DOMAIN" } }]);
  db.certs.push(cert(FP_CA));
  db.priorBits = 2; // trusted for e-mail only, not as a TLS-server CA
  assert.equal((await api.trustStationCa("localhost", 8443, FP_CA)).code, "verification_failed");
  assert.equal(db.added.length, 0);
  assert.equal(db.deleted.length, 0);
  // TLS trust was added on top of the e-mail trust, then taken back
  assert.equal(db.restored.length, 2);
  assert.equal(db.restored[0].bits, 3);
  assert.equal(db.restored[1].bits, 2);
});

test("re-trusting an existing CA reports its prior trust and can restore it", async () => {
  const { api, db } = load([failedWith(cert(FP_CA)), { ok: true, securityInfo: { succeededCertChain: [cert(FP_CA)] } }]);
  db.certs.push(cert(FP_CA));
  db.priorBits = 2;
  const result = await api.trustStationCa("192.168.4.1", 8443, FP_CA);
  assert.equal(result.code, "trusted");
  assert.equal(result.previousTrust, 2);
  assert.equal(await api.restoreStationCaTrust(FP_CA, 2), true);
  assert.equal(db.restored.at(-1).bits, 2);
  assert.equal(await api.restoreStationCaTrust(FP_CA, 4), false);
  assert.equal(db.deleted.length, 0);
});

const JOURNAL = "oceanmail.stationTrust.pendingChanges";
const plain = (v) => JSON.parse(JSON.stringify(v));

test("a trust change is journaled and saved to disk before it is made, until released", async () => {
  let journalAtImport;
  const { api, db } = load([failedWith(cert(FP_CA)), { ok: true, securityInfo: { succeededCertChain: [cert(FP_CA)] } }]);
  const certDb = db;
  const origPush = certDb.added.push.bind(certDb.added);
  certDb.added.push = (entry) => { journalAtImport = db.prefs[JOURNAL]; return origPush(entry); };
  assert.equal((await api.trustStationCa("192.168.4.1", 8443, FP_CA)).code, "trusted");
  assert.deepEqual(JSON.parse(journalAtImport), { [FP_CA]: null });
  assert.ok(db.saves >= 1);
  assert.deepEqual(plain(await api.pendingStationCaChanges()), [{ caSha256: FP_CA }]);
  assert.equal(await api.releaseStationCaChange(FP_CA), true);
  assert.deepEqual(plain(await api.pendingStationCaChanges()), []);
  assert.equal(JOURNAL in db.prefs, false);
});

test("an existing CA's prior trust is journaled; restore and failed attempts clear it", async () => {
  const { api, db } = load([failedWith(cert(FP_CA)), { ok: true, securityInfo: { succeededCertChain: [cert(FP_CA)] } }]);
  db.certs.push(cert(FP_CA));
  db.priorBits = 2;
  await api.trustStationCa("192.168.4.1", 8443, FP_CA);
  assert.deepEqual(plain(await api.pendingStationCaChanges()), [{ caSha256: FP_CA, previousTrust: 2 }]);
  await api.restoreStationCaTrust(FP_CA, 2);
  assert.equal(JOURNAL in db.prefs, false);

  const failed = load([failedWith(cert(FP_CA)),
    { ok: false, securityInfo: { failedCertChain: [cert(FP_CA)] } }]);
  await failed.api.trustStationCa("192.168.4.1", 8443, FP_CA);
  assert.equal(JOURNAL in failed.db.prefs, false);
});

test("an unfinished earlier change keeps its original undo when trust is retried", async () => {
  const { api, db } = load([failedWith(cert(FP_CA)), { ok: true, securityInfo: { succeededCertChain: [cert(FP_CA)] } }]);
  db.prefs[JOURNAL] = JSON.stringify({ [FP_CA]: null });
  db.certs.push(cert(FP_CA)); // imported by the unfinished attempt
  const result = await api.trustStationCa("192.168.4.1", 8443, FP_CA);
  assert.equal(result.code, "trusted");
  assert.equal("previousTrust" in result, false, "still owned as an import: undo removes it");
  assert.equal(await api.removeStationCa(FP_CA), true);
  assert.equal(JOURNAL in db.prefs, false);
});

test("a malformed journal pref is ignored", async () => {
  const { api, db } = load([]);
  db.prefs[JOURNAL] = JSON.stringify({ nothex: null, [FP_CA]: 9, [FP_OTHER]: 1 });
  assert.deepEqual(plain(await api.pendingStationCaChanges()), [{ caSha256: FP_OTHER, previousTrust: 1 }]);
  db.prefs[JOURNAL] = "{";
  assert.deepEqual(plain(await api.pendingStationCaChanges()), []);
});

test("the fresh connection must verify through the expected CA, else the change is undone", async () => {
  const { api, db } = load([failedWith(cert(FP_CA)),
    { ok: true, securityInfo: { succeededCertChain: [cert(FP_SERVER), cert(FP_OTHER)] } }]);
  assert.equal((await api.trustStationCa("192.168.4.1", 8443, FP_CA)).code, "ca_mismatch");
  assert.equal(db.added.length, 1);
  assert.equal(db.certs.length, 0, "imported CA removed again");
  assert.equal(JOURNAL in db.prefs, false);
});

test("an abandoned attempt finishes, rollback included, before later cleanup runs", async () => {
  let finishSecond;
  const secondProbe = new Promise((r) => { finishSecond = r; });
  const { api, db } = load([failedWith(cert(FP_CA)), { deferred: secondProbe }]);
  const order = [];
  const attempt = api.trustStationCa("192.168.4.1", 8443, FP_CA).then((r) => { order.push(`attempt:${r.code}`); });
  await new Promise((r) => setTimeout(r, 0));
  const pending = api.pendingStationCaChanges().then((p) => { order.push(`pending:${plain(p).length}`); });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(order, [], "cleanup waits for the running attempt");
  finishSecond({ ok: false, securityInfo: { failedCertChain: [cert(FP_CA)] } });
  await Promise.all([attempt, pending]);
  assert.deepEqual(order, ["attempt:verification_failed", "pending:0"]);
  assert.equal(db.certs.length, 0);
});
