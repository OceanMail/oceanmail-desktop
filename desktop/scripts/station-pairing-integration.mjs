#!/usr/bin/env node
// INTEGRATION harness: Desktop's ADR-013 pairing client
// (extension/station/device-pairing.js) against a real, built Station over
// its real TLS LAN listener, bound to 127.0.0.1 (no vessel network, no radio,
// no Thunderbird).
//
//   OCEANMAIL_STATION_BINARY=.../oceanmail-station \
//   OCEANMAIL_DEVICE_PAIRING_BINARY=.../oceanmail-device-pairing \
//   node scripts/station-pairing-integration.mjs
//
// Covers: the console pairing code carries the CA fingerprint; the Station
// presents that CA in its TLS chain (what the Thunderbird CA-trust bridge
// relies on); the code exchange (station #782) with the real Station: a wrong
// code and another CA refused, the real code pairs; a new device
// waits for approval and can read nothing but its own access request, which
// it can change; console approval gives exactly what the admin named; a
// refused and a withdrawn device can't log in; device-key login; Station
// restart forces a transparent re-login; console revocation takes effect
// immediately.
//
// OCEANMAIL_LAB_STATION=1 runs the same checks against scripts/lab-station.mjs,
// the Node stand-in that the Windows check uses because the Station does not
// build there (#367). Linux runs both, so the stand-in answers as the Station.
//
// Node's fetch trusts the Station CA through NODE_EXTRA_CA_CERTS, which only
// applies at process start, so the parent creates the CA and re-runs this
// file as a child with that variable set.

import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "node:tls";
import { fileURLToPath } from "node:url";

const lab = process.env.OCEANMAIL_LAB_STATION === "1";
const labStation = fileURLToPath(new URL("./lab-station.mjs", import.meta.url));
const stationBinary = lab ? process.execPath : resolve(process.env.OCEANMAIL_STATION_BINARY || "");
const stationArgs = lab ? [labStation] : [];
const pairingBinary = lab ? process.execPath : resolve(process.env.OCEANMAIL_DEVICE_PAIRING_BINARY || "");
const pairingArgs = lab ? [labStation, "console"] : [];
if (!lab && (!process.env.OCEANMAIL_STATION_BINARY || !process.env.OCEANMAIL_DEVICE_PAIRING_BINARY)) {
  throw new Error("Set OCEANMAIL_STATION_BINARY and OCEANMAIL_DEVICE_PAIRING_BINARY, or OCEANMAIL_LAB_STATION=1");
}
// Windows needs these for sockets and temporary files in a child.
const WINDOWS_ENV = ["SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PATHEXT", "ComSpec"];
const systemEnv = () => Object.fromEntries(WINDOWS_ENV.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  return port;
}

function startStation(root, tlsPort) {
  return freePort().then((httpPort) => {
    const child = spawn(stationBinary, stationArgs, {
      env: { ...systemEnv(), PATH: process.env.PATH, HOME: process.env.HOME,
        OCEANMAIL_BIND: `127.0.0.1:${httpPort}`,
        OCEANMAIL_LAN_TLS_BIND: `127.0.0.1:${tlsPort}`,
        OCEANMAIL_TLS_SANS: "127.0.0.1",
        OCEANMAIL_STATE_DB: join(root, "station.db"),
        OCEANMAIL_POSTQUEUE: join(root, "postqueue") },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let log = "";
    child.stdout.on("data", (d) => { log += d; });
    child.stderr.on("data", (d) => { log += d; });
    child.log = () => log;
    return child;
  });
}

async function waitForTls(port, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`Station exited early:\n${child.log()}`);
    const up = await new Promise((done) => {
      const socket = connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => {
        socket.end(); done(true);
      });
      socket.on("error", () => done(false));
    });
    if (up) return;
    await delay(100);
  }
  throw new Error(`Station TLS listener never came up:\n${child.log()}`);
}

async function stop(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await once(child, "exit");
}

function pairingConsole(root, ...args) {
  return execFileSync(pairingBinary, [...pairingArgs, ...args, "--state-db", join(root, "station.db")], { encoding: "utf8" });
}

function pairingCode(root) {
  return JSON.parse(pairingConsole(root, "start"));
}

