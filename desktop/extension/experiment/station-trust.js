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
// The profile's cert9.db lives inside the OceanMail profile directory, so the
// trust never reaches another Thunderbird profile or the operating system.

const HEX64 = /^[0-9a-f]{64}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$|^[0-9A-Fa-f:.]{2,45}$/;
const PROBE_TIMEOUT_MS = 10000;
// nsresult values, spelled out so this does not depend on Cr/Components
// being injected into the Experiment sandbox.
const NS_ERROR_NET_TIMEOUT = 0x804b000e;
const isSuccessCode = (status) => (status >>> 31) === 0;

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

function chainOf(securityInfo, which) {
  const chain = securityInfo && securityInfo[which];
  return Array.isArray(chain) ? chain : [];
}

var oceanmailStationTrust = class extends ExtensionAPI {
  getAPI() {
    return {
      oceanmailStationTrust: {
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
          const alreadyPresent = existing !== null;
          // Trust bits the existing certificate had before this attempt, so a
          // failed attempt can put them back instead of leaving new trust.
          const priorTrust = existing ? trustBits(existing) : 0;
          if (existing) {
            // Add TLS-server trust to whatever the CA already had (e.g.
            // e-mail trust for S/MIME), never replace it.
            certDb().setCertTrust(existing, Ci.nsIX509Cert.CA_CERT, priorTrust | Ci.nsIX509CertDB.TRUSTED_SSL);
          } else {
            certDb().addCertFromBase64(ca.getBase64DERString(), "C,,");
          }
          const second = await probe(host, port);
          if (second.ok) {
            // previousTrust tells the caller this certificate was already in
            // the profile, and which trust to put back if pairing later fails
            // or the Station is forgotten (restoreStationCaTrust).
            return alreadyPresent
              ? { ok: true, code: "trusted", previousTrust: priorTrust }
              : { ok: true, code: "trusted" };
          }
          if (!alreadyPresent) {
            const added = findCert(caSha256);
            if (added) certDb().deleteCertificate(added);
          } else {
            certDb().setCertTrust(existing, Ci.nsIX509Cert.CA_CERT, priorTrust);
          }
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
          if (!cert || !Number.isInteger(previousTrust) || (previousTrust & ~allowed) !== 0) return false;
          certDb().setCertTrust(cert, Ci.nsIX509Cert.CA_CERT, previousTrust);
          return true;
        },

        async removeStationCa(caSha256) {
          const cert = HEX64.test(caSha256) ? findCert(caSha256) : null;
          if (!cert) return false;
          certDb().deleteCertificate(cert);
          return true;
        }
      }
    };
  }
};
