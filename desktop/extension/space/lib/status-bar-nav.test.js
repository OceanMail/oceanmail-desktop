import test from "node:test";
import assert from "node:assert/strict";
import {
  focusDashboard,
  openDashboard,
  listenForOpenDashboard,
  takePendingOpenDashboard,
  OPEN_DASHBOARD,
  PENDING_KEY,
  PENDING_MAX_AGE_MS
} from "./status-bar-nav.js";

function memoryStore() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); }
  };
}

// A same-origin BroadcastChannel stand-in: a message reaches only the
// listeners registered when it is posted, as with the real one.
function memoryChannelPair() {
  const listeners = [];
  return {
    sender: { postMessage: (data) => listeners.slice().forEach((fn) => fn({ data })) },
    receiver: { addEventListener: (type, fn) => { if (type === "message") listeners.push(fn); } }
  };
}

function fakeElement(tag) {
  const attrs = {};
  return {
    tag, attrs, focused: false, scrolled: false,
    hasAttribute: (k) => k in attrs,
    setAttribute: (k, v) => { attrs[k] = v; },
    scrollIntoView() { this.scrolled = true; },
    focus() { this.focused = true; }
  };
}

function fakeDoc({ section = true, heading = true } = {}) {
  const h1 = fakeElement("h1");
  const sec = fakeElement("div");
  sec.querySelector = () => (heading ? h1 : null);
  return { h1, sec, getElementById: (id) => (section && id === "station-dashboard-section" ? sec : null) };
}

test("focusDashboard moves focus to the Dashboard heading without stealing tab order", () => {
  const doc = fakeDoc();
  assert.equal(focusDashboard(doc), true);
  assert.equal(doc.h1.focused, true);
  assert.equal(doc.h1.scrolled, true);
  assert.equal(doc.h1.attrs.tabindex, "-1");
});

test("focusDashboard falls back to the section, and reports a missing section", () => {
  const noHeading = fakeDoc({ heading: false });
  assert.equal(focusDashboard(noHeading), true);
  assert.equal(noHeading.sec.focused, true);
  assert.equal(focusDashboard(fakeDoc({ section: false })), false);
});

// #354: focus on an element with no name tells a screen reader nothing.
test("focusDashboard names a section it falls back to, and keeps a name it already has", () => {
  const noHeading = fakeDoc({ heading: false });
  focusDashboard(noHeading);
  assert.equal(noHeading.sec.attrs["aria-label"], "Dashboard");

  const named = fakeDoc({ heading: false });
  named.sec.setAttribute("aria-label", "Watch");
  focusDashboard(named);
  assert.equal(named.sec.attrs["aria-label"], "Watch");

  const withHeading = fakeDoc();
  focusDashboard(withHeading);
  assert.equal("aria-label" in withHeading.sec.attrs, false, "a heading names itself; the section gets no label");
});

test("on the Station page the bar focuses the Dashboard and opens nothing", async () => {
  const doc = fakeDoc();
  let opened = 0;
  const posted = [];
  await openDashboard({ page: "station", doc, openStationSpace: async () => { opened++; }, channel: { postMessage: (m) => posted.push(m) } });
  assert.equal(doc.h1.focused, true);
  assert.equal(opened, 0);
  assert.deepEqual(posted, []);
});

test("on other pages the bar opens the Station space, then asks it for the Dashboard", async () => {
  const order = [];
  await openDashboard({
    page: "available", doc: fakeDoc(),
    openStationSpace: async () => { order.push("open"); },
    channel: { postMessage: (m) => order.push(m) }
  });
  assert.deepEqual(order, ["open", { type: OPEN_DASHBOARD }]);
});

test("without a channel the bar still opens the Station space", async () => {
  let opened = 0;
  await openDashboard({ page: "sent", doc: fakeDoc(), openStationSpace: async () => { opened++; }, channel: null });
  assert.equal(opened, 1);
});

test("the Station page focuses the Dashboard only for an open-dashboard request", () => {
  const doc = fakeDoc();
  let handler;
  listenForOpenDashboard({ addEventListener: (type, fn) => { assert.equal(type, "message"); handler = fn; } }, doc);
  handler({ data: { type: "something-else" } });
  handler({ data: null });
  assert.equal(doc.h1.focused, false);
  handler({ data: { type: OPEN_DASHBOARD } });
  assert.equal(doc.h1.focused, true);
});

// Desktop #29: cold start.

