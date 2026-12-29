// The device's half of the pairing-code exchange (ADR-013 owner amendments
// 2026-12-22/23, section A; Station issue 782). The code is never sent: the
// device and the Station each prove that they know it, and that they see the
// same Station CA and the same device key, with SPAKE2 (RFC 9382) on
// edwards25519 with SHA-256, HKDF and HMAC. A relay with a CA of its own, or
// a wrong code, ends in `exchange_refused` and tells the other side no more
// than that its one guess was wrong.
//
// The point arithmetic uses BigInt, so its time depends on the secrets. That
// is accepted here: a code works once and for 5 minutes, and each exchange
// has a fresh random scalar.
//
// test-support/pairing-exchange-vectors.json is the contract with the Station: both must
// reproduce it.

import { failure, normalizePairingCode } from "./pairing-code.js";

const DOMAIN = "oceanmail-pairing-1";
// The Station finds the pending code by its first characters.
const SLOT_LENGTH = 2;

const P = 2n ** 255n - 19n;
const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const COFACTOR = 8n;

const mod = (a, m = P) => { const r = a % m; return r < 0n ? r + m : r; };

function power(base, exponent) {
  let result = 1n;
  for (let b = mod(base), e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = result * b % P;
    b = b * b % P;
  }
  return result;
}

const inverse = (a) => power(a, P - 2n);
const D = mod(-121665n * inverse(121666n));
const ROOT_OF_MINUS_ONE = power(2n, (P - 1n) / 4n);

// Points are [X, Y, Z, T] with x = X/Z, y = Y/Z and T = XY/Z (RFC 8032,
// section 5.1.4). The addition holds for every pair of points.
const NEUTRAL = [0n, 1n, 1n, 0n];

function add([x1, y1, z1, t1], [x2, y2, z2, t2]) {
  const a = mod((y1 - x1) * (y2 - x2));
  const b = mod((y1 + x1) * (y2 + x2));
  const c = mod(2n * D * t1 % P * t2);
  const d = mod(2n * z1 * z2);
  const e = b - a, f = d - c, g = d + c, h = b + a;
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}

const negate = ([x, y, z, t]) => [mod(-x), y, z, mod(-t)];

function multiply(scalar, point) {
  let result = NEUTRAL;
  for (let k = scalar, p = point; k > 0n; k >>= 1n) {
    if (k & 1n) result = add(result, p);
    p = add(p, p);
  }
  return result;
}

const isNeutral = ([x, y, z]) => x === 0n && y === z;

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const HEX64 = /^[0-9a-f]{64}$/;

function unhex(text) {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const bigEndian = (n) => unhex(n.toString(16).padStart(64, "0"));
const toNumber = (bytes) => BigInt(`0x${hex(bytes)}`);

function encodePoint([x, y, z]) {
  const scale = inverse(z);
  const out = bigEndian(mod(y * scale)).reverse();
  if (mod(x * scale) & 1n) out[31] |= 0x80;
  return out;
}

// Refuses what RFC 8032 refuses (section 5.1.3), the neutral element, and
// every point outside the prime-order group (RFC 9382, section 7).
export function decodePoint(bytes) {
  const refuse = () => { throw failure("invalid_response"); };
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) refuse();
  const reversed = Uint8Array.from(bytes).reverse();
  const sign = BigInt(reversed[0] >> 7);
  reversed[0] &= 0x7f;
  const y = toNumber(reversed);
  if (y >= P) refuse();
  const square = mod((y * y - 1n) * inverse(D * y * y + 1n));
  let x = power(square, (P + 3n) / 8n);
  if (mod(x * x) !== square) x = mod(x * ROOT_OF_MINUS_ONE);
  if (mod(x * x) !== square || x === 0n) refuse();
  if ((x & 1n) !== sign) x = P - x;
  const point = [x, y, 1n, mod(x * y)];
  if (!isNeutral(multiply(ORDER, point))) refuse();
  return point;
}

