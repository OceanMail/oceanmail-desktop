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
const LINK = Object.freeze({ observed_at_unix: 1_000 });

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
  console.warn = originalWarn;
  setDashboardPreview(false);
});

// A minimal DOM (#114): the view builds nodes with createElement,
// createElementNS, createTextNode, textContent, setAttribute, appendChild
// and replaceChildren only. Nothing here parses markup, so a view that wrote
// innerHTML would show no text and fail.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.className = "";
    this.textContent = "";
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.listeners = {};
    this.writes = 0;
  }
  get firstChild() { return this.children[0] ?? null; }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; this.writes++; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
}

function stubDom() {
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (ns, tag) => new Element(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text), children: [] })
  };
  return new Element("section");
}

function descendants(node) {
  return (node.children ?? []).flatMap((child) => [child, ...descendants(child)]);
}

// Text a reader would get, in document order, with whitespace collapsed.
function text(container) {
  return descendants(container).map((node) => node.textContent).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function isLoading(container) {
  return container.children.length === 2 &&
    container.children[0].tag === "h1" &&
    container.children[0].textContent === "Dashboard" &&
    container.children[1].className === "placeholder-copy" &&
    container.children[1].textContent === "Loading Station state…";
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
  const container = stubDom();
  forbidFetch();
  const client = fakeClient();
  const current = { tag: "p", textContent: "already showing a completed, current render" };
  container.replaceChildren(current);
  container.writes = 0;

  await mountDashboardView(container, () => false, { statusClient: client });

  assert.deepEqual(container.children, [current], "a call that is stale before it even starts must not touch the DOM at all");
  assert.equal(container.writes, 0);
  assert.equal(client.calls, 0);
});

test("a render that becomes stale only after its Station read resolves still shows its own loading state, never stale final content", async () => {
  const container = stubDom();
  forbidFetch();
  let checks = 0;
  // True on the entry check (so this call proceeds and writes its own
  // loading placeholder), false on every check after — i.e. it is
  // superseded while its read is in flight.
  const isCurrent = () => checks++ === 0;

  await mountDashboardView(container, isCurrent, { statusClient: fakeClient() });

  assert.ok(
    isLoading(container),
    "this call legitimately owned the container when it wrote the placeholder; " +
      "it must not then overwrite a newer call's real content, but its own " +
      "placeholder write was not stale at the time it happened"
  );
});

test("a still-current paired render replaces the loading placeholder with what the Station answered", async () => {
  const container = stubDom();
  const fetches = forbidFetch();
  const client = fakeClient();

  await mountDashboardView(container, () => true, { statusClient: () => client });

  assert.ok(!isLoading(container));
  assert.match(text(container), /Answering \(paired\)/);
  assert.equal(client.calls, 1, "one link read through the paired client");
  assert.equal(fetches.length, 0, "no direct fetch");
});

test("mountDashboardView defaults to current and not paired when given nothing", async () => {
  const container = stubDom();
  const fetches = forbidFetch();

  await mountDashboardView(container);

  assert.ok(!isLoading(container));
  assert.match(text(container), /Not paired/);
  assert.equal(fetches.length, 0);
});

test("not paired: no Station read at all, and no loading placeholder", async () => {
  const container = stubDom();
  const fetches = forbidFetch();

  await mountDashboardView(container, () => true, { statusClient: () => null });

  assert.equal(fetches.length, 0);
  assert.equal(container.writes, 1, "rendered once, with no loading state");
  assert.match(text(container), /Not paired/);
  assert.match(text(container), /reads nothing from the Station/);
});

test("paired, the Station does not answer: Not answering, then last read time once a read has succeeded", async () => {
  forbidFetch();
  console.warn = () => {};
  let fail = true;
  const client = fakeClient(async () => {
    if (fail) throw coded("connection_failed");
    return LINK;
  });

  const first = stubDom();
  await mountDashboardView(first, () => true, { statusClient: client });
  assert.match(text(first), /Not answering/);
  assert.doesNotMatch(text(first), /last values read/);

  fail = false;
  await mountDashboardView(stubDom(), () => true, { statusClient: client });
  fail = true;
  const third = stubDom();
  await mountDashboardView(third, () => true, { statusClient: client });
  assert.match(text(third), /Not answering/);
  assert.match(text(third), /The Station did not answer\. Showing the last values read, as of/);
});

test("paired, the Station refuses: Not authorized, and no older values", async () => {
  forbidFetch();
  console.warn = () => {};
  for (const [code, shown] of [["unauthorized", /\(401\)/], ["forbidden", /station_status_read/]]) {
    const container = stubDom();
    await mountDashboardView(container, () => true, { statusClient: fakeClient(async () => { throw coded(code); }) });
    assert.match(text(container), /Not authorized/, code);
    assert.match(text(container), shown, code);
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

test("the sample preview button re-renders the Dashboard with demo data, and back", async () => {
  const container = stubDom();
  forbidFetch();
  const client = fakeClient();
  await mountDashboardView(container, () => true, { statusClient: client });
  assert.doesNotMatch(text(container), /Demo data/);

  const toggle = () => descendants(container).find((node) => node.attributes?.["data-action"] === "toggle-preview");
  toggle().listeners.click[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(text(container), /Sample preview\./);
  assert.equal(toggle().attributes["aria-pressed"], "true");
  assert.equal(client.calls, 2, "the re-render reads through the pairing again");

  toggle().listeners.click[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotMatch(text(container), /Demo data/);
});
