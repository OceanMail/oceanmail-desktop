// The Station's half of the pairing exchange (Station docs/DEVICE_PAIRING.md,
// "The pairing exchange"), for tests. Its own arithmetic, written apart from
// pairing-exchange.js; it is the generator of pairing-exchange-vectors.json.

import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

const sha256 = (b) => createHash("sha256").update(b).digest();
const sha512 = (b) => createHash("sha512").update(b).digest();
const hex = (b) => Buffer.from(b).toString("hex");
const bytes = (h) => Buffer.from(h, "hex");
const text = (s) => Buffer.from(s, "utf8");
const mod = (a, m) => ((a % m) + m) % m;
const be = (n) => bytes(n.toString(16).padStart(64, "0"));
const le = (n) => Buffer.from(be(n)).reverse();
const fromLe = (b) => BigInt("0x" + hex(Buffer.from(b).reverse()));
function pow(b, e, m) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; }
const inv = (a, m) => pow(a, m - 2n, m);
function times(g, k, p) { let r = g.zero; while (k > 0n) { if (k & 1n) r = g.add(r, p); p = g.add(p, p); k >>= 1n; } return r; }

// ---- edwards25519 (RFC 8032), affine
const P = 2n ** 255n - 19n;
const D = mod(-121665n * inv(121666n, P), P);
const ed = {
  order: 2n ** 252n + 27742317777372353535851937790883648493n, h: 8n, zero: [0n, 1n],
  add([x1, y1], [x2, y2]) {
    const t = D * x1 % P * x2 % P * y1 % P * y2 % P;
    return [mod((x1 * y2 + x2 * y1) * inv(1n + t, P), P), mod((y1 * y2 + x1 * x2) * inv(mod(1n - t, P), P), P)];
  },
  neg: ([x, y]) => [mod(-x, P), y],
  encode([x, y]) { const b = le(y); if (x & 1n) b[31] |= 0x80; return b; },
  /** Refuses what RFC 8032 refuses, and every point outside the prime-order group. */
  decode(b) {
    if (b.length !== 32) throw new Error("length");
    const c = Buffer.from(b), sign = BigInt(c[31] >> 7);
    c[31] &= 0x7f;
    const y = fromLe(c);
    if (y >= P) throw new Error("not canonical");
    const u = mod(y * y - 1n, P), v = mod(D * y * y + 1n, P), x2 = u * inv(v, P) % P;
    let x = pow(x2, (P + 3n) / 8n, P);
    if (mod(x * x - x2, P) !== 0n) x = x * pow(2n, (P - 1n) / 4n, P) % P;
    if (mod(x * x - x2, P) !== 0n) throw new Error("not on the curve");
    if (x === 0n && sign) throw new Error("not canonical");
    if ((x & 1n) !== sign) x = P - x;
    const pt = [x, y];
    if (pt[0] === 0n || times(ed, ed.order, pt)[0] !== 0n || times(ed, ed.order, pt)[1] !== 1n) throw new Error("not in the group");
    return pt;
  },
};
ed.G = ed.decode(bytes("5866666666666666666666666666666666666666666666666666666666666666"));
ed.M = ed.decode(bytes("d048032c6ea0b6d697ddc2e86bda85a33adac920f1bf18e1b0c6d166a5cecdaf"));
ed.N = ed.decode(bytes("d3bfb518f44f3430f29d0c92af503865a1ed3281dc69b35dd868ba85f886c4ab"));

const lv = (b) => { const n = Buffer.alloc(8); n.writeBigUInt64LE(BigInt(b.length)); return Buffer.concat([n, b]); };
const share = (secret, w, point) => ed.encode(ed.add(times(ed, secret, ed.G), times(ed, w, point)));

/**
 * Answers pair/start and pair/finish as the Station does: a wrong code, a CA
 * other than its own, or a changed key or label all end in 403, and only a
 * right `cA` gets `cB`. `answer(path, body)` returns `{ status, value }`, or
 * null for another path. `onPaired(publicKeyHex, label)` gives the 201's own
 * fields.
 */
export function fakePairingStation({ code, caSha256, onPaired }) {
  const w = mod(BigInt(`0x${hex(sha512(text(`oceanmail-pairing-1\0${code}`)))}`), ed.order);
  const open = new Map();
  const refused = { status: 403, value: { error: "pairing_rejected" } };
  return function answer(path, body) {
    if (path === "/api/v1/devices/pair/start") {
      if (body.slot !== code.slice(0, 2)) return refused;
      const secret = mod(BigInt(`0x${hex(randomBytes(64))}`), ed.order);
      const pA = bytes(body.pA), pB = share(secret, w, ed.N);
      const K = ed.encode(times(ed, ed.h * secret, ed.add(ed.decode(pA), ed.neg(times(ed, w, ed.M)))));
      const id = `x${open.size}`, pairingId = "0f8fad5b-d9cb-469f-a165-70867728950e";
      const TT = Buffer.concat([bytes(body.public_key), bytes(caSha256), pA, pB, K, le(w).reverse()].map(lv));
      const aad = Buffer.concat(["oceanmail-pairing-1", pairingId, body.label].map((s) => lv(text(s))));
      const kc = Buffer.from(hkdfSync("sha256", sha256(TT).subarray(16), Buffer.alloc(0),
        Buffer.concat([text("ConfirmationKeys"), aad]), 32));
      const mac = (key) => createHmac("sha256", key).update(TT).digest("hex");
      open.set(id, { cA: mac(kc.subarray(0, 16)), cB: mac(kc.subarray(16)), publicKey: body.public_key,
        label: body.label });
      return { status: 200, value: { exchange_id: id, pairing_id: pairingId, ca_sha256: caSha256, pB: hex(pB) } };
    }
    if (path === "/api/v1/devices/pair/finish") {
      const exchange = open.get(body.exchange_id);
      open.delete(body.exchange_id);
      if (!exchange || exchange.cA !== body.cA) return refused;
      return { status: 201, value: { ...onPaired(exchange.publicKey, exchange.label), cB: exchange.cB } };
    }
    return null;
  };
}
