import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createDeviceClient, generateDeviceKeyPair, keyFingerprint, normalizeCaFingerprint, normalizePairingCode,
  pairDevice, parseStationAddress, parseStoredPairing, publicKeyHex, tokenMessage
} from "./device-pairing.js";
import { fakePairingStation } from "./test-support/fake-pairing-station.js";
import { rawQueueSummary } from "../space/fixtures/link-status-bar-fixtures.js";

// STATIC / UNIT only. A fake Station speaks the documented routes
// (oceanmail-station docs/DEVICE_PAIRING.md) and verifies real Ed25519
// signatures with WebCrypto; no network, TLS or Thunderbird involved.

const subtle = globalThis.crypto.subtle;
const ORIGIN = "https://192.168.4.1:8443";
const FP = "ab".repeat(32);

function fakeStation({ stationId = "station-1", tokenSeconds = 3600, now = () => 1000, caSha256 = FP, paired = {} } = {}) {
  const state = { devices: new Map(), challenges: new Map(), tokens: new Map(), calls: [], nextDevice: 1 };
  const reply = (status, value) => ({ status, ok: status >= 200 && status < 300, json: async () => value });
  const pairing = fakePairingStation({ code: "7K3QZ9MXR2", caSha256, onPaired: (publicKey) => {
    const deviceId = `dev-${state.nextDevice++}`;
    state.devices.set(deviceId, subtle.importKey("raw", Buffer.from(publicKey, "hex"), { name: "Ed25519" }, true, ["verify"]));
    return { device_id: deviceId, station_id: stationId, permissions: [] };
  } });
  async function fetchImpl(url, init) {
    const { pathname, searchParams } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    state.calls.push({ method: init.method, pathname, body, auth: init.headers.Authorization });
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    const pairStep = init.method === "POST" && pairing(pathname, body);
    if (pairStep) return reply(pairStep.status, { ...pairStep.value, ...paired });
    const m = pathname.match(/^\/api\/v1\/devices\/([^/]+)\/(challenge|token)$/);
    if (m && m[2] === "challenge") {
      if (!state.devices.has(m[1])) return reply(401, { error: "unauthorized" });
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const challengeHex = Buffer.from(challenge).toString("hex");
      state.challenges.set(challengeHex, m[1]);
      return reply(200, { challenge: challengeHex, expires_at_unix: now() + 60 });
    }
    if (m && m[2] === "token") {
      if (state.challenges.get(body.challenge) !== m[1]) return reply(401, { error: "unauthorized" });
      state.challenges.delete(body.challenge);
      const ok = await subtle.verify({ name: "Ed25519" }, await state.devices.get(m[1]),
        Buffer.from(body.signature, "hex"),
        tokenMessage(stationId, m[1], Buffer.from(body.challenge, "hex")));
      if (!ok) return reply(401, { error: "unauthorized" });
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
      state.tokens.set(token, m[1]);
      return reply(200, { access_token: token, token_type: "Bearer", expires_at_unix: now() + tokenSeconds });
    }
    const bearer = (init.headers.Authorization || "").replace(/^Bearer /, "");
    const deviceId = state.tokens.get(bearer);
    if (!deviceId) return reply(401, { error: "unauthorized" });
    if (pathname === "/api/v1/pairing/request" || state.waiting) {
      if (!state.waiting || pathname !== "/api/v1/pairing/request") return reply(401, { error: "unauthorized" });
      if (init.method === "DELETE") {
        state.devices.delete(deviceId);
        state.tokens.clear();
        return reply(200, { device_id: deviceId, withdrawn: true });
      }
      if (init.method === "PUT") state.waiting = { requested: body.permissions };
      return reply(200, { device_id: deviceId, label: "x", state: "waiting_for_approval",
        requested_permissions: state.waiting.requested, removed_at_unix: 605800, ...state.waitingReply });
    }
    if (pathname === "/api/v1/auth/context") {
      return reply(200, {
        authentication: "device_key_token", station_id: stationId, device_id: deviceId,
        user_id: `device:${deviceId}`, role: "device", device_trusted: true,
        permissions: ["station_status_read", "future_permission"], account_grants: [],
        expires_at_unix: now() + tokenSeconds
      });
    }
    if (state.accountReply && /^\/api\/v1\/(devices\/self\/accounts|accounts\/[^/]+\/approvals)/.test(pathname)) {
      return reply(...state.accountReply({ method: init.method, pathname, body, state: searchParams.get("state") }));
    }
    const sentPath = pathname.match(/^\/api\/v1\/accounts\/([^/]+)\/sent$/);
    if (sentPath) {
      const accountId = decodeURIComponent(sentPath[1]);
      if (state.sentReply) return reply(...state.sentReply(accountId, searchParams));
      if (accountId !== "alice@ship.test") return reply(403, { error: "forbidden" });
      return reply(200, {
        source: "station-sqlite-evidence", account_id: accountId,
        binding_source: "postfix-policy-end-of-message",
        messages: [{
          observation_id: "station-a:postfix:ABC123:1700000000", message_id: "<m@a.test>",
          strongest_recorded_step: "left_postfix_queue", currently_present_in_postfix: false,
          sender: "alice@ship.test", recipients: [{ address: "x@example.test" }]
        }],
        note: "Only messages Postfix reported as submitted by this account."
      });
    }
    if (pathname === "/api/v1/link/outbound-queue/summary") {
      return state.queueReply ? reply(...state.queueReply) : reply(200, rawQueueSummary(3));
    }
    if (pathname === "/api/v1/messages/evidence") {
      return reply(404, { error: "not_found", id: searchParams.get("message_id") });
    }
    return reply(404, { error: "not_found" });
  }
  return { state, fetchImpl };
}