test("the bar leaves a pending request before it opens the Station space", async () => {
  const store = memoryStore();
  const order = [];
  await openDashboard({
    page: "available", doc: fakeDoc(), store, now: () => 1000,
    openStationSpace: async () => { order.push(["open", store.getItem(PENDING_KEY)]); },
    channel: { postMessage: (m) => order.push(m) }
  });
  assert.deepEqual(order, [["open", "1000"], { type: OPEN_DASHBOARD }]);
});

test("cold start: the message is lost, and the Station page takes the request after its render", async () => {
  const store = memoryStore();
  const { sender, receiver } = memoryChannelPair();
  // Another page clicks the bar; the Station page isn't listening yet.
  await openDashboard({ page: "sent", doc: fakeDoc(), store, now: () => 5000, openStationSpace: async () => {}, channel: sender });
  // The Station page starts: listener first, Dashboard render later.
  const doc = fakeDoc();
  let ready = false;
  listenForOpenDashboard(receiver, doc, { store, isReady: () => ready });
  assert.equal(doc.h1.focused, false);
  ready = true;
  assert.equal(takePendingOpenDashboard(store, 5000 + 2500), true);
  assert.equal(store.getItem(PENDING_KEY), null, "taken once");
  assert.equal(takePendingOpenDashboard(store, 5000 + 2600), false);
});

test("a message during the render is left for after it, so focus lands on the rendered heading", () => {
  const store = memoryStore();
  store.setItem(PENDING_KEY, "100");
  const { sender, receiver } = memoryChannelPair();
  const doc = fakeDoc();
  let ready = false;
  listenForOpenDashboard(receiver, doc, { store, isReady: () => ready });
  sender.postMessage({ type: OPEN_DASHBOARD });
  assert.equal(doc.h1.focused, false);
  assert.equal(store.getItem(PENDING_KEY), "100", "still pending");
  ready = true;
  assert.equal(takePendingOpenDashboard(store, 200), true);
});

test("an open Station page focuses on the message and clears the pending request", () => {
  const store = memoryStore();
  store.setItem(PENDING_KEY, "100");
  const { sender, receiver } = memoryChannelPair();
  const doc = fakeDoc();
  listenForOpenDashboard(receiver, doc, { store, isReady: () => true });
  sender.postMessage({ type: OPEN_DASHBOARD });
  assert.equal(doc.h1.focused, true);
  assert.equal(store.getItem(PENDING_KEY), null, "a later cold start doesn't jump again");
});

test("a stale, future or unreadable request is dropped and removed", () => {
  const store = memoryStore();
  for (const [value, now] of [[String(0), PENDING_MAX_AGE_MS + 1], [String(5000), 4000], ["not-a-time", 10]]) {
    store.setItem(PENDING_KEY, value);
    assert.equal(takePendingOpenDashboard(store, now), false, `${value} at ${now}`);
    assert.equal(store.getItem(PENDING_KEY), null);
  }
  store.setItem(PENDING_KEY, "0");
  assert.equal(takePendingOpenDashboard(store, PENDING_MAX_AGE_MS), true, "the edge age still counts");
  assert.equal(takePendingOpenDashboard(memoryStore(), 1), false, "nothing pending");
});

test("missing or failing storage only loses the cold-start focus", async () => {
  const broken = { getItem() { throw new Error("off"); }, setItem() { throw new Error("off"); }, removeItem() { throw new Error("off"); } };
  let opened = 0;
  await openDashboard({ page: "available", doc: fakeDoc(), store: broken, openStationSpace: async () => { opened++; }, channel: null });
  await openDashboard({ page: "available", doc: fakeDoc(), store: null, openStationSpace: async () => { opened++; }, channel: null });
  assert.equal(opened, 2);
  assert.equal(takePendingOpenDashboard(broken, 1), false);
  assert.equal(takePendingOpenDashboard(null, 1), false);
});

test("the Station page takes the pending request only after its Dashboard render", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../space.js", import.meta.url), "utf8");
  assert.match(
    src,
    /await renderStationDashboardSection\(\);\n\s*stationDashboardReady = true;\n[^\n]*\n\s*if \(takePendingOpenDashboard\(statusBarStore\(\), Date\.now\(\)\)\) focusDashboard\(document\);/
  );
  assert.match(src, /listenForOpenDashboard\(channel, document, \{ store: statusBarStore\(\), isReady: \(\) => stationDashboardReady \}\)/);
  assert.match(src, /openDashboard\(\{ page, doc: document, openStationSpace, channel, store: statusBarStore\(\) \}\)/);
});