const BASE = decodePoint(unhex("5866666666666666666666666666666666666666666666666666666666666666"));
// RFC 9382, section 6.
const M = decodePoint(unhex("d048032c6ea0b6d697ddc2e86bda85a33adac920f1bf18e1b0c6d166a5cecdaf"));
const N = decodePoint(unhex("d3bfb518f44f3430f29d0c92af503865a1ed3281dc69b35dd868ba85f886c4ab"));

const utf8 = (text) => new TextEncoder().encode(text);

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

// Each part after its length in 8 little-endian bytes (RFC 9382, section 3.2).
function lengthPrefixed(...parts) {
  return concat(...parts.flatMap((part) => {
    const length = new Uint8Array(8);
    new DataView(length.buffer).setBigUint64(0, BigInt(part.length), true);
    return [length, part];
  }));
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

/**
 * Starts an exchange with the code that the user typed.
 *
 * `deviceKey` (32 bytes) is this device's Ed25519 public key. `caSha256` (32
 * bytes) is the hash of the CA certificate that this device received and
 * would trust, never a hash that the other side sent.
 *
 * Send `slot`, `share` and the label. `confirm(answer)` takes the Station's
 * `{ pairingId, share }` and returns `{ confirmation, check }`. Send the
 * confirmation; `check(hex)` throws unless the Station's own confirmation
 * proves that it knows the code. The pairing counts only after that.
 */
export async function startPairingExchange({ code, deviceKey, caSha256, label,
  subtle = globalThis.crypto.subtle,
  randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) }) {
  for (const value of [deviceKey, caSha256]) {
    if (!(value instanceof Uint8Array) || value.length !== 32) throw new TypeError("32 bytes needed");
  }
  const typed = normalizePairingCode(code);
  const digest = async (name, bytes) => new Uint8Array(await subtle.digest(name, bytes));
  // No memory-hard function: the code is random and short-lived, and the
  // exchange gives nothing to guess against offline.
  const w = mod(toNumber(await digest("SHA-512", utf8(`${DOMAIN}\0${typed}`))), ORDER);
  const x = mod(toNumber(randomBytes(64)), ORDER);
  const share = encodePoint(add(multiply(x, BASE), multiply(w, M)));

  async function confirm({ pairingId, share: stationShare }) {
    if (typeof pairingId !== "string" || typeof stationShare !== "string" || !HEX64.test(stationShare)) {
      throw failure("invalid_response");
    }
    const theirs = unhex(stationShare);
    const secret = multiply(COFACTOR * x, add(decodePoint(theirs), negate(multiply(w, N))));
    const transcript = lengthPrefixed(deviceKey, caSha256, share, theirs, encodePoint(secret), bigEndian(w));
    // The first half of the hash would be the session key. Nothing uses it:
    // the exchange only proves the code, and TLS carries the rest.
    const confirmationSecret = (await digest("SHA-256", transcript)).slice(16);
    const info = concat(utf8("ConfirmationKeys"), lengthPrefixed(utf8(DOMAIN), utf8(pairingId), utf8(label)));
    const keys = new Uint8Array(await subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info },
      await subtle.importKey("raw", confirmationSecret, "HKDF", false, ["deriveBits"]), 256));
    const mac = async (key) => new Uint8Array(await subtle.sign("HMAC",
      await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), transcript));
    const expected = await mac(keys.slice(16));
    return Object.freeze({
      confirmation: hex(await mac(keys.slice(0, 16))),
      check(stationConfirmation) {
        if (typeof stationConfirmation !== "string" || !HEX64.test(stationConfirmation) ||
            !equal(unhex(stationConfirmation), expected)) {
          throw failure("exchange_refused");
        }
      }
    });
  }

  return Object.freeze({ slot: typed.slice(0, SLOT_LENGTH), share: hex(share), confirm });
}