async function pairedClient(options = {}) {
  const station = fakeStation(options);
  const keyPair = await generateDeviceKeyPair();
  const paired = await pairDevice({ origin: ORIGIN, code: "7k3qz-9mxr2", label: "Nav laptop", caSha256: FP, keyPair,
    fetchImpl: station.fetchImpl });
  const client = createDeviceClient({ origin: ORIGIN, stationId: paired.stationId, deviceId: paired.deviceId,
    privateKey: keyPair.privateKey, fetchImpl: station.fetchImpl, nowUnix: options.now });
  return { station, keyPair, paired, client };
}

test("pairing code normalization mirrors the Station alphabet", () => {
  assert.equal(normalizePairingCode("7k3qz-9mxr2"), "7K3QZ9MXR2");
  assert.equal(normalizePairingCode(" 7K3QZ 9MXR2 "), "7K3QZ9MXR2");
  for (const bad of ["7K3QZ-9MXR", "7K3QZ-9MXRI", "OOOOO-LLLLL", "UUUUU-00000", "", null]) {
    assert.throws(() => normalizePairingCode(bad), { code: "invalid_code" });
  }
});

test("CA fingerprint accepts plain and colon hex, nothing else", () => {
  assert.equal(normalizeCaFingerprint(FP.toUpperCase()), FP);
  assert.equal(normalizeCaFingerprint(FP.match(/../g).join(":")), FP);
  assert.throws(() => normalizeCaFingerprint("ab".repeat(31)), { code: "invalid_fingerprint" });
  assert.throws(() => normalizeCaFingerprint(`${"ab".repeat(31)}zz`), { code: "invalid_fingerprint" });
});

test("Station address must be HTTPS with an explicit port and nothing else", () => {
  const address = parseStationAddress("192.168.4.1:8443");
  assert.equal(address.origin, ORIGIN);
  assert.equal(address.host, "192.168.4.1");
  assert.equal(address.port, 8443);
  assert.equal(address.permissionPattern, "https://192.168.4.1/*");
  assert.equal(parseStationAddress("https://oceanmail-station.boat:8443/").origin,
    "https://oceanmail-station.boat:8443");
  assert.equal(parseStationAddress("[fd00::1]:8443").host, "fd00::1");
  // an explicit default HTTPS port is accepted (the URL parser drops it)
  for (const ok of ["station.boat:443", "https://station.boat:443", "https://station.boat:443/", "[fd00::1]:443"]) {
    assert.equal(parseStationAddress(ok).port, 443, ok);
  }
  assert.throws(() => parseStationAddress("https://station.boat"), { code: "invalid_address" });
  assert.throws(() => parseStationAddress("https://station.boat:4430x"), { code: "invalid_address" });
  for (const bad of ["http://192.168.4.1:8443", "192.168.4.1", "https://u:p@h:8443",
    "https://h:8443/api", "https://h:8443/?x=1", "https://h:8443/#f", "", "ftp://h:21"]) {
    assert.throws(() => parseStationAddress(bad), { code: "invalid_address" }, bad);
  }
});

