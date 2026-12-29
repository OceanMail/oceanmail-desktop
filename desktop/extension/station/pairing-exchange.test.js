import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodePoint, startPairingExchange } from "./pairing-exchange.js";

const contract = JSON.parse(readFileSync(new URL("./test-support/pairing-exchange-vectors.json", import.meta.url), "utf8"));
const bytes = (hex) => Uint8Array.from(Buffer.from(hex, "hex"));

// The vector's own scalar instead of a random one, as 64 big-endian bytes.
const start = (v) => startPairingExchange({
  code: v.code_typed, deviceKey: bytes(v.device_public_key), caSha256: bytes(v.device.ca_sha256), label: v.label,
  randomBytes: (n) => {
    assert.equal(n, 64);
    return Uint8Array.from([...new Uint8Array(32), ...bytes(v.device.secret_scalar_le).reverse()]);
  }
});

for (const v of contract.vectors) {
  test(`pairing exchange, contract vector: ${v.name}`, async () => {
    const exchange = await start(v);
    assert.equal(exchange.slot, v.code_typed.slice(0, 2).toUpperCase());
    assert.equal(exchange.share, v.pA);
    const { confirmation, check } = await exchange.confirm({ pairingId: v.pairing_id, share: v.pB });
    assert.equal(confirmation, v.device.cA);
    assert.equal(confirmation === v.station.cA, v.pairs);
    check(v.device.cB);
    if (v.pairs) check(v.station.cB);
    else assert.throws(() => check(v.station.cB), { code: "exchange_refused" });
  });
}

test("the pairing id and the label are bound to the exchange", async () => {
  const v = contract.vectors[0];
  const other = await (await start(v)).confirm({ pairingId: `${v.pairing_id}x`, share: v.pB });
  assert.throws(() => other.check(v.station.cB), { code: "exchange_refused" });
  const renamed = await (await start({ ...v, label: "Somebody else" })).confirm({ pairingId: v.pairing_id, share: v.pB });
  assert.notEqual(renamed.confirmation, v.station.cA);
  assert.throws(() => renamed.check(v.station.cB), { code: "exchange_refused" });
});

test("a Station's share outside the group, or no share, is refused", async () => {
  const exchange = await start(contract.vectors[0]);
  assert.ok(contract.refused_points.length >= 7);
  for (const share of [...contract.refused_points, "", null, "zz".repeat(32), contract.vectors[0].pB.slice(2)]) {
    await assert.rejects(exchange.confirm({ pairingId: "p", share }), { code: "invalid_response" }, String(share));
  }
  assert.throws(() => decodePoint(new Uint8Array(31)), { code: "invalid_response" });
});

test("a Station that proves nothing is refused", async () => {
  const v = contract.vectors[0];
  const { check, confirmation } = await (await start(v)).confirm({ pairingId: v.pairing_id, share: v.pB });
  // Its own confirmation sent back is no proof either.
  for (const answer of [undefined, null, "", "00".repeat(32), confirmation, v.station.cB.slice(2)]) {
    assert.throws(() => check(answer), { code: "exchange_refused" });
  }
});

test("each exchange has its own share, and a bad code or key starts none", async () => {
  const v = contract.vectors[0];
  const args = { code: v.code_typed, deviceKey: bytes(v.device_public_key), caSha256: bytes(v.device.ca_sha256), label: v.label };
  const [a, b] = await Promise.all([startPairingExchange(args), startPairingExchange(args)]);
  assert.notEqual(a.share, b.share);
  decodePoint(bytes(a.share));
  assert.ok(!JSON.stringify(a).includes(v.code_typed.slice(6)));
  await assert.rejects(startPairingExchange({ ...args, code: "ABCDE" }), { code: "invalid_code" });
  await assert.rejects(startPairingExchange({ ...args, caSha256: v.device.ca_sha256 }), TypeError);
});
