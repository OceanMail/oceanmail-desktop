#!/usr/bin/env python3
"""LIVE-engine check of experiment/station-trust.js inside the pinned Thunderbird.

Runs the real Experiment source in a system-principal sandbox of a real,
headless pinned Thunderbird ESR (driven over Marionette), against a real
Station TLS listener on 127.0.0.1. This exercises the actual Gecko channel,
securityInfo chain and NSS certificate store code paths the Experiment uses.
It does not load the extension or click the UI.

Env: OCEANMAIL_STATION_BINARY, OCEANMAIL_DEVICE_PAIRING_BINARY,
     OCEANMAIL_THUNDERBIRD_BIN. Needs `pip install marionette_driver`.
"""
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from marionette_driver.marionette import Marionette

HERE = Path(__file__).resolve().parent
SOURCE = (HERE.parent / "extension" / "experiment" / "station-trust.js").read_text()


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_tls(port, proc):
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    for _ in range(200):
        if proc.poll() is not None:
            raise SystemExit("Station exited early")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=1) as raw:
                with ctx.wrap_socket(raw):
                    return
        except OSError:
            time.sleep(0.1)
    raise SystemExit("Station TLS listener never came up")


def wait_port(port, proc):
    for _ in range(600):
        if proc.poll() is not None:
            raise SystemExit("Thunderbird exited early")
        try:
            socket.create_connection(("127.0.0.1", port), timeout=1).close()
            return
        except OSError:
            time.sleep(0.2)
    raise SystemExit("Marionette never came up")


SCRIPT = r"""
const [src, host, port, fp, wrongFp, resolve] = arguments;
(async () => {
  const sb = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(),
    { sandboxName: "oceanmail-station-trust-live" });
  sb.Cc = Cc; sb.Ci = Ci; sb.ChromeUtils = ChromeUtils;
  Cu.evalInSandbox("var ExtensionAPI = class {};", sb);
  Cu.evalInSandbox(src + "\nthis.api = new oceanmailStationTrust().getAPI().oceanmailStationTrust;", sb);
  const api = sb.api;
  const out = {};
  const plain = (r) => JSON.parse(JSON.stringify(r));
  const step = async (name, fn) => {
    try { out[name] = await fn(); } catch (e) { out[name] = { error: String(e) }; }
  };
  // Diagnostics only (not a check): what a bare channel sees, so an engine
  // change shows up as data in the log instead of a bare connection_failed.
  await step("diag", async () => await new Promise((done) => {
    const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
    const ch = NetUtil.newChannel({ uri: `https://${host}:${port}/api/v1/health`, loadUsingSystemPrincipal: true });
    ch.loadFlags |= Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING | Ci.nsIRequest.LOAD_ANONYMOUS;
    ch.asyncOpen({
      QueryInterface: ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"]),
      onStartRequest() {},
      onDataAvailable(r, st, o, c) { NetUtil.readInputStreamToString(st, c); },
      onStopRequest(r, status) {
        const d = { status: "0x" + (status >>> 0).toString(16) };
        let si = null;
        try { si = ch.securityInfo; d.securityInfo = si ? String(si) : null; } catch (e) { d.securityInfoError = String(e); }
        for (const k of ["failedCertChain", "handshakeCertificates", "succeededCertChain"]) {
          try { const c = si && si[k]; d[k] = Array.isArray(c) ? c.length : String(c); } catch (e) { d[k] = "error: " + e; }
        }
        try { d.errorCodeString = si && si.errorCodeString; } catch (e) { d.errorCodeString = "error: " + e; }
        try { d.serverCert = !!(si && si.serverCert); } catch (e) { d.serverCert = "error: " + e; }
        done(d);
      }
    });
  }));
  await step("wrong", async () => plain(await api.trustStationCa(host, port, wrongFp)));
  await step("trustedBefore", async () => await api.isStationCaTrusted(fp));
  await step("trust", async () => plain(await api.trustStationCa(host, port, fp)));
  await step("trustedAfter", async () => await api.isStationCaTrusted(fp));
  await step("pendingAfterTrust", async () => plain(await api.pendingStationCaChanges()));
  await step("released", async () => await api.releaseStationCaChange(fp));
  await step("pendingAfterRelease", async () => plain(await api.pendingStationCaChanges()));
  await step("again", async () => plain(await api.trustStationCa(host, port, fp)));
  await step("nameMismatch", async () => plain(await api.trustStationCa("localhost", port, fp)));
  await step("removed", async () => await api.removeStationCa(fp));
  await step("trustedAfterRemove", async () => await api.isStationCaTrusted(fp));
  await step("pendingAfterRemove", async () => plain(await api.pendingStationCaChanges()));
  return out;
})().then((r) => resolve(JSON.stringify(r)), (e) => resolve(JSON.stringify({ error: String(e), stack: e && e.stack })));
"""