test("device private key is non-extractable; public key is 32 raw bytes", async () => {
  const keyPair = await generateDeviceKeyPair();
  assert.equal(keyPair.privateKey.extractable, false);
  assert.match(await publicKeyHex(keyPair), /^[0-9a-f]{64}$/);
  await assert.rejects(subtle.exportKey("pkcs8", keyPair.privateKey));
});

test("pairing sends the public key, the trimmed label and never the code", async () => {
  const { station, paired } = await pairedClient();
  assert.deepEqual({ ...paired, permissions: [...paired.permissions] },
    { deviceId: "dev-1", stationId: "station-1", permissions: [] });
  const [start, finish, ...more] = station.state.calls;
  assert.deepEqual(more, []);
  assert.deepEqual(Object.keys(start.body).sort(), ["label", "pA", "public_key", "slot"]);
  assert.equal(start.body.slot, "7K");
  assert.match(start.body.public_key, /^[0-9a-f]{64}$/);
  assert.equal(start.body.label, "Nav laptop");
  assert.deepEqual(Object.keys(finish.body).sort(), ["cA", "exchange_id"]);
  // Only the slot, the first two characters, ever leaves this device.
  assert.doesNotMatch(JSON.stringify(station.state.calls), /3QZ|9MXR2/i);
  for (const call of [start, finish]) assert.equal(call.auth, undefined);
});

const pairWith = async (station, code = "7K3QZ-9MXR2") => pairDevice({ origin: ORIGIN, code, label: "Nav",
  caSha256: FP, keyPair: await generateDeviceKeyPair(), fetchImpl: station.fetchImpl });

test("a wrong code with the right slot, and a relay with its own CA, pair nothing", async () => {
  const station = fakeStation();
  await assert.rejects(pairWith(station, "7K3QZ-9MXR3"), { code: "pairing_rejected" });
  const relayed = fakeStation({ caSha256: "cd".repeat(32) });
  await assert.rejects(pairWith(relayed), { code: "pairing_rejected" });
  assert.equal(station.state.devices.size + relayed.state.devices.size, 0);
});

test("a Station that says 201 without proving the code is refused", async () => {
  for (const cB of [undefined, null, "", "00".repeat(32)]) {
    await assert.rejects(pairWith(fakeStation({ paired: { cB } })), { code: "exchange_refused" });
  }
});

test("a Station from before the exchange is named as too old, not as missing", async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { status: 404, ok: false, json: async () => ({}) }; };
  await assert.rejects(pairWith({ fetchImpl }), { code: "station_too_old" });
  assert.equal(calls.length, 1);
});

test("a malformed first answer stops the pairing before a confirmation is sent", async () => {
  const good = { exchange_id: "x0", pairing_id: "p0", pB: "0".repeat(64) };
  for (const value of [null, {}, { ...good, exchange_id: undefined }, { ...good, pairing_id: "a b" }, good]) {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { status: 200, ok: true, json: async () => value }; };
    await assert.rejects(pairWith({ fetchImpl }), { code: "invalid_response" });
    assert.equal(calls.length, 1);
  }
});

test("wrong code maps to pairing_rejected; bad label never reaches the Station", async () => {
  const station = fakeStation();
  const keyPair = await generateDeviceKeyPair();
  await assert.rejects(pairDevice({ origin: ORIGIN, code: "00000-00000", label: "x", caSha256: FP, keyPair,
    fetchImpl: station.fetchImpl }), { code: "pairing_rejected" });
  await assert.rejects(pairDevice({ origin: ORIGIN, code: "7K3QZ-9MXR2", label: "a\nb", caSha256: FP, keyPair,
    fetchImpl: station.fetchImpl }), { code: "invalid_label" });
  assert.equal(station.state.calls.length, 1);
});

test("signed challenge yields a token; context is validated and unknown permissions dropped", async () => {
  const { client, station } = await pairedClient();
  const context = await client.context();
  assert.equal(context.device_id, "dev-1");
  assert.deepEqual([...context.permissions], ["station_status_read"]);
  assert.equal(Object.isFrozen(context), true);
  const paths = station.state.calls.map((c) => c.pathname);
  assert.deepEqual(paths.slice(2), ["/api/v1/devices/dev-1/challenge", "/api/v1/devices/dev-1/token",
    "/api/v1/auth/context"]);
});

