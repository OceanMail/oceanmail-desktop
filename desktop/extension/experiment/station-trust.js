"use strict";

// Narrow Experiment for project ADR-013 §1 ("The CA is installed into the
// OceanMail Desktop profile's own certificate store, never machine-wide, so
// a stock Thunderbird on the same computer is unaffected"). No public
// MailExtension API can add a trust anchor, so this one does exactly that
// and nothing more:
//
//   - connect to the Station's TLS listener and read the certificate chain
//     it presents (the Station sends its server certificate followed by its
//     CA, oceanmail-station src/lan_tls.rs);
//   - pick the CA whose SHA-256 (of the DER) equals the fingerprint the
//     Station showed with the pairing code; anything else is refused, so a
//     different Station or an interceptor on the boat network cannot be
//     trusted by mistake;
//   - add it to this profile's NSS database as a TLS-server CA ("C,,");
//   - confirm a fresh connection now verifies, and remove it again if not.
//
//
// Every trust change is journaled in a profile pref before it is made and
// stays journaled until the extension has recorded that it owns it
// (releaseStationCaChange) or it has been undone. If the pairing page is
// closed mid-attempt, the extension finds the change with
// pendingStationCaChanges and undoes it, so profile trust is never orphaned.
//
// The profile's cert9.db lives inside the OceanMail profile directory, so the
// trust never reaches another Thunderbird profile or the operating system.

const HEX64 = /^[0-9a-f]{64}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$|^[0-9A-Fa-f:.]{2,45}$/;
const PROBE_TIMEOUT_MS = 10000;
// nsresult values, spelled out so this does not depend on Cr/Components
// being injected into the Experiment sandbox.
const NS_ERROR_NET_TIMEOUT = 0x804b000e;
const isSuccessCode = (status) => (status >>> 31) === 0;
const JOURNAL_PREF = "oceanmail.stationTrust.pendingChanges";
const TRUST_MASK = 3; // TRUSTED_SSL | TRUSTED_EMAIL

function prefService() {
  return Cc["@mozilla.org/preferences-service;1"].getService(Ci.nsIPrefBranch);
}