if (process.env.OCEANMAIL_PAIRING_CHILD !== "1") {
  // Parent: create the Station CA, then run the checks in a child that
  // trusts it.
  const root = await mkdtemp(join(tmpdir(), "oceanmail-pairing-"));
  await writeFile(join(root, "postqueue"), "#!/bin/sh\nexit 0\n");
  await chmod(join(root, "postqueue"), 0o700);
  const tlsPort = await freePort();
  const station = await startStation(root, tlsPort);
  try {
    await waitForTls(tlsPort, station);
  } finally {
    await stop(station);
  }
  const caPath = join(root, "tls", "ca.pem");
  assert.ok(existsSync(caPath), "Station created tls/ca.pem");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, OCEANMAIL_PAIRING_CHILD: "1", OCEANMAIL_PAIRING_ROOT: root,
      OCEANMAIL_PAIRING_TLS_PORT: String(tlsPort), NODE_EXTRA_CA_CERTS: caPath },
    stdio: "inherit"
  });
  const [code] = await once(child, "exit");
  await rm(root, { recursive: true, force: true });
  process.exit(code ?? 1);
}

// Child: the actual checks.
const { createDeviceClient, generateDeviceKeyPair, keyFingerprint, pairDevice, tokenMessage } =
  await import("../extension/station/device-pairing.js");
const root = process.env.OCEANMAIL_PAIRING_ROOT;
const tlsPort = Number(process.env.OCEANMAIL_PAIRING_TLS_PORT);
const origin = `https://127.0.0.1:${tlsPort}`;
const pass = (msg) => console.log(`PASS ${msg}`);