test("parallel reads share one login; token reused until near expiry", async () => {
  let now = 1000;
  const { client, station } = await pairedClient({ now: () => now });
  await Promise.all([client.context(), client.context(), client.context()]);
  const logins = () => station.state.calls.filter((c) => c.pathname.endsWith("/token")).length;
  assert.equal(logins(), 1);
  now += 3000;
  await client.context();
  assert.equal(logins(), 1);
  now += 600; // within the 60 s refresh margin of the 3600 s token
  await client.context();
  assert.equal(logins(), 2);
});

test("a Station restart (tokens dropped) re-proves possession once", async () => {
  const { client, station } = await pairedClient();
  await client.context();
  station.state.tokens.clear();
  await client.context();
  assert.equal(station.state.calls.filter((c) => c.pathname.endsWith("/token")).length, 2);
});

test("revoked device: login refused maps to unauthorized", async () => {
  const { client, station } = await pairedClient();
  station.state.devices.clear();
  await assert.rejects(client.context(), { code: "unauthorized" });
});

test("context for another device or station is rejected", async () => {
  const { keyPair, station } = await pairedClient();
  const wrong = createDeviceClient({ origin: ORIGIN, stationId: "station-2", deviceId: "dev-1",
    privateKey: keyPair.privateKey, fetchImpl: station.fetchImpl });
  // Signature over the wrong station id is refused by the Station itself.
  await assert.rejects(wrong.context(), { code: "unauthorized" });
});

test("evidence lookups validate input and map 404", async () => {
  const { client } = await pairedClient();
  await assert.rejects(client.messageEvidenceByMessageId(""), { code: "invalid_argument" });
  await assert.rejects(client.messageEvidenceByMessageId("a\r\nb"), { code: "invalid_argument" });
  await assert.rejects(client.messageEvidenceByMessageId("<x@y>"), { code: "not_found" });
  await assert.rejects(client.linkAttempts({ limit: 0 }), { code: "invalid_argument" });
});

test("network errors never leak details", async () => {
  const keyPair = await generateDeviceKeyPair();
  const fetchImpl = async () => { throw new Error("secret https://x/?token=abc"); };
  const error = await pairDevice({ origin: ORIGIN, code: "7K3QZ-9MXR2", label: "x", caSha256: FP, keyPair, fetchImpl })
    .catch((e) => e);
  assert.equal(error.code, "connection_failed");
  assert.doesNotMatch(error.message, /secret|token/);
});

test("client construction refuses non-HTTPS origins and bad ids", async () => {
  const keyPair = await generateDeviceKeyPair();
  assert.throws(() => createDeviceClient({ origin: "http://127.0.0.1:8080", stationId: "s", deviceId: "d",
    privateKey: keyPair.privateKey }), { code: "invalid_configuration" });
  assert.throws(() => createDeviceClient({ origin: ORIGIN, stationId: "s", deviceId: "../x",
    privateKey: keyPair.privateKey }), { code: "invalid_configuration" });
});

test("stored pairing records are validated before use", () => {
  const good = { origin: ORIGIN, stationId: "station-1", deviceId: "dev-1", caSha256: FP,
    label: "Nav laptop", pairedAtUnix: 1000 };
  assert.equal(parseStoredPairing(good).host, "192.168.4.1");
  assert.equal(parseStoredPairing({ ...good, origin: "http://192.168.4.1:8443" }), null);
  // a Station on 443 is stored as an origin without the port and restores
  assert.equal(parseStoredPairing({ ...good, origin: "https://station.boat" }).port, 443);
  assert.equal(parseStoredPairing({ ...good, caSha256: FP.toUpperCase() }), null);
  assert.equal(parseStoredPairing({ ...good, deviceId: "" }), null);
  assert.equal(parseStoredPairing(null), null);
});

test("outbound queue summary: read with the device token, validated, failures map to codes", async () => {
  const { client, station } = await pairedClient();
  const summary = await client.outboundQueueSummary();
  assert.deepEqual([summary.state, summary.item_count], ["known", 3]);
  const call = station.state.calls.at(-1);
  assert.equal(call.pathname, "/api/v1/link/outbound-queue/summary");
  assert.match(call.auth, /^Bearer [0-9a-f]{64}$/);
  for (const [status, code] of [[403, "forbidden"], [404, "not_found"], [503, "unavailable"]]) {
    station.state.queueReply = [status, { error: code }];
    await assert.rejects(client.outboundQueueSummary(), { code });
  }
  station.state.queueReply = [200, { ...rawQueueSummary(null), item_count: 0 }];
  await assert.rejects(client.outboundQueueSummary(), { code: "invalid_response" });
});

