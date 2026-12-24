// Tests for the CI-only Marionette client (#306). They run it against a fake
// Marionette server in this process, so no Thunderbird is needed.

import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";

import { MarionetteError, connect, parsePackets } from "./marionette-client.mjs";

const packet = (value) => {
  const body = JSON.stringify(value);
  return `${Buffer.byteLength(body)}:${body}`;
};

const HELLO = { applicationType: "gecko", marionetteProtocol: 3 };

// A fake Marionette server. It sends the hello packet, then hands each batch
// of `batchSize` commands to `respond`, which returns the raw string to write
// back (or null to write nothing). `received` collects every command.
async function fakeServer({ respond, batchSize = 1, hello = HELLO } = {}) {
  const received = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write(packet(hello));
    let buffer = Buffer.alloc(0);
    let batch = [];
    socket.on("data", async (chunk) => {
      let commands;
      [commands, buffer] = parsePackets(Buffer.concat([buffer, chunk]));
      for (const command of commands) {
        received.push(command);
        batch.push(command);
        if (batch.length < batchSize) continue;
        const out = await respond(batch.splice(0), socket);
        if (out != null) socket.write(out);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    received,
    close: () => {
      for (const s of sockets) s.destroy();
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

const ok = (result) => (batch) => batch.map(([, id]) => packet([1, id, null, result])).join("");

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("parsePackets: whole, split and multiple packets", () => {
  const two = Buffer.from(packet([1, 1, null, {}]) + packet([1, 2, null, { value: "é" }]));
  const [packets, rest] = parsePackets(two);
  assert.deepEqual(packets, [[1, 1, null, {}], [1, 2, null, { value: "é" }]]);
  assert.equal(rest.length, 0);

  const half = two.subarray(0, 7);
  const [none, kept] = parsePackets(half);
  assert.deepEqual(none, []);
  assert.equal(kept.toString(), half.toString());

  assert.throws(() => parsePackets(Buffer.from("x1:{}")), /bad Marionette packet length/);
});

test("parsePackets counts the length in bytes, not characters", () => {
  const body = JSON.stringify({ subject: "Grüße ⛵" });
  const raw = Buffer.from(`${Buffer.byteLength(body)}:${body}`);
  assert.notEqual(Buffer.byteLength(body), body.length);
  assert.deepEqual(parsePackets(raw)[0], [{ subject: "Grüße ⛵" }]);
});

test("connect reads the hello packet and sends commands as [0, id, name, params]", async (t) => {
  const server = await fakeServer({ respond: ok({ value: 42 }) });
  t.after(server.close);
  const client = await connect({ port: server.port, timeoutMs: 2_000 });
  assert.deepEqual(client.hello, HELLO);

  await client.newSession({ acceptInsecureCerts: true });
  await client.setContext("chrome");
  assert.equal(await client.executeScript("return arguments[0] * 2;", [21]), 42);
  await client.deleteSession();
  client.close();

  assert.deepEqual(server.received, [
    [0, 1, "WebDriver:NewSession", { capabilities: { acceptInsecureCerts: true } }],
    [0, 2, "Marionette:SetContext", { value: "chrome" }],
    [0, 3, "WebDriver:ExecuteScript", { script: "return arguments[0] * 2;", args: [21] }],
    [0, 4, "WebDriver:DeleteSession", {}]
  ]);
});

test("a reply split across TCP chunks is put back together", async (t) => {
  const server = await fakeServer({
    respond: async ([[, id]], socket) => {
      const raw = Buffer.from(packet([1, id, null, { value: "split ✓" }]));
      for (const byte of raw) {
        socket.write(Buffer.from([byte]));
        await new Promise((r) => setImmediate(r));
      }
      return null;
    }
  });
  t.after(server.close);
  const client = await connect({ port: server.port, timeoutMs: 2_000 });
  assert.equal(await client.executeScript("return 1;"), "split ✓");
  client.close();
});

test("two replies in one chunk both reach their commands", async (t) => {
  const server = await fakeServer({
    batchSize: 2,
    respond: (batch) => batch.map(([, id]) => packet([1, id, null, { value: `reply ${id}` }])).join("")
  });
  t.after(server.close);
  const client = await connect({ port: server.port, timeoutMs: 2_000 });
  const [first, second] = await Promise.all([client.executeScript("a"), client.executeScript("b")]);
  assert.deepEqual([first, second], ["reply 1", "reply 2"]);
  client.close();
});

test("an error reply throws a MarionetteError with the error name and message", async (t) => {
  const server = await fakeServer({
    respond: ([[, id]]) =>
      packet([1, id, { error: "unsupported operation", message: "System access is required", stacktrace: "" }, null])
  });
  t.after(server.close);
  const client = await connect({ port: server.port, timeoutMs: 2_000 });
  await assert.rejects(client.setContext("chrome"), (err) => {
    assert.ok(err instanceof MarionetteError);
    assert.equal(err.name, "MarionetteError");
    assert.equal(err.command, "Marionette:SetContext");
    assert.equal(err.error, "unsupported operation");
    assert.match(err.message, /Marionette:SetContext: unsupported operation: System access is required/);
    return true;
  });
  client.close();
});

test("a reply for the wrong message id is an error", async (t) => {
  const server = await fakeServer({ respond: ([[, id]]) => packet([1, id + 7, null, {}]) });
  t.after(server.close);
  const client = await connect({ port: server.port, timeoutMs: 2_000 });
  await assert.rejects(client.newSession(), /reply for message 8, expected 1/);
  client.close();
});

test("a malformed packet rejects the pending command", async (t) => {
  const server = await fakeServer({ respond: () => "nonsense:{}" });
  t.after(server.close);
  const client = await connect({ port: server.port, timeoutMs: 2_000 });
  await assert.rejects(client.newSession(), /bad Marionette packet length/);
});

test("a closed connection rejects the pending command and later ones", async (t) => {
  const server = await fakeServer({
    respond: (batch, socket) => {
      socket.destroy();
      return null;
    }
  });
  t.after(server.close);
  const client = await connect({ port: server.port, timeoutMs: 2_000 });
  await assert.rejects(client.newSession(), /Marionette connection closed/);
  await assert.rejects(client.setContext("chrome"), /Marionette connection closed/);
});

test("connect retries until Thunderbird listens", async (t) => {
  const port = await freePort();
  let server;
  setTimeout(() => {
    server = net.createServer((socket) => socket.write(packet(HELLO)));
    server.listen(port, "127.0.0.1");
  }, 150);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = await connect({ port, timeoutMs: 3_000, retryMs: 50 });
  assert.deepEqual(client.hello, HELLO);
  client.close();
});

test("connect gives up after the timeout", async () => {
  const port = await freePort();
  const started = Date.now();
  await assert.rejects(connect({ port, timeoutMs: 300, retryMs: 50 }), new RegExp(`Marionette not reachable on 127.0.0.1:${port}`));
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 250 && elapsed < 2_000, `gave up after ${elapsed} ms`);
});