// { [caSha256]: previousTrust } where previousTrust is the bits to restore,
// or null when the change imported the CA (undo removes it).
function readJournal() {
  let parsed;
  try {
    parsed = JSON.parse(prefService().getStringPref(JOURNAL_PREF, "{}"));
  } catch {
    return {};
  }
  const journal = {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return journal;
  for (const [fp, bits] of Object.entries(parsed)) {
    if (!HEX64.test(fp)) continue;
    if (bits === null || (Number.isInteger(bits) && (bits & ~TRUST_MASK) === 0)) journal[fp] = bits;
  }
  return journal;
}

function writeJournal(journal) {
  const prefs = prefService();
  if (Object.keys(journal).length === 0) prefs.clearUserPref(JOURNAL_PREF);
  else prefs.setStringPref(JOURNAL_PREF, JSON.stringify(journal));
  // Write prefs.js now, so the journal survives a crash right after the
  // trust change.
  Cc["@mozilla.org/preferences-service;1"].getService(Ci.nsIPrefService).savePrefFile(null);
}

function journalSet(caSha256, previousTrust) {
  const journal = readJournal();
  journal[caSha256] = previousTrust;
  writeJournal(journal);
}

function journalDelete(caSha256) {
  const journal = readJournal();
  if (!(caSha256 in journal)) return false;
  delete journal[caSha256];
  writeJournal(journal);
  return true;
}

function fingerprint(cert) {
  return cert.sha256Fingerprint.replace(/:/g, "").toLowerCase();
}

function certDb() {
  return Cc["@mozilla.org/security/x509certdb;1"].getService(Ci.nsIX509CertDB);
}

function findCert(caSha256) {
  for (const cert of certDb().getCerts()) {
    if (fingerprint(cert) === caSha256) return cert;
  }
  return null;
}

// TLS-server and e-mail trust bits a CA certificate holds. NSS no longer
// answers for object signing (isCertTrusted throws), so only these two are
// read and restored.
function trustBits(cert) {
  const db = certDb();
  let bits = 0;
  for (const bit of [Ci.nsIX509CertDB.TRUSTED_SSL, Ci.nsIX509CertDB.TRUSTED_EMAIL]) {
    try {
      if (db.isCertTrusted(cert, Ci.nsIX509Cert.CA_CERT, bit)) bits |= bit;
    } catch {
      // unknown: leave the bit unset
    }
  }
  return bits;
}

function probe(host, port) {
  const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
  const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const authority = host.includes(":") ? `[${host}]` : host;
  const channel = NetUtil.newChannel({
    uri: `https://${authority}:${port}/api/v1/health`,
    loadUsingSystemPrincipal: true
  });
  channel.loadFlags |= Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING |
    Ci.nsIRequest.LOAD_ANONYMOUS | (Ci.nsIRequest.LOAD_FRESH_CONNECTION || 0);
  return new Promise((resolve) => {
    const timer = setTimeout(() => channel.cancel(NS_ERROR_NET_TIMEOUT), PROBE_TIMEOUT_MS);
    channel.asyncOpen({
      QueryInterface: ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"]),
      onStartRequest() {},
      onDataAvailable(request, stream, offset, count) {
        NetUtil.readInputStreamToString(stream, count);
      },
      onStopRequest(request, status) {
        clearTimeout(timer);
        let securityInfo = null;
        try { securityInfo = channel.securityInfo; } catch { securityInfo = null; }
        resolve({ ok: isSuccessCode(status), securityInfo });
      }
    });
  });
}

// Thunderbird 153 ESR no longer exposes failedCertChain; the certificates
// the server presented in the failed handshake are handshakeCertificates.
const CHAIN_FALLBACK = { failedCertChain: "handshakeCertificates" };

function chainOf(securityInfo, which) {
  for (const key of [which, CHAIN_FALLBACK[which]]) {
    const chain = key && securityInfo && securityInfo[key];
    if (Array.isArray(chain) && chain.length > 0) return chain;
  }
  return [];
}

// Every operation runs one at a time, across all extension pages (this
// script runs once, in the parent process). A trustStationCa whose page
// was closed keeps running to its end, including its own rollback, before
// any later cleanup or pairing attempt can look at the journal or the
// certificate store, so an abandoned attempt can never undo a newer one.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

var oceanmailStationTrust = class extends ExtensionAPI {
  getAPI() {
    const api = {
        async trustStationCa(host, port, caSha256) {
          if (!HOST.test(host) || !HEX64.test(caSha256)) {
            return { ok: false, code: "invalid_argument" };
          }
          const first = await probe(host, port);
          if (first.ok) {
            // Already verifies: only accept if it verifies through this CA.
            const trusted = chainOf(first.securityInfo, "succeededCertChain")
              .some((cert) => fingerprint(cert) === caSha256);
            return trusted ? { ok: true, code: "already_trusted" } : { ok: false, code: "ca_mismatch" };
          }
          const presented = chainOf(first.securityInfo, "failedCertChain");
          if (presented.length === 0) {
            return { ok: false, code: "connection_failed" };
          }
          const ca = presented.find((cert) => fingerprint(cert) === caSha256);
          if (!ca || ca.subjectName !== ca.issuerName) {
            return { ok: false, code: "ca_mismatch" };
          }
          const existing = findCert(caSha256);
          // Trust to put back on failure or when the Station is forgotten:
          // what an unfinished earlier change recorded if there is one (the
          // store already holds that change), otherwise the CA's current
          // trust, or null when this attempt imports it.
          const journal = readJournal();
          const original = caSha256 in journal ? journal[caSha256]
            : (existing ? trustBits(existing) : null);
          journalSet(caSha256, original);
          if (existing) {
            // Add TLS-server trust to whatever the CA already had (e.g.
            // e-mail trust for S/MIME), never replace it.
            const current = trustBits(existing);
            certDb().setCertTrust(existing, Ci.nsIX509Cert.CA_CERT, current | Ci.nsIX509CertDB.TRUSTED_SSL);
          } else {
            certDb().addCertFromBase64(ca.getBase64DERString(), "C,,");
          }
          const second = await probe(host, port);
          // The fresh connection must verify through this very CA, not
          // through some other CA the profile already trusts.
          const verifiedThroughCa = second.ok && chainOf(second.securityInfo, "succeededCertChain")
            .some((cert) => fingerprint(cert) === caSha256);
          if (verifiedThroughCa) {
            // previousTrust tells the caller this certificate was already in
            // the profile, and which trust to put back if pairing later fails
            // or the Station is forgotten (restoreStationCaTrust).
            return Number.isInteger(original)
              ? { ok: true, code: "trusted", previousTrust: original }
              : { ok: true, code: "trusted" };
          }
          if (original === null) {
            const added = findCert(caSha256);
            if (added) certDb().deleteCertificate(added);
          } else {
            certDb().setCertTrust(findCert(caSha256) || existing, Ci.nsIX509Cert.CA_CERT, original);
          }
          journalDelete(caSha256);
          if (second.ok) return { ok: false, code: "ca_mismatch" };
          const detail = second.securityInfo && second.securityInfo.errorCodeString;
          return detail
            ? { ok: false, code: "verification_failed", detail: String(detail) }
            : { ok: false, code: "verification_failed" };
        },

        async isStationCaTrusted(caSha256) {
          const cert = HEX64.test(caSha256) ? findCert(caSha256) : null;
          return Boolean(cert) &&
            certDb().isCertTrusted(cert, Ci.nsIX509Cert.CA_CERT, Ci.nsIX509CertDB.TRUSTED_SSL);
        },

        async restoreStationCaTrust(caSha256, previousTrust) {
          const cert = HEX64.test(caSha256) ? findCert(caSha256) : null;
          const allowed = Ci.nsIX509CertDB.TRUSTED_SSL | Ci.nsIX509CertDB.TRUSTED_EMAIL;
          if (!Number.isInteger(previousTrust) || (previousTrust & ~allowed) !== 0) return false;
          if (!cert) {
            journalDelete(caSha256);
            return false;
          }
          certDb().setCertTrust(cert, Ci.nsIX509Cert.CA_CERT, previousTrust);
          journalDelete(caSha256);
          return true;
        },

        async removeStationCa(caSha256) {
          if (!HEX64.test(caSha256)) return false;
          const cert = findCert(caSha256);
          if (cert) certDb().deleteCertificate(cert);
          journalDelete(caSha256);
          return Boolean(cert);
        },

        // Trust changes made by trustStationCa that no caller has released
        // or undone yet. previousTrust is absent when the change imported
        // the CA (undo with removeStationCa).
        async pendingStationCaChanges() {
          return Object.entries(readJournal()).map(([caSha256, bits]) =>
            (bits === null ? { caSha256 } : { caSha256, previousTrust: bits }));
        },

        // The caller has durably recorded that it owns this change (its
        // pairing record), so the journal entry is no longer needed.
        async releaseStationCaChange(caSha256) {
          return HEX64.test(caSha256) ? journalDelete(caSha256) : false;
        }
    };
    const serialized = {};
    for (const [name, fn] of Object.entries(api)) {
      serialized[name] = (...args) => serial(() => fn(...args));
    }
    return { oceanmailStationTrust: serialized };
  }
};