def main():
    station_bin = os.environ["OCEANMAIL_STATION_BINARY"]
    pairing_bin = os.environ["OCEANMAIL_DEVICE_PAIRING_BINARY"]
    tb_bin = os.environ["OCEANMAIL_THUNDERBIRD_BIN"]
    root = Path(tempfile.mkdtemp(prefix="oceanmail-trust-live-"))
    (root / "postqueue").write_text("#!/bin/sh\nexit 0\n")
    (root / "postqueue").chmod(0o700)
    tls_port, http_port, mn_port = free_port(), free_port(), free_port()
    station = subprocess.Popen([station_bin], env={
        "PATH": os.environ["PATH"], "HOME": os.environ["HOME"],
        "OCEANMAIL_BIND": f"127.0.0.1:{http_port}",
        "OCEANMAIL_LAN_TLS_BIND": f"127.0.0.1:{tls_port}",
        "OCEANMAIL_TLS_SANS": "127.0.0.1",
        "OCEANMAIL_STATE_DB": str(root / "station.db"),
        "OCEANMAIL_POSTQUEUE": str(root / "postqueue"),
    }, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tb = None
    try:
        wait_tls(tls_port, station)
        code = json.loads(subprocess.check_output(
            [pairing_bin, "start", "--state-db", str(root / "station.db")], text=True))
        fp = code["ca_sha256"]
        profile = root / "profile"
        profile.mkdir()
        (profile / "user.js").write_text(
            f'user_pref("marionette.port", {mn_port});\n'
            'user_pref("mail.accounthub.enabled", false);\n'
            'user_pref("mail.provider.suppress_dialog_on_startup", true);\n'
            'user_pref("mail.shell.checkDefaultClient", false);\n')
        tb = subprocess.Popen([tb_bin, "--headless", "--marionette", "-remote-allow-system-access", "-no-remote", "-profile", str(profile)],
                              env={**os.environ, "MOZ_CRASHREPORTER_DISABLE": "1"},
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        wait_port(mn_port, tb)
        client = Marionette(host="127.0.0.1", port=mn_port)
        client.start_session()
        client.set_context(client.CONTEXT_CHROME)
        raw = client.execute_async_script(SCRIPT, script_args=[SOURCE, "127.0.0.1", tls_port, fp, "0" * 64],
                                          script_timeout=60000)
        result = json.loads(raw)
        print(json.dumps(result, indent=2))
        client.delete_session()
        checks = [
            ("wrong fingerprint refused, nothing trusted", result.get("wrong", {}).get("code") == "ca_mismatch"),
            ("CA not trusted before", result.get("trustedBefore") is False),
            ("matching CA trusted and fresh connection verifies", result.get("trust") == {"ok": True, "code": "trusted"}),
            ("isStationCaTrusted true after", result.get("trustedAfter") is True),
            ("second call reports already_trusted", result.get("again", {}).get("code") == "already_trusted"),
            ("name not in Station SANs is not accepted",
             result.get("nameMismatch", {}).get("ok") is False),
            ("trust change journaled until released",
             result.get("pendingAfterTrust") == [{"caSha256": fp}] and result.get("released") is True
             and result.get("pendingAfterRelease") == [] and result.get("pendingAfterRemove") == []),
            ("removeStationCa removes it", result.get("removed") is True and result.get("trustedAfterRemove") is False),
        ]
        failed = False
        for name, ok in checks:
            print(f"{'PASS' if ok else 'FAIL'} {name}")
            failed |= not ok
        assert (profile / "cert9.db").exists(), "trust lives in the profile's own cert9.db"
        print("PASS trust store is the profile's own cert9.db")
        sys.exit(1 if failed else 0)
    finally:
        if tb and tb.poll() is None:
            tb.kill()
        station.terminate()


if __name__ == "__main__":
    main()