let station = await startStation(root, tlsPort);
try {
  await waitForTls(tlsPort, station);
  const caDer = new X509Certificate(await readFile(join(root, "tls", "ca.pem"))).raw;
  const caSha256 = createHash("sha256").update(caDer).digest("hex");

  const firstCode = pairingCode(root);
  assert.equal(firstCode.ca_sha256, caSha256);
  pass("console pairing code carries the SHA-256 of the Station CA");

  const presented = await new Promise((done, fail) => {
    const socket = connect({ host: "127.0.0.1", port: tlsPort, rejectUnauthorized: false }, () => {
      const fingerprints = [];
      let cert = socket.getPeerCertificate(true);
      const seen = new Set();
      while (cert && cert.raw && !seen.has(cert.fingerprint256)) {
        seen.add(cert.fingerprint256);
        fingerprints.push(createHash("sha256").update(cert.raw).digest("hex"));
        cert = cert.issuerCertificate;
      }
      socket.end();
      done(fingerprints);
    });
    socket.on("error", fail);
  });
  assert.ok(presented.includes(caSha256), "Station presents its CA in the TLS chain");
  pass("Station presents the pinned CA in its TLS chain (what the CA-trust bridge selects)");

  const keyPair = await generateDeviceKeyPair();
  // An unknown slot, a right slot with the rest wrong, and a relay whose CA is
  // not the Station's. The code then still pairs the right device.
  const wrongEnd = firstCode.code.slice(0, -1) + (firstCode.code.endsWith("0") ? "1" : "0");
  const wrongSlot = (firstCode.code.startsWith("0") ? "1" : "0") + firstCode.code.slice(1);
  for (const [code, ca] of [[wrongSlot, caSha256], [wrongEnd, caSha256], [firstCode.code, "cd".repeat(32)]]) {
    await assert.rejects(pairDevice({ origin, code, label: "Integration laptop", caSha256: ca, keyPair }),
      { code: "pairing_rejected" });
  }
  pass("a wrong code, and a device that saw another CA, are refused as pairing_rejected");

  async function pairNew(code, label, keys) {
    const device = await pairDevice({ origin, code, label, caSha256, keyPair: keys });
    assert.deepEqual([...device.permissions], []);
    return { deviceId: device.deviceId, stationId: device.stationId, label: device.label, client: createDeviceClient({ origin, stationId: device.stationId,
      deviceId: device.deviceId, privateKey: keys.privateKey }) };
  }

  const { deviceId, stationId, client } = await pairNew(firstCode.code, "Nav laptop", keyPair);
  await assert.rejects(client.link(), { code: "waiting_for_approval" });
  await assert.rejects(client.context(), { code: "waiting_for_approval" });
  await assert.rejects(pairDevice({ origin, code: firstCode.code, label: "Again", caSha256, keyPair: await generateDeviceKeyPair() }),
    { code: "pairing_rejected" });
  pass("paired and waiting: every read refused as waiting_for_approval; code is single use");

  const shown = JSON.parse(pairingConsole(root, "waiting"));
  assert.equal(shown.find((d) => d.device_id === deviceId)?.key_fingerprint, await keyFingerprint(keyPair.publicKey));
  pass("the admin's list shows the key fingerprint that this computer shows");

  const first = await client.accessRequest();
  assert.deepEqual([...first.requested], []);
  assert.ok(first.removedAtUnix > Date.now() / 1000);
  assert.deepEqual([...(await client.requestAccess(["station_status_read", "outbound_evidence_read"])).requested].sort(),
    ["outbound_evidence_read", "station_status_read"]);
  await client.requestAccess(["station_status_read"]);
  assert.deepEqual([...(await client.accessRequest()).requested], ["station_status_read"]);
  await assert.rejects(client.link(), { code: "waiting_for_approval" });
  pass("access request sent, changed and read back; asking grants nothing");

  pairingConsole(root, "approve", "--device-id", deviceId, "--permission", "station_status_read");
  assert.equal(await client.accessRequest(), null);
  assert.equal(await client.requestAccess(["outbound_evidence_read"]), null);
  assert.equal(await client.withdrawPairing(), false);
  const link = await client.link();
  assert.ok(link && typeof link === "object");
  // /api/v1/auth/context needs auth_context_read, which the admin left out.
  await assert.rejects(client.context(), { code: "forbidden" });
  pass("approved from the console: link status read, the permission left out is refused (403)");

  // A token needs the paired key's own signature over the challenge: one
  // signed by another key is refused (#384 review).
  const devicePath = `${origin}/api/v1/devices/${encodeURIComponent(deviceId)}`;
  const { challenge } = await (await fetch(`${devicePath}/challenge`, { method: "POST" })).json();
  const otherKey = (await generateDeviceKeyPair()).privateKey;
  const forged = Buffer.from(await crypto.subtle.sign({ name: "Ed25519" }, otherKey,
    tokenMessage(stationId, deviceId, Buffer.from(challenge, "hex")))).toString("hex");
  const refusedToken = await fetch(`${devicePath}/token`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challenge, signature: forged }) });
  assert.equal(refusedToken.status, 401);
  pass("a challenge signed by another key gets no token");

  const refused = await pairNew(pairingCode(root).code, "Refused laptop", await generateDeviceKeyPair());
  await refused.client.accessRequest();
  pairingConsole(root, "refuse", "--device-id", refused.deviceId);
  await assert.rejects(refused.client.accessRequest(), { code: "unauthorized" });
  pass("a refused device can no longer log in");

  const withdrawn = await pairNew(pairingCode(root).code, "Withdrawn laptop", await generateDeviceKeyPair());
  assert.equal(await withdrawn.client.withdrawPairing(), true);
  await assert.rejects(withdrawn.client.accessRequest(), { code: "unauthorized" });
  pass("a waiting device withdraws; the Station forgets it");

  // #383: the Station pairs, and its answer to pair/finish is lost on the
  // way. The same code with the same key resumes that pairing, as the
  // pairing service's retry does; any other key is still refused.
  const lostCode = pairingCode(root).code;
  const lostKeys = await generateDeviceKeyPair();
  const losesFinish = async (url, init) => {
    const answer = await fetch(url, init);
    if (!new URL(url).pathname.endsWith("/pair/finish")) return answer;
    await answer.arrayBuffer();
    throw new TypeError("the answer was lost");
  };
  await assert.rejects(pairDevice({ origin, code: lostCode, label: "Lost laptop", caSha256, keyPair: lostKeys,
    fetchImpl: losesFinish }), { code: "connection_failed" });
  const lostWaiting = JSON.parse(pairingConsole(root, "waiting")).filter((d) => d.label === "Lost laptop");
  assert.equal(lostWaiting.length, 1);
  const resumed = await pairNew(lostCode, "Renamed laptop", lostKeys);
  assert.equal(resumed.deviceId, lostWaiting[0].device_id);
  assert.equal(resumed.label, "Lost laptop");
  await assert.rejects(pairDevice({ origin, code: lostCode, label: "Lost laptop", caSha256,
    keyPair: await generateDeviceKeyPair() }), { code: "pairing_rejected" });
  assert.equal(await resumed.client.withdrawPairing(), true);
  pass("a lost pair/finish answer: the same code and key resume the same device under its first name, another key is refused");

  const firstLog = station.log();
  await stop(station);
  station = await startStation(root, tlsPort);
  await waitForTls(tlsPort, station);
  await client.link();
  pass("Station restart dropped tokens; client re-proved possession transparently");

  pairingConsole(root, "revoke", "--device-id", deviceId);
  await assert.rejects(client.link(), { code: "unauthorized" });
  pass("console revocation takes effect on the next request");

  const log = firstLog + station.log();
  assert.ok(!log.includes(firstCode.code.replace("-", "")) && !log.includes(firstCode.code),
    "pairing code not in Station log");
  pass("pairing code never appears in the Station log");
} finally {
  await stop(station);
}
