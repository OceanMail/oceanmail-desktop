import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Implemented, NotYetAvailable } from "./station-client.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(status, body) {
  globalThis.fetch = async (url) => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    json: async () => body
  });
}

test("Implemented.health calls GET /api/v1/health and returns parsed JSON", async () => {
  let requestedUrl;
  globalThis.fetch = async (url, options) => {
    requestedUrl = url;
    assert.equal(options.method, "GET");
    return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
  };

  const result = await Implemented.health("http://127.0.0.1:8080");

  assert.equal(requestedUrl, "http://127.0.0.1:8080/api/v1/health");
  assert.deepEqual(result, { status: "ok" });
});

test("Implemented.health uses the default base URL when none is given", async () => {
  let requestedUrl;
  globalThis.fetch = async (url) => {
    requestedUrl = url;
    return { ok: true, status: 200, json: async () => ({}) };
  };

  await Implemented.health();

  assert.equal(requestedUrl, "http://127.0.0.1:8080/api/v1/health");
});

// #177: since Station #116, GET /api/v1/station needs a station_status_read
// credential and answers 401 without one, so the unauthenticated identity
// read is gone.
test("Implemented has no unauthenticated identity read", () => {
  assert.equal(Implemented.station, undefined);
});

// #110: the queue, queue history, queue observer and storage security
// loopback reads had no caller and are gone, and the identity read went in
// #177. Only the development health read used by the Station page's opt-in
// development panel remains.
test("Implemented keeps only the development health read", () => {
  assert.deepEqual(Object.keys(Implemented), ["health"]);
});

// #110: the paired device client is the normal path. The only non-test
// module allowed to use the unauthenticated loopback reads is the Station
// page, for its opt-in development panel.
test("no extension module outside the Station page's development panel uses Implemented", async () => {
  const extensionRoot = fileURLToPath(new URL("..", import.meta.url));
  const allowed = new Set([
    "space/views/station-view.js", // "Development: check a Station on this computer"
    "station/station-client.js"
  ]);
  const files = await readdir(extensionRoot, { recursive: true });
  const callers = [];
  for (const rel of files) {
    const posix = rel.split(sep).join("/");
    if (!posix.endsWith(".js") || posix.endsWith(".test.js")) continue;
    if (posix.split("/").includes("node_modules")) continue;
    const source = await readFile(join(extensionRoot, rel), "utf8");
    if (/\bImplemented\s*[.[]|\{[^}]*\bImplemented\b[^}]*\}\s*from/.test(source)) callers.push(posix);
  }
  assert.deepEqual(callers.filter((f) => !allowed.has(f)), []);
});

test("Implemented.health throws with the HTTP status on a non-ok response", async () => {
  mockFetch(503, {});

  await assert.rejects(
    () => Implemented.health("http://127.0.0.1:8080"),
    /HTTP 503/
  );
});

test("Implemented.health's HTTP error carries the status, so a 401 can be stated in words", async () => {
  mockFetch(401, {});

  await assert.rejects(
    () => Implemented.health("http://127.0.0.1:8080"),
    (err) => err.status === 401 && /HTTP 401/.test(err.message)
  );
});

test("Implemented.health bounds its request with an AbortSignal so a hung Station cannot hang the caller forever", async () => {
  let requestedSignal;
  globalThis.fetch = async (url, options) => {
    requestedSignal = options.signal;
    return { ok: true, status: 200, json: async () => ({}) };
  };

  await Implemented.health("http://127.0.0.1:8080");

  assert.ok(requestedSignal instanceof AbortSignal, "getJson must pass an AbortSignal to fetch");
});

test("Implemented.health surfaces a clear timeout message instead of a raw AbortError", async () => {
  globalThis.fetch = async () => {
    const timeoutError = new Error("The operation was aborted due to timeout");
    timeoutError.name = "TimeoutError";
    throw timeoutError;
  };

  await assert.rejects(
    () => Implemented.health("http://127.0.0.1:8080"),
    (err) => err.code === "timeout" && /did not respond within \d+ms/.test(err.message)
  );
});

// #354: the signal also aborts reading the body. A Station that sends its
// headers and then stalls must read as "timeout", not as unreachable.
test("Implemented.health gives the same timeout error when the body stalls after the headers", async () => {
  globalThis.fetch = async (url, options) => ({
    ok: true,
    status: 200,
    json: () => new Promise((resolve, reject) => {
      assert.ok(options.signal instanceof AbortSignal);
      const timeoutError = new Error("The operation was aborted due to timeout");
      timeoutError.name = "TimeoutError";
      reject(timeoutError);
    })
  });

  await assert.rejects(
    () => Implemented.health("http://127.0.0.1:8080"),
    (err) => err.code === "timeout" && /did not respond within \d+ms/.test(err.message)
  );
});

// Seen in Thunderbird 140.7.1 (review of #354): a body cut off by
// AbortSignal.timeout() rejects with AbortError, not with TimeoutError.
test("Implemented.health gives the timeout error when Thunderbird reports the stalled body as AbortError", async () => {
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => AbortSignal.abort(new DOMException("timed out", "TimeoutError"));
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => { throw new DOMException("The operation was aborted. ", "AbortError"); }
  });
  try {
    await assert.rejects(() => Implemented.health("http://127.0.0.1:8080"), (err) => err.code === "timeout");
  } finally {
    AbortSignal.timeout = realTimeout;
  }
});

// An AbortError while the request's own timeout has not fired is not a
// timeout: it is rethrown as it came.
test("Implemented.health rethrows an AbortError that its own timeout did not cause", async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => { throw new DOMException("aborted elsewhere", "AbortError"); }
  });
  await assert.rejects(
    () => Implemented.health("http://127.0.0.1:8080"),
    (err) => err.name === "AbortError" && err.code !== "timeout"
  );
});

test("Implemented.health rethrows a body that is not JSON unchanged", async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => { throw new SyntaxError("Unexpected token < in JSON"); }
  });

  await assert.rejects(
    () => Implemented.health("http://127.0.0.1:8080"),
    (err) => err instanceof SyntaxError && err.code === undefined
  );
});

test("Implemented.health rethrows a non-timeout fetch error unchanged", async () => {
  globalThis.fetch = async () => {
    throw new Error("network unreachable");
  };

  await assert.rejects(
    () => Implemented.health("http://127.0.0.1:8080"),
    /network unreachable/
  );
});

test("NotYetAvailable functions all reject without calling fetch", async () => {
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    throw new Error("fetch should not be called");
  };

  const capabilities = [
    "authenticate",
    "availableManifest",
    "submitOutboundMessage",
    "budgets"
  ];

  // #340: Emergency left Desktop, and with it the Emergency submission.
  assert.deepEqual(Object.keys(NotYetAvailable).sort(), [...capabilities].sort());
  for (const capability of capabilities) {
    await assert.rejects(
      () => NotYetAvailable[capability](),
      /does not yet expose/
    );
  }
  assert.equal(fetchCalled, false);
});