test("accountSent: this account's rows only, validated, extra fields dropped", async () => {
  const { client, station } = await pairedClient();
  const sent = await client.accountSent("alice@ship.test");
  assert.equal(station.state.calls.at(-1).pathname, "/api/v1/accounts/alice%40ship.test/sent");
  assert.equal(sent.account_id, "alice@ship.test");
  assert.equal(sent.messages.length, 1);
  assert.deepEqual(Object.keys(sent.messages[0]).sort(),
    ["currently_present_in_postfix", "message_id", "next_hop_answer", "observation_id", "strongest_recorded_step",
      "submitted_at_unix", "waiting_for_link"]);
  assert.deepEqual([sent.messages[0].submitted_at_unix, sent.messages[0].waiting_for_link, sent.messages[0].next_hop_answer],
    [null, null, null], "a Station that doesn't send these yet leaves them unknown");
  assert.equal(Object.isFrozen(sent.messages[0]), true);
  await client.accountSent("alice@ship.test", { limit: 20 });
  assert.equal(station.state.calls.at(-1).pathname, "/api/v1/accounts/alice%40ship.test/sent");
});

test("accountSent: no grant is forbidden; bad account ids and limits never reach the Station", async () => {
  const { client, station } = await pairedClient();
  await assert.rejects(client.accountSent("bob@ship.test"), { code: "forbidden" });
  const before = station.state.calls.length;
  for (const bad of ["", "a/b", "a b", "../x", "x".repeat(129), null]) {
    await assert.rejects(client.accountSent(bad), { code: "invalid_argument" });
  }
  await assert.rejects(client.accountSent("alice@ship.test", { limit: 0 }), { code: "invalid_argument" });
  await assert.rejects(client.accountSent("alice@ship.test", { limit: 501 }), { code: "invalid_argument" });
  assert.equal(station.state.calls.length, before);
});

test("accountSent: rejects another account's rows, unknown steps and steps with no recorder", async () => {
  const { client, station } = await pairedClient();
  const body = (patch, message = {}) => ({
    source: "station-sqlite-evidence", account_id: "alice@ship.test", binding_source: "b",
    messages: [{ observation_id: "o", message_id: null, strongest_recorded_step: null,
      currently_present_in_postfix: true, ...message }],
    note: "n", ...patch
  });
  const cases = [
    body({ account_id: "bob@ship.test" }),
    body({ source: "postfix-queue-history" }),
    body({}, { strongest_recorded_step: "delivered" }),
    body({}, { strongest_recorded_step: "remote_mailbox_receipt_observed" }),
    body({}, { strongest_recorded_step: "read_by_recipient" }),
    body({}, { currently_present_in_postfix: "yes" }),
    body({ messages: "none" })
  ];
  for (const value of cases) {
    station.state.sentReply = () => [200, value];
    await assert.rejects(client.accountSent("alice@ship.test"), { code: "invalid_response" }, JSON.stringify(value));
  }
  station.state.sentReply = () => [200, body({}, { strongest_recorded_step: "ocp_custody_received_by_next_hop" })];
  const ok = await client.accountSent("alice@ship.test");
  assert.equal(ok.messages[0].strongest_recorded_step, "ocp_custody_received_by_next_hop");
  const answer = { observed_at_unix: 5, status: 0, peer: "wkrp", peer_authenticated: true, text: "stored by wkrp" };
  station.state.sentReply = () => [200, body({}, { submitted_at_unix: 4, waiting_for_link: false, next_hop_answer: answer })];
  const full = (await client.accountSent("alice@ship.test")).messages[0];
  assert.deepEqual([full.submitted_at_unix, full.waiting_for_link, { ...full.next_hop_answer }],
    [4, false, { observed_at_unix: 5, status: 0, peer_authenticated: true, text: "stored by wkrp" }]);
  for (const bad of [{ waiting_for_link: "no" }, { submitted_at_unix: "4" }, { next_hop_answer: { ...answer, status: 9 } },
    { next_hop_answer: { ...answer, text: 1 } }]) {
    station.state.sentReply = () => [200, body({}, bad)];
    await assert.rejects(client.accountSent("alice@ship.test"), { code: "invalid_response" }, JSON.stringify(bad));
  }
  station.state.sentReply = () => [503, { error: "unavailable" }];
  await assert.rejects(client.accountSent("alice@ship.test"), { code: "unavailable" });
});

