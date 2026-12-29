#!/usr/bin/env node
// CI-only: a stand-in for the Station's device-pairing side, written in Node,
// for a runner where the real Station cannot run. The Station daemon does
// not build on Windows (its Postfix policy socket is a Unix socket), so the
// Windows pairing check (#367) runs against this. Linux runs the real
// Station, and the same integration script runs against both there, so this
// stand-in is held to the real Station's answers.
//
// It serves only what pairing and the status bar need, over TLS on the LAN
// listener's address, with a CA it makes for the run:
//   POST /api/v1/devices/pair/start, /pair/finish  (the code exchange, from
//        extension/station/test-support/fake-pairing-station.js)
//   POST /api/v1/devices/{id}/challenge, /token     (Ed25519 device login)
//   GET, PUT, DELETE /api/v1/pairing/request        (a waiting device only)
//   GET /api/v1/auth/context                        (auth_context_read)
//   GET /api/v1/link, /link/outbound-queue/summary  (station_status_read)
//   GET /api/v1/health                              (no sign-in)
//
//   node scripts/lab-station.mjs                    serve, with the Station's
//        OCEANMAIL_LAN_TLS_BIND and OCEANMAIL_STATE_DB
//   node scripts/lab-station.mjs console start|waiting|approve|refuse|revoke
//        [--device-id ID] [--permission P]... --state-db PATH
//                                                   as oceanmail-device-pairing
//
// The state is a JSON file beside the CA in the state database's folder
// (`tls/`, as the Station keeps it). Tokens and open exchanges live in the
// server's memory only, so a restart drops them, as on the Station. Nothing
// here is a security boundary: it is a test double, and it needs `openssl`
// on PATH to make its CA.

import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, webcrypto, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { fakePairingStation } from "../extension/station/test-support/fake-pairing-station.js";
import { tokenMessage } from "../extension/station/device-pairing.js";
import { linkFixture } from "../extension/space/fixtures/station-status-fixtures.js";
import { rawQueueSummary } from "../extension/space/fixtures/link-status-bar-fixtures.js";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_SECONDS = 300;
const WAIT_SECONDS = 7 * 24 * 3600;
const TOKEN_SECONDS = 3600;
const MAX_PER_DEVICE = 8;
const now = () => Math.floor(Date.now() / 1000);
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export function paths(stateDb) {
  const dir = dirname(resolve(stateDb));
  return { dir, state: `${resolve(stateDb)}.json`, tls: join(dir, "tls") };
}

function load(p) {
  if (!existsSync(p.state)) return { station_id: `lab-${randomUUID()}`, codes: [], devices: {} };
  return JSON.parse(readFileSync(p.state, "utf8"));
}

function save(p, state) {
  writeFileSync(`${p.state}.part`, JSON.stringify(state));
  renameSync(`${p.state}.part`, p.state);
}

// A self-signed CA (subject = issuer, as station-trust.js checks) and a
// server certificate for 127.0.0.1 under it. Subjects come from config
// files, so no "/CN=" argument meets a shell's path rewriting on Windows.
export function ensureTls(p) {
  const ca = join(p.tls, "ca.pem");
  if (existsSync(ca)) return;
  mkdirSync(p.tls, { recursive: true });
  const f = (name) => join(p.tls, name);
  writeFileSync(f("ca.cnf"), [
    "[req]", "prompt = no", "distinguished_name = dn", "x509_extensions = ext",
    "[dn]", "CN = OceanMail lab Station CA",
    "[ext]", "basicConstraints = critical, CA:TRUE", "keyUsage = critical, keyCertSign, cRLSign",
    "subjectKeyIdentifier = hash", ""
  ].join("\n"));
  writeFileSync(f("server.cnf"), [
    "[req]", "prompt = no", "distinguished_name = dn",
    "[dn]", "CN = 127.0.0.1",
    "[ext]", "basicConstraints = critical, CA:FALSE", "keyUsage = critical, digitalSignature",
    "extendedKeyUsage = serverAuth", "subjectAltName = IP:127.0.0.1",
    "authorityKeyIdentifier = keyid", ""
  ].join("\n"));
  const openssl = (...args) => execFileSync("openssl", args, { stdio: ["ignore", "ignore", "pipe"] });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"];
  openssl("req", "-x509", ...ec, "-keyout", f("ca.key"), "-out", f("ca.part"), "-days", "2", "-config", f("ca.cnf"));
  openssl("req", "-new", ...ec, "-keyout", f("server.key"), "-out", f("server.csr"), "-config", f("server.cnf"));
  openssl("x509", "-req", "-in", f("server.csr"), "-CA", f("ca.part"), "-CAkey", f("ca.key"), "-set_serial", "2",
    "-days", "2", "-extfile", f("server.cnf"), "-extensions", "ext", "-out", f("server.pem"));
  renameSync(f("ca.part"), ca);
}

