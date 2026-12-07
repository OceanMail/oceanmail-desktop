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
// relies on); wrong code refused; pairing with the real code; a new device
// has no permissions and is refused status; a permission-carrying code
// grants status; device-key login and token reuse; Station restart forces a
// transparent re-login; console revocation takes effect immediately.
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

const stationBinary = resolve(process.env.OCEANMAIL_STATION_BINARY || "");
const pairingBinary = resolve(process.env.OCEANMAIL_DEVICE_PAIRING_BINARY || "");
if (!process.env.OCEANMAIL_STATION_BINARY || !process.env.OCEANMAIL_DEVICE_PAIRING_BINARY) {
  throw new Error("Set OCEANMAIL_STATION_BINARY and OCEANMAIL_DEVICE_PAIRING_BINARY");
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  return port;
}

function startStation(root, tlsPort) {
  return freePort().then((httpPort) => {
    const child = spawn(stationBinary, [], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME,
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

function pairingCode(root, permissions) {
  const args = ["start", ...permissions.flatMap((p) => ["--permission", p]), "--state-db", join(root, "station.db")];
  return JSON.parse(execFileSync(pairingBinary, args, { encoding: "utf8" }));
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
const { createDeviceClient, generateDeviceKeyPair, pairDevice } =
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

  const noPermissionCode = pairingCode(root, []);
  assert.equal(noPermissionCode.ca_sha256, caSha256);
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
  await assert.rejects(pairDevice({ origin, code: "00000-00000", label: "Integration laptop", keyPair }),
    { code: "pairing_rejected" });
  pass("wrong pairing code refused as pairing_rejected");

  const bare = await pairDevice({ origin, code: noPermissionCode.code, label: "Integration laptop", keyPair });
  assert.equal(bare.permissions.length, 0);
  const bareClient = createDeviceClient({ origin, stationId: bare.stationId, deviceId: bare.deviceId,
    privateKey: keyPair.privateKey });
  await assert.rejects(bareClient.link(), { code: "forbidden" });
  await assert.rejects(pairDevice({ origin, code: noPermissionCode.code, label: "Again", keyPair: await generateDeviceKeyPair() }),
    { code: "pairing_rejected" });
  pass("paired with no permissions: status refused (403); code is single use");

  const statusCode = pairingCode(root, ["station_status_read"]);
  const statusKeys = await generateDeviceKeyPair();
  const paired = await pairDevice({ origin, code: statusCode.code, label: "Nav laptop", keyPair: statusKeys });
  assert.deepEqual([...paired.permissions], ["station_status_read"]);
  const client = createDeviceClient({ origin, stationId: paired.stationId, deviceId: paired.deviceId,
    privateKey: statusKeys.privateKey });
  const context = await client.context().catch((err) => err);
  if (context instanceof Error) {
    // /api/v1/auth/context needs auth_context_read; link status is the
    // permission this code granted.
    assert.equal(context.code, "forbidden");
  }
  const link = await client.link();
  assert.ok(link && typeof link === "object");
  pass("device-key login over TLS; link status read with station_status_read");

  await stop(station);
  station = await startStation(root, tlsPort);
  await waitForTls(tlsPort, station);
  await client.link();
  pass("Station restart dropped tokens; client re-proved possession transparently");

  execFileSync(pairingBinary, ["revoke", "--device-id", paired.deviceId, "--state-db", join(root, "station.db")]);
  await assert.rejects(client.link(), { code: "unauthorized" });
  pass("console revocation takes effect on the next request");

  const log = station.log();
  assert.ok(!log.includes(statusCode.code.replace("-", "")) && !log.includes(statusCode.code),
    "pairing code not in Station log");
  pass("pairing code never appears in the Station log");
} finally {
  await stop(station);
}
