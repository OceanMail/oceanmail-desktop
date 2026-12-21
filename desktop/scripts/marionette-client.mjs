// CI-only: a minimal Marionette client for scripts that ask a running
// OceanMail Desktop something from its chrome (system) context (#305, #306;
// first used by the #292 macOS Dock trial). Not part of the product and not
// packaged.
//
// Thunderbird must be started with `-marionette -remote-allow-system-access`
// (Gecko 153 lets Marionette into the chrome context only with the second
// flag). Wire format: every packet is `<byte length>:<JSON>`. The server
// first sends a hello packet; commands are `[0, id, name, params]` and
// replies `[1, id, error, result]`.

import net from "node:net";

export class MarionetteError extends Error {
  constructor(command, error) {
    super(`${command}: ${error?.error}: ${error?.message}`);
    this.name = "MarionetteError";
    this.command = command;
    this.error = error?.error;
  }
}

// Splits a byte stream into packets. Returns [packets, rest]; a packet split
// across chunks stays in `rest` until the next chunk completes it.
export function parsePackets(buffer) {
  const packets = [];
  let rest = buffer;
  for (;;) {
    const colon = rest.indexOf(":");
    if (colon < 0) break;
    const length = Number(rest.subarray(0, colon).toString());
    if (!Number.isInteger(length) || length < 0) throw new Error(`bad Marionette packet length: ${rest.subarray(0, colon)}`);
    if (rest.length < colon + 1 + length) break;
    packets.push(JSON.parse(rest.subarray(colon + 1, colon + 1 + length).toString()));
    rest = rest.subarray(colon + 1 + length);
  }
  return [packets, rest];
}

function connectOnce(host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

// Connects, retrying while Thunderbird is still starting, until `timeoutMs`.
export async function connect({ host = "127.0.0.1", port = 2828, timeoutMs = 60_000, retryMs = 1_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let socket;
  for (;;) {
    try {
      socket = await connectOnce(host, port);
      break;
    } catch (err) {
      if (Date.now() + retryMs > deadline) throw new Error(`Marionette not reachable on ${host}:${port}: ${err.message}`);
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }

  let buffer = Buffer.alloc(0);
  const waiting = [];
  const queued = [];
  let failure = null;
  const deliver = (packet) => {
    const w = waiting.shift();
    if (w) w.resolve(packet); else queued.push(packet);
  };
  const fail = (err) => {
    failure = err;
    for (const w of waiting.splice(0)) w.reject(err);
  };
  socket.on("data", (chunk) => {
    try {
      let packets;
      [packets, buffer] = parsePackets(Buffer.concat([buffer, chunk]));
      packets.forEach(deliver);
    } catch (err) {
      fail(err);
      socket.destroy();
    }
  });
  socket.on("error", fail);
  socket.on("close", () => fail(failure || new Error("Marionette connection closed")));
  const next = () => {
    if (queued.length) return Promise.resolve(queued.shift());
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  };

  const hello = await next();
  let messageId = 0;
  async function send(name, params = {}) {
    const id = ++messageId;
    const body = JSON.stringify([0, id, name, params]);
    const reply = next();
    socket.write(`${Buffer.byteLength(body)}:${body}`);
    const [, replyId, error, result] = await reply;
    if (replyId !== id) throw new Error(`${name}: reply for message ${replyId}, expected ${id}`);
    if (error) throw new MarionetteError(name, error);
    return result;
  }

  return {
    hello,
    send,
    newSession: (capabilities = {}) => send("WebDriver:NewSession", { capabilities }),
    setContext: (value) => send("Marionette:SetContext", { value }),
    // Resolves to the script's return value.
    executeScript: async (script, args = []) => (await send("WebDriver:ExecuteScript", { script, args }))?.value,
    deleteSession: () => send("WebDriver:DeleteSession", {}),
    close: () => socket.end()
  };
}
