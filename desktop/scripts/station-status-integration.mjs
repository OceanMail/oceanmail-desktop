// Opt-in cross-repository integration for the Station read-only link/radio
// status and evidence-trail routes. The caller supplies an already-built
// Station: OCEANMAIL_STATION_BINARY. Evidence comes from the daemon's own
// Postfix queue observer and from OCP spool files written here in the
// format oceanmail-ocp writes them; the only SQL is the Message-ID map row,
// which has no recorder on a current Station (as in the Station's own
// scripts/test-status-api.py). No radio, modem, Mercury or rigctld is
// involved. INTEGRATION evidence only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createLabAuthClient } from "../extension/station/station-client.js";

if (!process.env.OCEANMAIL_STATION_BINARY) {
  throw new Error("Set OCEANMAIL_STATION_BINARY to the built Station binary");
}
const binary = resolve(process.env.OCEANMAIL_STATION_BINARY);
const directory = await mkdtemp(join(tmpdir(), "oceanmail-client-status-"));
const db = join(directory, "station.db");
const tokens = { status: randomBytes(32).toString("hex"), evidence: randomBytes(32).toString("hex") };
const ocpState = join(directory, "ocp-state");
const MESSAGE_ID = "<desktop-status-integration@stationa.test>";
const SPOOL_ONLY_ID = "<desktop-spool-only@stationc.test>";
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
    OCEANMAIL_LAB_MODE: "1", OCEANMAIL_LAB_AUTH_FILE: authFile, OCEANMAIL_OCP_STATE_DIR: ocpState }, stdio: ["ignore", "pipe", "pipe"] });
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

  // No spool directory yet: no recorder, no attempts.
  assert.equal(link.transport_recorder_present, false);
  assert.deepEqual(await statusClient.linkAttempts({ remoteSystem: "stationb" }), []);

  // Wait for the daemon's own observer to record the job, then map its
  // Message-ID and write OCP spool records for it.
  for (let i = 0; i < 100; i++) {
    const history = await (await fetch(`${baseUrl}/api/v1/queues/outbound/history`,
      { headers: { Authorization: `Bearer ${tokens.status}` } })).json();
    if (history.jobs?.length) break;
    await delay(100);
  }
  const sql = new DatabaseSync(db);
  sql.exec("CREATE TABLE IF NOT EXISTS observed_message_identities (message_id TEXT PRIMARY KEY," +
    " observation_id TEXT UNIQUE, postfix_queue_id TEXT, observed_at_unix INTEGER)");
  sql.prepare("INSERT INTO observed_message_identities VALUES (?, ?, 'ABC123', ?)")
    .run(MESSAGE_ID, `${stationId}:postfix:ABC123:1700000000`, Math.floor(Date.now() / 1000));
  sql.close();
  await mkdir(ocpState);
  const jsonl = (...rows) => rows.map((r) => JSON.stringify(r) + "\n").join("");
  await writeFile(join(ocpState, "handed-to-postfix.jsonl"), jsonl(
    { fp: "ab12", sender: "carol@stationc.test", rcpts: ["alice@stationa.test"], evidence: "handed_to_postfix",
      message_id: MESSAGE_ID, ts: 1700000010.5 },
    { fp: "cd34", sender: "carol@stationc.test", rcpts: ["alice@stationa.test"], evidence: "handed_to_postfix",
      message_id: SPOOL_ONLY_ID, ts: 1700000200.0 }));
  await writeFile(join(ocpState, "custody-given.jsonl"), jsonl(
    { peer: "stationc", fp: "ab12", status: 0, ts: 1700000005.0 },
    { peer: "stationc", fp: "cd34", status: 0, message_id: "<elsewhere@stationc.test>", ts: 1700000190.0 }));
  await writeFile(join(ocpState, "custody-received.jsonl"), jsonl(
    { peer: "stationb", name: "q1", fp: "ab12", status: 0, message_id: MESSAGE_ID, ts: 1700000300.0 },
    { peer: "stationb", name: "q1", fp: "ab12", status: 2, message_id: MESSAGE_ID, ts: 1700000290.0 }));

  // Observed job: all nine steps, each filled only by its own record.
  const trail = await evidenceClient.messageEvidenceByMessageId(MESSAGE_ID);
  assert.equal(trail.source, "station-sqlite-evidence");
  assert.equal(trail.steps.length, 9);
  assert.deepEqual(trail.steps.filter((s) => s.recorded).map((s) => s.step),
    ["ocp_custody_given", "handed_to_postfix", "accepted_into_station_postfix", "ocp_custody_received_by_next_hop"]);
  assert.equal(trail.strongest_recorded_step, "ocp_custody_received_by_next_hop");
  const given = trail.steps.find((s) => s.step === "ocp_custody_given");
  assert.deepEqual(given.ocp_records.map((r) => r.joined_by), ["fingerprint"]);
  const received = trail.steps.find((s) => s.step === "ocp_custody_received_by_next_hop");
  assert.deepEqual(received.ocp_records.map((r) => [r.status, r.fills]).sort(), [[0, true], [2, false]]);
  for (const leak of ["alice@stationa.test", "bob@stationb.test", "carol@stationc.test", "ab12"]) {
    assert.equal(JSON.stringify(trail).includes(leak), false, `${leak} dropped client-side`);
  }

  // No observation for this Message-ID: vessel-wide spool-only trail. The
  // custody record shares the fingerprint but names another Message-ID.
  const spool = await evidenceClient.messageEvidenceByMessageId(SPOOL_ONLY_ID);
  assert.equal(spool.source, "ocp-spool-only");
  assert.equal(spool.observation_id, null);
  assert.deepEqual(spool.steps.map((s) => [s.step, s.recorded]),
    [["ocp_custody_given", false], ["handed_to_postfix", true], ["ocp_custody_received_by_next_hop", false]]);
  assert.deepEqual(spool.steps[0].ocp_records.map((r) => r.message_id_conflict), [true]);
  assert.equal(JSON.stringify(spool).includes("<elsewhere@stationc.test>"), false);

  assert.equal((await statusClient.link()).transport_recorder_present, true);
  assert.deepEqual(await statusClient.linkAttempts({ remoteSystem: "stationb" }), []);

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