// --- signing a mail account in to the Station, and its waiting mail ----------

test("signInAccount sends the password once, to the account route only, and names each refusal", async () => {
  const { client, station } = await pairedClient({ now: () => 1000 });
  await client.accountSent("alice@ship.test"); // the client has a token now
  station.state.accountReply = ({ body }) => [201, { account_id: body.account, permissions: ["sent_evidence_read"] }];
  const before = station.state.calls.length;
  assert.equal(await client.signInAccount("alice", "s3cret pass"), undefined);
  assert.equal(station.state.calls.length, before + 1);
  const call = station.state.calls.at(-1);
  assert.deepEqual([call.method, call.pathname, call.body],
    ["POST", "/api/v1/devices/self/accounts", { account: "alice", password: "s3cret pass" }]);
  assert.match(call.auth, /^Bearer [0-9a-f]{64}$/);

  for (const [status, error, code] of [
    [403, "account_credential_rejected", "credential_rejected"], [403, "forbidden", "forbidden"],
    [409, "account_departed", "account_departed"], [429, "too_many_failures", "rate_limited"],
    [503, "account_verification_not_configured", "sign_in_not_configured"], [503, "service_unavailable", "unavailable"]
  ]) {
    station.state.accountReply = () => [status, { error }];
    await assert.rejects(client.signInAccount("alice", "s3cret pass"), (err) => {
      assert.equal(err.code, code);
      assert.doesNotMatch(`${err.message} ${err.detail ?? ""} ${err.stack}`, /s3cret/);
      return true;
    });
  }
  station.state.accountReply = () => [201, { account_id: "bob" }];
  await assert.rejects(client.signInAccount("alice", "x"), { code: "invalid_response" });
  const calls = station.state.calls.length;
  for (const [account, password] of [["a/b", "x"], ["alice", ""], ["alice", null]]) {
    await assert.rejects(client.signInAccount(account, password), { code: "invalid_argument" });
  }
  assert.equal(station.state.calls.length, calls);
});

test("accountGrants and signOutAccount: this device's own accounts", async () => {
  const { client, station } = await pairedClient();
  station.state.accountReply = () => [200, { account_grants: [{ account_id: "alice", permissions: ["sent_evidence_read", "new_one"] }] }];
  assert.deepEqual(structuredClone(await client.accountGrants()), [{ accountId: "alice", permissions: ["sent_evidence_read", "new_one"] }]);
  station.state.accountReply = () => [200, { account_grants: "none" }];
  await assert.rejects(client.accountGrants(), { code: "invalid_response" });
  station.state.accountReply = () => [200, { account_id: "alice", removed: true }];
  await client.signOutAccount("alice");
  const call = station.state.calls.at(-1);
  assert.deepEqual([call.method, call.pathname], ["DELETE", "/api/v1/devices/self/accounts/alice"]);
});

const FP32 = "1".repeat(32);
const rawItem = (patch = {}) => ({
  fingerprint: FP32, notice: { sender: "joe@example.test", message_bytes: 4200, attachment_bytes: [1200] },
  state: "notice_received", ...patch
});

test("accountApprovals: every state of this account's items, validated", async () => {
  const { client, station } = await pairedClient();
  const list = (items, account_id = "alice") => () => [200, { account_id, state: "all", items }];
  station.state.accountReply = list([rawItem(), rawItem({ state: "approved", by: { by: "user" }, waiting: "no_link" }),
    rawItem({ state: "download_in_progress", by: { by: "rule", rule: "message_under_size_limit" }, bytes_received: 10, total_bytes: 4200 }),
    rawItem({ state: "downloaded", by: { by: "user" }, total_bytes: 4200 }), rawItem({ state: "declined" })]);
  const { items } = await client.accountApprovals("alice");
  assert.deepEqual(items.map((i) => [i.state, i.rule, i.waiting, i.bytes_received, i.total_bytes]), [
    ["notice_received", null, null, null, null], ["approved", null, "no_link", null, null],
    ["download_in_progress", "message_under_size_limit", null, 10, 4200], ["downloaded", null, null, null, 4200],
    ["declined", null, null, null, null]]);
  assert.equal(station.state.calls.at(-1).pathname, "/api/v1/accounts/alice/approvals");
  for (const reply of [list([], "bob"), list([rawItem({ state: "lost" })]), list([rawItem({ fingerprint: "../x" })]),
    list([rawItem({ state: "approved", waiting: "queued" })]), list([rawItem({ notice: { sender: "a", message_bytes: -1, attachment_bytes: [] } })])]) {
    station.state.accountReply = reply;
    await assert.rejects(client.accountApprovals("alice"), { code: "invalid_response" });
  }
});