const caSha256 = (p) => sha256(new X509Certificate(readFileSync(join(p.tls, "ca.pem"))).raw);

function keyFingerprint(publicKeyHex) {
  return sha256(Buffer.from(publicKeyHex, "hex")).match(/.{4}/g).join(" ");
}

// ---- console (oceanmail-device-pairing) -----------------------------------

export function consoleCommand(args) {
  const at = args.indexOf("--state-db");
  if (at < 0 || !args[at + 1]) throw new Error("--state-db PATH is required");
  const p = paths(args[at + 1]);
  ensureTls(p);
  const state = load(p);
  const named = (flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
  const device = () => {
    const [id] = named("--device-id");
    const found = state.devices[id];
    if (!found) throw new Error(`no device ${id}`);
    return [id, found];
  };
  let out;
  switch (args[0]) {
    case "start": {
      // A slot no live code has, so each code's exchange is found by its slot.
      // A used code keeps its slot for its 5 minutes, for a resume.
      const taken = new Set(state.codes.filter((c) => c.expires_at_unix > now()).map((c) => c.code.slice(0, 2)));
      let code;
      do code = Array.from(randomBytes(10), (b) => ALPHABET[b % 32]).join(""); while (taken.has(code.slice(0, 2)));
      const entry = { pairing_id: randomUUID(), code, expires_at_unix: now() + CODE_SECONDS, used: false };
      state.codes.push(entry);
      out = { pairing_id: entry.pairing_id, code: `${code.slice(0, 5)}-${code.slice(5)}`,
        expires_at_unix: entry.expires_at_unix, ca_sha256: caSha256(p) };
      break;
    }
    case "waiting":
      out = Object.entries(state.devices).filter(([, d]) => d.state === "waiting").map(([id, d]) => ({
        device_id: id, label: d.label, state: "waiting_for_approval", requested_permissions: d.requested,
        key_fingerprint: keyFingerprint(d.public_key), removed_at_unix: d.paired_at_unix + WAIT_SECONDS
      }));
      break;
    case "approve": {
      const [id, d] = device();
      if (d.state !== "waiting") throw new Error(`device ${id} is not waiting`);
      Object.assign(d, { state: "approved", permissions: named("--permission") });
      out = { device_id: id, state: "approved", permissions: d.permissions };
      break;
    }
    case "refuse": {
      const [id] = device();
      delete state.devices[id];
      out = { device_id: id, refused: true };
      break;
    }
    case "revoke": {
      const [id, d] = device();
      d.state = "revoked";
      out = { device_id: id, revoked: true };
      break;
    }
    default:
      throw new Error(`unknown command ${args[0]}`);
  }
  save(p, state);
  return out;
}

// ---- server ---------------------------------------------------------------

export function serve({ bind, stateDb }) {
  const p = paths(stateDb);
  ensureTls(p);
  const [host, port] = [bind.slice(0, bind.lastIndexOf(":")), Number(bind.slice(bind.lastIndexOf(":") + 1))];
  const exchanges = new Map();
  const challenges = new Map();
  const tokens = new Map();

  async function answer(method, pathname, body, bearer) {
    const state = load(p);
    const change = () => save(p, state);
    const step = pathname.match(/^\/api\/v1\/devices\/pair\/(start|finish)$/);
    if (step && method === "POST") {
      if (step[1] === "start") {
        const code = state.codes.find((c) => c.expires_at_unix > now() && c.code.slice(0, 2) === body?.slot);
        if (!code || typeof body.public_key !== "string" || typeof body.label !== "string") {
          return [403, { error: "pairing_rejected" }];
        }
        const exchange = fakePairingStation({ code: code.code, caSha256: caSha256(p), onPaired: () => ({}) });
        const reply = exchange(pathname, body);
        if (reply.status !== 200) return [reply.status, reply.value];
        const outer = randomUUID();
        exchanges.set(outer, { exchange, inner: reply.value.exchange_id, code: code.code,
          label: body.label, key: body.public_key });
        return [200, { ...reply.value, exchange_id: outer }];
      }
      const open = exchanges.get(body?.exchange_id);
      exchanges.delete(body?.exchange_id);
      if (!open) return [403, { error: "pairing_rejected" }];
      const reply = open.exchange(pathname, { ...body, exchange_id: open.inner });
      if (reply.status !== 201) return [reply.status, reply.value];
      const code = state.codes.find((c) => c.code === open.code);
      if (!code || code.expires_at_unix <= now()) return [403, { error: "pairing_rejected" }];
      if (code.used) {
        // Resuming (Station #146): the same key with its used code, within
        // the code's 5 minutes, gets the device that code made. Any other
        // key, or a device since revoked or removed, is refused.
        const made = state.devices[code.device_id];
        if (!made || made.state === "revoked" || made.public_key !== open.key) return [403, { error: "pairing_rejected" }];
        return [201, { device_id: code.device_id, station_id: state.station_id, label: made.label,
          permissions: made.permissions, state: made.state === "waiting" ? "waiting_for_approval" : "approved",
          cB: reply.value.cB }];
      }
      code.used = true;
      const deviceId = randomUUID();
      code.device_id = deviceId;
      state.devices[deviceId] = { public_key: open.key, label: open.label, state: "waiting",
        requested: [], permissions: [], paired_at_unix: now() };
      change();
      return [201, { device_id: deviceId, station_id: state.station_id, label: open.label, permissions: [],
        state: "waiting_for_approval", cB: reply.value.cB }];
    }

    const login = pathname.match(/^\/api\/v1\/devices\/([^/]+)\/(challenge|token)$/);
    if (login && method === "POST") {
      const id = decodeURIComponent(login[1]);
      const d = state.devices[id];
      const usable = d && d.state !== "revoked" && !(d.state === "waiting" && d.paired_at_unix + WAIT_SECONDS < now());
      if (login[2] === "challenge") {
        if (!usable) return [401, { error: "unauthorized" }];
        // As the Station: up to 8 outstanding per device, oldest dropped, so
        // a new challenge does not cancel one another read is answering.
        const challenge = randomBytes(32).toString("hex");
        const list = (challenges.get(id) ?? []).filter((c) => c.until > now());
        if (list.length >= MAX_PER_DEVICE) list.shift();
        list.push({ challenge, until: now() + 60 });
        challenges.set(id, list);
        return [200, { challenge, expires_at_unix: now() + 60 }];
      }
      const list = challenges.get(id) ?? [];
      const at = list.findIndex((c) => c.challenge === body?.challenge);
      const open = at < 0 ? null : list.splice(at, 1)[0];
      if (!usable || !open || open.until < now() || typeof body.signature !== "string") {
        return [401, { error: "unauthorized" }];
      }
      const key = await webcrypto.subtle.importKey("raw", Buffer.from(d.public_key, "hex"), { name: "Ed25519" }, false, ["verify"]);
      const ok = await webcrypto.subtle.verify({ name: "Ed25519" }, key, Buffer.from(body.signature, "hex"),
        tokenMessage(state.station_id, id, Buffer.from(open.challenge, "hex"))).catch(() => false);
      if (!ok) return [401, { error: "unauthorized" }];
      const token = randomBytes(32).toString("hex");
      // Up to 8 live tokens per device, oldest dropped, as on the Station.
      const mine = [...tokens].filter(([, t]) => t.id === id);
      if (mine.length >= MAX_PER_DEVICE) tokens.delete(mine[0][0]);
      tokens.set(token, { id, until: now() + TOKEN_SECONDS });
      return [200, { access_token: token, token_type: "Bearer", expires_at_unix: now() + TOKEN_SECONDS }];
    }

    // Unauthenticated on the Station's TLS listener too; the CA-trust probe
    // reads it.
    if (pathname === "/api/v1/health" && method === "GET") {
      return [200, { status: "ok", service: "oceanmail-station", api_version: "v1",
        service_version: "lab-stand-in", station_id: state.station_id }];
    }
    const held = tokens.get(bearer);
    const id = held && held.until > now() ? held.id : null;
    const d = id && state.devices[id];
    if (!d || d.state === "revoked") return [401, { error: "unauthorized" }];
    // Once approved, a device's own request is gone (401), as on the Station.
    if (pathname === "/api/v1/pairing/request" && d.state !== "waiting") return [401, { error: "unauthorized" }];
    if (d.state === "waiting") {
      if (pathname !== "/api/v1/pairing/request") return [401, { error: "unauthorized" }];
      if (method === "DELETE") {
        delete state.devices[id];
        change();
        return [200, { device_id: id, withdrawn: true }];
      }
      if (method === "PUT") {
        const asked = body?.permissions;
        if (!Array.isArray(asked) || !asked.every((x) => typeof x === "string" && ID.test(x))) {
          return [400, { error: "invalid_request" }];
        }
        d.requested = [...new Set(asked)];
        change();
      } else if (method !== "GET") {
        return [405, { error: "method_not_allowed" }];
      }
      return [200, { device_id: id, label: d.label, state: "waiting_for_approval",
        requested_permissions: d.requested, removed_at_unix: d.paired_at_unix + WAIT_SECONDS }];
    }
    if (method !== "GET") return [404, { error: "not_found" }];
    const needs = (permission) => d.permissions.includes(permission);
    if (pathname === "/api/v1/auth/context") {
      if (!needs("auth_context_read")) return [403, { error: "forbidden" }];
      return [200, { authentication: "device_key_token", station_id: state.station_id, device_id: id,
        user_id: `device:${id}`, role: "device", device_trusted: true, permissions: d.permissions,
        account_grants: [], expires_at_unix: held.until }];
    }
    if (pathname === "/api/v1/link") {
      if (!needs("station_status_read")) return [403, { error: "forbidden" }];
      const link = linkFixture();
      const t = now();
      Object.assign(link, { observed_at_unix: t, remote_systems: [], note: "OceanMail lab Station stand-in (#367)" });
      Object.assign(link.radio, { last_attempt_at_unix: t, last_success_at_unix: t, last_snapshot_age_seconds: 0 });
      link.radio.last_snapshot.observed_at_unix = t;
      return [200, link];
    }
    if (pathname === "/api/v1/link/outbound-queue/summary") {
      if (!needs("station_status_read")) return [403, { error: "forbidden" }];
      return [200, rawQueueSummary(0)];
    }
    return [404, { error: "not_found" }];
  }

  const tls = (name) => readFileSync(join(p.tls, name));
  const server = createServer({ key: tls("server.key"), cert: Buffer.concat([tls("server.pem"), tls("ca.pem")]) },
    (req, res) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { raw += chunk; if (raw.length > 65536) req.destroy(); });
      req.on("end", async () => {
        let status, value;
        try {
          const { pathname } = new URL(req.url, "https://station.invalid");
          const body = raw ? JSON.parse(raw) : undefined;
          const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
          [status, value] = await answer(req.method, pathname, body, bearer);
        } catch {
          [status, value] = [400, { error: "invalid_request" }];
        }
        // Time and client port, so a log shows waits and connection reuse.
        console.log(`${new Date().toISOString().slice(11, 23)} :${req.socket.remotePort} ${req.method} ${req.url.split("?")[0]} ${status}`);
        res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(value));
      });
    });
  // Node closes an idle keep-alive connection after 5 s; the Station keeps it.
  // Thunderbird's quiet 30 s poll then met a closed connection (#367).
  server.keepAliveTimeout = 10 * 60_000;
  server.on("tlsClientError", (err) => console.log(`TLS client error: ${err.code ?? err.message}`));
  server.listen(port, host, () => console.log(`lab Station on https://${host}:${port}`));
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "console") {
    try {
      console.log(JSON.stringify(consoleCommand(args.slice(1))));
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  } else {
    const bind = process.env.OCEANMAIL_LAN_TLS_BIND;
    const stateDb = process.env.OCEANMAIL_STATE_DB;
    if (!bind || !stateDb) throw new Error("Set OCEANMAIL_LAN_TLS_BIND and OCEANMAIL_STATE_DB");
    const server = serve({ bind, stateDb });
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
  }
}
