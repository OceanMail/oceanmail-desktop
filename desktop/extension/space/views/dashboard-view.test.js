import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mountDashboardView, readDashboardStation, setDashboardPreview } from "./dashboard-view.js";

// Reproduces a stale-async-response race: `renderStationDashboardSection`
// (space.js) can call this again (the user re-clicks the Watch/Dashboard
// toggle) before a prior call's Station read has resolved. Without the
// `isCurrent` guard, a slower, now-superseded call could overwrite a more
// recent render with stale data once its own read finally resolved.
//
// DT-25: the Dashboard reads only through the paired device client. These
// tests pass a fake client and fail any direct fetch.

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;
const originalWarn = console.warn;
const LOADING_HTML = `<h1>Dashboard</h1><p class="placeholder-copy">Loading Station state…</p>`;
const LINK = Object.freeze({ observed_at_unix: 1_000 });

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
  console.warn = originalWarn;
  setDashboardPreview(false);
});

function stubDom() {
  // `escapeHtml` in dashboard-view.js needs a `document.createElement` that
  // round-trips `textContent` through `innerHTML` well enough for a plain
  // string; this minimal stub does not escape, which is fine — these tests
  // only inspect which branch rendered, not exact HTML-escaping output.
  globalThis.document = {
    createElement: () => {
      const el = { _text: "" };
      Object.defineProperty(el, "textContent", {
        set(value) {
          this._text = value;
        }
      });
      Object.defineProperty(el, "innerHTML", { get() { return this._text; } });
      return el;
    }
  };
}

// Any direct network read from the Dashboard is a DT-25 regression.
function forbidFetch() {
  const calls = [];
  globalThis.fetch = async (...args) => {
    calls.push(args);
    throw new Error("the Dashboard must not fetch directly");
  };
  return calls;
}

function fakeClient(link = async () => LINK) {
  const client = { calls: 0 };
  client.link = () => {
    client.calls++;
    return link();
  };
  return client;
}

function coded(code) {
  return Object.assign(new Error(code), { code });
}

test("a render already superseded before it starts writes nothing and reads nothing", async () => {
  // Codex review finding on oceanmail-desktop#1: checking `isCurrent()` only
  // after the read still let an already-stale call (e.g. one still
  // awaiting `preferences.load()` in space.js while a newer call finished
  // first) stomp a correct, already-rendered view with its own "Loading…"
  // placeholder — which then never gets replaced, since that stale call's
  // own post-read check correctly stops it from writing again.
  stubDom();
  forbidFetch();
  const client = fakeClient();
  const container = { innerHTML: "already showing a completed, current render" };

  await mountDashboardView(container, () => false, { statusClient: client });

  assert.equal(
    container.innerHTML,
    "already showing a completed, current render",
    "a call that is stale before it even starts must not touch the DOM at all"
  );
  assert.equal(client.calls, 0);
});

test("a render that becomes stale only after its Station read resolves still shows its own loading state, never stale final content", async () => {
  stubDom();
  forbidFetch();
  const container = { innerHTML: "" };
  let checks = 0;
  // True on the entry check (so this call proceeds and writes its own
  // loading placeholder), false on every check after — i.e. it is
  // superseded while its read is in flight.
  const isCurrent = () => checks++ === 0;

  await mountDashboardView(container, isCurrent, { statusClient: fakeClient() });

  assert.equal(
    container.innerHTML,
    LOADING_HTML,
    "this call legitimately owned the container when it wrote the placeholder; " +
      "it must not then overwrite a newer call's real content, but its own " +
      "placeholder write was not stale at the time it happened"
  );
});

test("a still-current paired render replaces the loading placeholder with what the Station answered", async () => {
  stubDom();
  const fetches = forbidFetch();
  const client = fakeClient();
  const container = { innerHTML: "" };

  await mountDashboardView(container, () => true, { statusClient: () => client });

  assert.notEqual(container.innerHTML, LOADING_HTML);
  assert.match(container.innerHTML, /Answering \(paired\)/);
  assert.equal(client.calls, 1, "one link read through the paired client");
  assert.equal(fetches.length, 0, "no direct fetch");
});

test("mountDashboardView defaults to current and not paired when given nothing", async () => {
  stubDom();
  const fetches = forbidFetch();
  const container = { innerHTML: "" };

  await mountDashboardView(container);

  assert.notEqual(container.innerHTML, LOADING_HTML);
  assert.match(container.innerHTML, /Not paired/);
  assert.equal(fetches.length, 0);
});

test("not paired: no Station read at all, and no loading placeholder", async () => {
  stubDom();
  const fetches = forbidFetch();
  const writes = [];
  const container = {
    set innerHTML(v) {
      writes.push(v);
    },
    get innerHTML() {
      return writes.at(-1) ?? "";
    }
  };

  await mountDashboardView(container, () => true, { statusClient: () => null });

  assert.equal(fetches.length, 0);
  assert.equal(writes.length, 1, "rendered once, with no loading state");
  assert.match(writes[0], /Not paired/);
  assert.match(writes[0], /reads nothing from the Station/);
});

test("paired, the Station does not answer: Not answering, then last read time once a read has succeeded", async () => {
  stubDom();
  forbidFetch();
  console.warn = () => {};
  let fail = true;
  const client = fakeClient(async () => {
    if (fail) throw coded("connection_failed");
    return LINK;
  });

  const first = { innerHTML: "" };
  await mountDashboardView(first, () => true, { statusClient: client });
  assert.match(first.innerHTML, /Not answering/);
  assert.doesNotMatch(first.innerHTML, /last values read/);

  fail = false;
  await mountDashboardView({ innerHTML: "" }, () => true, { statusClient: client });
  fail = true;
  const third = { innerHTML: "" };
  await mountDashboardView(third, () => true, { statusClient: client });
  assert.match(third.innerHTML, /Not answering/);
  assert.match(third.innerHTML, /The Station did not answer\. Showing the last values read, as of/);
});

test("paired, the Station refuses: Not authorized, and no older values", async () => {
  stubDom();
  forbidFetch();
  console.warn = () => {};
  for (const [code, shown] of [["unauthorized", /\(401\)/], ["forbidden", /station_status_read/]]) {
    const html = { innerHTML: "" };
    await mountDashboardView(html, () => true, { statusClient: fakeClient(async () => { throw coded(code); }) });
    assert.match(html.innerHTML, /Not authorized/, code);
    assert.match(html.innerHTML, shown, code);
  }
});

test("readDashboardStation maps device-client failures like the Watch view", async () => {
  console.warn = () => {};
  const cases = [
    [async () => LINK, "ok"],
    [async () => { throw coded("connection_failed"); }, "unreachable"],
    [async () => { throw coded("invalid_response"); }, "error"],
    [async () => { throw new Error("bad key"); }, "local"]
  ];
  for (const [link, state] of cases) {
    const result = await readDashboardStation(fakeClient(link));
    assert.equal(result.state, state);
  }
});

test("the Dashboard view imports no loopback Station client", async () => {
  const source = await readFile(new URL("./dashboard-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /station-client\.js|Implemented\./);
  assert.doesNotMatch(source, /\bfetch\(/);
});