test("approveMessage and declineMessage: one call each, the changed item back, 409 is already_changed", async () => {
  const { client, station } = await pairedClient();
  station.state.accountReply = () => [200, { account_id: "alice", item: rawItem({ state: "approved", by: { by: "user" }, waiting: "queued" }) }];
  assert.equal((await client.approveMessage("alice", FP32)).state, "approved");
  const call = station.state.calls.at(-1);
  assert.deepEqual([call.method, call.pathname, call.body], ["POST", `/api/v1/accounts/alice/approvals/${FP32}/approve`, undefined]);
  station.state.accountReply = () => [200, { account_id: "alice", item: rawItem({ state: "declined" }) }];
  assert.equal((await client.declineMessage("alice", FP32)).state, "declined");
  assert.match(station.state.calls.at(-1).pathname, /\/reject$/);
  station.state.accountReply = () => [409, { error: "illegal_transition", state: "declined", requested: "approved" }];
  await assert.rejects(client.approveMessage("alice", FP32), { code: "already_changed" });
  station.state.accountReply = () => [200, { account_id: "alice", item: rawItem({ fingerprint: "2".repeat(32) }) }];
  await assert.rejects(client.approveMessage("alice", FP32), { code: "invalid_response" });
  await assert.rejects(client.approveMessage("alice", "../x"), { code: "invalid_argument" });
});

// --- #342: waiting for an admin's approval ------------------------------------

async function waitingDevice() {
  const station = fakeStation();
  const keyPair = await generateDeviceKeyPair();
  const paired = await pairDevice({ origin: ORIGIN, code: "7K3QZ-9MXR2", label: "Nav", caSha256: FP, keyPair, fetchImpl: station.fetchImpl });
  station.state.waiting = { requested: [] };
  const client = createDeviceClient({ origin: ORIGIN, stationId: paired.stationId, deviceId: paired.deviceId,
    privateKey: keyPair.privateKey, fetchImpl: station.fetchImpl, nowUnix: () => 1000 });
  return { station, client, deviceId: paired.deviceId };
}

test("#342 a waiting device: reads say waiting_for_approval, its own request can be read and changed", async () => {
  const { station, client } = await waitingDevice();
  await assert.rejects(client.context(), { code: "waiting_for_approval" });
  assert.deepEqual(await client.accessRequest(), { requested: [], removedAtUnix: 605800 });
  assert.deepEqual((await client.requestAccess(["station_status_read"])).requested, ["station_status_read"]);
  const put = station.state.calls.find((c) => c.method === "PUT");
  assert.deepEqual(put.body, { permissions: ["station_status_read"] });
});

test("#342 station_admin and unknown names are never asked for", async () => {
  const { station, client } = await waitingDevice();
  for (const bad of [["station_admin"], ["nope"], "station_status_read", undefined]) {
    await assert.rejects(client.requestAccess(bad), { code: "invalid_argument" });
  }
  assert.ok(!station.state.calls.some((c) => c.method === "PUT"));
});

test("#342 once approved the request is null, and nothing is changed or withdrawn", async () => {
  const { station, client } = await waitingDevice();
  await client.accessRequest();
  station.state.waiting = null;
  assert.equal(await client.accessRequest(), null);
  assert.equal(await client.requestAccess(["station_status_read"]), null);
  assert.equal(await client.withdrawPairing(), false);
  assert.ok((await client.context()).permissions.includes("station_status_read"));
});

const logins = (station) => station.state.calls.filter((c) => c.pathname.endsWith("/token")).length;

test("#362 an approved device without a token logs in once to learn that it is approved", async () => {
  const { station, client } = await waitingDevice();
  station.state.waiting = null;
  assert.equal(await client.accessRequest(), null);
  assert.equal(logins(station), 1);
  assert.ok((await client.context()).permissions.includes("station_status_read"));
  assert.equal(logins(station), 1, "the new token is kept");
});

