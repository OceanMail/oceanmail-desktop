// Opt-in cross-repository integration for the Station read-only link/radio
// status and evidence-trail routes. The caller supplies an already-built
// Station: OCEANMAIL_STATION_BINARY, with the oceanmail-uucp-evidence and
// oceanmail-returned-receipt-evidence recorder binaries in the same directory.
// No radio, modem or rigctld is involved. INTEGRATION evidence only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createLabAuthClient } from "../extension/station/station-client.js";

if (!process.env.OCEANMAIL_STATION_BINARY) {
  throw new Error("Set OCEANMAIL_STATION_BINARY to the built Station binary");
}
const binary = resolve(process.env.OCEANMAIL_STATION_BINARY);
const binDir = dirname(binary);
const directory = await mkdtemp(join(tmpdir(), "oceanmail-client-status-"));
const db = join(directory, "station.db");
const tokens = { status: randomBytes(32).toString("hex"), evidence: randomBytes(32).toString("hex") };
const MESSAGE_ID = "<desktop-status-integration@stationa.test>";
let child;
let exited;
let logs = "";

try {
  const expires = Math.floor(Date.now() / 1000) + 300;
  const authFile = join(directory, "auth.json");
  await writeFile(authFile, JSON.stringify({ laboratory_only: true, credentials: [
    { token: tokens.status, user_id: "user-status", role: "operator", permissions: ["station_status_read"],
      device_id: "device-status", device_trusted: true, account_grants: [], expires_at_unix: expires },
    { token: tokens.evidence, user_id: "user-evidence", role: "operator",
      permissions: ["auth_context_read", "outbound_evidence_read"],
      device_id: "device-evidence", device_trusted: true, account_grants: [], expires_at_unix: expires }
  ] }), { mode: 0o600 });
  const queue = join(directory, "queue.jsonl");
  await writeFile(queue, JSON.stringify({ queue_name: "deferred", queue_id: "ABC123", arrival_time: 1700000000,
    message_size: 600, sender: "alice@stationa.test", recipients: [{ address: "bob@stationb.test" }] }) + "\n");
  const postqueue = join(directory, "postqueue");
  await writeFile(postqueue, `#!/bin/sh\ncat '${queue}'\n`, { mode: 0o700 });
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  const baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(binary, [], { env: { ...process.env, OCEANMAIL_BIND: `127.0.0.1:${port}`,
    OCEANMAIL_STATE_DB: db, OCEANMAIL_POSTQUEUE: postqueue, OCEANMAIL_QUEUE_POLL_SECONDS: "1",
    OCEANMAIL_LAB_AUTH_FILE: authFile }, stdio: ["ignore", "pipe", "pipe"] });
  exited = once(child, "exit");
  exited.catch(() => {});
  child.stdout.on("data", (d) => { logs += d; });
  child.stderr.on("data", (d) => { logs += d; });
  let stationId;
  for (let i = 0; i < 200 && !stationId; i++) {
    try { stationId = (await (await fetch(`${baseUrl}/api/v1/health`)).json()).station_id; } catch { await delay(50); }
  }
  assert.ok(stationId, "Station did not become ready");
  const statusClient = createLabAuthClient({ laboratoryOnly: true, baseUrl, token: tokens.status,
    stationId, userId: "user-status", deviceId: "device-status" });
  const evidenceClient = createLabAuthClient({ laboratoryOnly: true, baseUrl, token: tokens.evidence,
    stationId, userId: "user-evidence", deviceId: "device-evidence" });

  // Vessel-wide permission round-trips through the context validator.
  assert.deepEqual((await evidenceClient.context()).permissions, ["auth_context_read", "outbound_evidence_read"]);

  const link = await statusClient.link();
  assert.equal(link.radio.observer, "not_configured");
  assert.equal(link.radio.last_snapshot, null);
  await assert.rejects(evidenceClient.link(), { code: "forbidden" });
  await assert.rejects(statusClient.messageEvidenceByMessageId(MESSAGE_ID), { code: "forbidden" });
  await assert.rejects(evidenceClient.messageEvidenceByMessageId(MESSAGE_ID), { code: "not_found" });

  // Wait for the daemon's own observer to record the job, then record the
  // Message-ID map and a UUCP job with the real recorder binaries.
  for (let i = 0; i < 100; i++) {
    const history = await (await fetch(`${baseUrl}/api/v1/queues/outbound/history`)).json();
    if (history.jobs.length) break;
    await delay(100);
  }
  const record = (name, ...args) => execFileSync(join(binDir, name), [...args, "--state-db", db]);
  record("oceanmail-returned-receipt-evidence", "message-record", "--postfix-queue-id", "ABC123", "--message-id", MESSAGE_ID);
  record("oceanmail-uucp-evidence", "record", "--postfix-queue-id", "ABC123", "--remote-system", "stationb",
    "--uucp-job-id", "J0001", "--command", "rmail", "--queued-bytes", "600");
  record("oceanmail-uucp-evidence", "attempt-start", "--attempt-id", "A1", "--remote-system", "stationb",
    "--adapter", "hermes-mercury");

  const trail = await evidenceClient.messageEvidenceByMessageId(MESSAGE_ID);
  assert.deepEqual(trail.steps.filter((s) => s.recorded).map((s) => s.step),
    ["accepted_into_station_postfix", "uucp_job_created"]);
  assert.equal(JSON.stringify(trail).includes("alice@stationa.test"), false, "addresses dropped client-side");

  const attempts = await statusClient.linkAttempts({ remoteSystem: "stationb" });
  assert.deepEqual(attempts.map((a) => [a.attempt_id, a.recorded_state]), [["A1", "no_finish_recorded"]]);
  assert.equal((await statusClient.link()).remote_systems[0].attempts_without_finish, 1);

  child.kill("SIGINT");
  await exited;
  for (const name of await readdir(directory)) {
    if (name === "auth.json") continue;
    const data = await readFile(join(directory, name)).catch(() => Buffer.alloc(0));
    for (const token of Object.values(tokens)) assert.equal(data.includes(token), false, "secret leaked");
  }
  assert.equal(Object.values(tokens).some((t) => logs.includes(t)), false, "secret leaked to logs");
  console.log("Station status/evidence integration: PASS");
} finally {
  if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await rm(directory, { recursive: true, force: true });
}