test("#362 a waiting device with a stale token proves its key again, also beside another read", async () => {
  const { station, client } = await waitingDevice();
  await client.accessRequest();
  station.state.tokens.clear();
  assert.deepEqual(await client.accessRequest(), { requested: [], removedAtUnix: 605800 });
  assert.equal(logins(station), 2);
  station.state.tokens.clear();
  const both = await Promise.all([client.accessRequest(), client.accessRequest()]);
  assert.ok(both.every((r) => r && r.requested.length === 0), "neither reads as approved");
});

// #375: when a cached token gets a 401 on the access-request route, ownRequest()
// drops it only if no other call has replaced it in the meantime.
test("#375 a token another read made while this request waited is kept, not thrown away", async () => {
  const station = fakeStation();
  const keyPair = await generateDeviceKeyPair();
  const paired = await pairDevice({ origin: ORIGIN, code: "7K3QZ-9MXR2", label: "Nav", caSha256: FP, keyPair, fetchImpl: station.fetchImpl });
  // The first /pairing/request answer is held until the test lets it go.
  let hold = null;
  const fetchImpl = async (url, init) => {
    const response = await station.fetchImpl(url, init);
    if (hold && new URL(url).pathname === "/api/v1/pairing/request") {
      const gate = hold;
      hold = null;
      await gate.promise;
    }
    return response;
  };
  const client = createDeviceClient({ origin: ORIGIN, stationId: paired.stationId, deviceId: paired.deviceId,
    privateKey: keyPair.privateKey, fetchImpl, nowUnix: () => 1000 });
  // Approved: the access-request route always answers 401.
  await client.context();
  assert.equal(logins(station), 1);

  let release;
  hold = { promise: new Promise((resolve) => { release = resolve; }) };
  const asking = client.accessRequest();
  await new Promise((resolve) => setImmediate(resolve));
  // Meanwhile the Station restarts and another read logs in again.
  station.state.tokens.clear();
  await client.context();
  assert.equal(logins(station), 2);

  release();
  assert.equal(await asking, null);
  await client.context();
  assert.equal(logins(station), 2, "the other read's token is still in use: no third login");
});

test("#366 the key fingerprint is the Station's text for the same key", async () => {
  // The Station's own test value: SHA-256 of 32 zero bytes (src/devices.rs).
  const zeros = { exportKey: async () => new Uint8Array(32).buffer, digest: (...args) => subtle.digest(...args) };
  assert.equal(await keyFingerprint({}, zeros),
    "6668 7aad f862 bd77 6c8f c18b 8e9f 8e20 0897 1485 6ee2 33b3 902a 591d 0d5f 2925");
  // RFC 8032 test 1's public key, through the real key import and export.
  const key = await subtle.importKey("raw",
    Buffer.from("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "hex"),
    { name: "Ed25519" }, true, ["verify"]);
  assert.equal(await keyFingerprint(key), "21fe 31df a154 a261 626b f854 046f d227 1b7b ed4b 6abe 45aa 5887 7ef4 7f97 21b9");
});

test("#342 a refused device and a withdrawn one are unauthorized", async () => {
  const refused = await waitingDevice();
  await refused.client.accessRequest();
  refused.station.state.devices.delete(refused.deviceId);
  refused.station.state.tokens.clear();
  await assert.rejects(refused.client.accessRequest(), { code: "unauthorized" });
  const withdrawn = await waitingDevice();
  assert.equal(await withdrawn.client.withdrawPairing(), true);
  await assert.rejects(withdrawn.client.accessRequest(), { code: "unauthorized" });
});

test("#342 a request answer for another device or without a deadline is refused", async () => {
  for (const waitingReply of [{ device_id: "dev-99" }, { state: "approved" }, { removed_at_unix: "soon" },
    { requested_permissions: null }]) {
    const { station, client } = await waitingDevice();
    station.state.waitingReply = waitingReply;
    await assert.rejects(client.accessRequest(), { code: "invalid_response" });
  }
});

test("#342 too many waiting devices is told apart from too many attempts", async () => {
  const keyPair = await generateDeviceKeyPair();
  for (const [error, code] of [["too_many_waiting_devices", "too_many_waiting"], ["other", "rate_limited"]]) {
    const fetchImpl = async () => ({ status: 429, ok: false, json: async () => ({ error }) });
    await assert.rejects(pairDevice({ origin: ORIGIN, code: "7K3QZ-9MXR2", label: "Nav", caSha256: FP, keyPair, fetchImpl }), { code });
  }
});
