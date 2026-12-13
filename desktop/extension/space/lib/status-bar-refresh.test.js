// DT-13: background work never steals focus. The status bar refresh (every
// 30 s on every OceanMail page, and after a pairing change) must make no
// focus() call, must not raise or focus a window (windows.update({ focused })),
// and must not open or switch a tab or Space.

import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createStatusBarRefresher } from "./status-bar-refresh.js";
import { FIXTURE_NOW_UNIX as NOW, healthyLinkFixture, queueSummaryFixture } from "../fixtures/link-status-bar-fixtures.js";

// Every element records any call that would move focus, scroll the page or
// replace the element (which would drop focus from it).
function fakeDoc(focusCalls) {
  const els = new Map();
  const doc = {
    els,
    activeElement: null,
    getElementById(id) {
      if (!els.has(id)) {
        const attrs = {};
        const record = (method) => (...args) => focusCalls.push({ id, method, args });
        els.set(id, {
          id,
          className: "",
          textContent: "",
          attrs,
          setAttribute: (k, v) => { attrs[k] = v; },
          focus: record("focus"),
          blur: record("blur"),
          scrollIntoView: record("scrollIntoView"),
          replaceWith: record("replaceWith"),
          remove: record("remove")
        });
      }
      return els.get(id);
    }
  };
  return doc;
}

// Records every browser.* call that could raise, focus or switch a window,
// tab or Space.
function installBrowserSpy() {
  const calls = [];
  const record = (name) => async (...args) => { calls.push({ name, args }); };
  globalThis.browser = {
    windows: {
      update: record("windows.update"),
      create: record("windows.create")
    },
    tabs: {
      update: record("tabs.update"),
      create: record("tabs.create"),
      highlight: record("tabs.highlight")
    },
    spaces: { open: record("spaces.open") }
  };
  return calls;
}

afterEach(() => {
  delete globalThis.browser;
});

function noFocusedUpdate(calls) {
  return calls.filter(
    (c) => c.name === "windows.update" && c.args.some((a) => a && typeof a === "object" && "focused" in a)
  );
}

const CLIENTS = {
  paired: async () => ({ link: async () => healthyLinkFixture() }),
  "paired, link read fails": async () => ({ link: async () => { throw new Error("unreachable"); } }),
  "not paired": async () => null,
  "pairing restore fails": async () => { throw new Error("restore failed"); }
};

for (const [label, getClient] of Object.entries(CLIENTS)) {
  test(`refresh (${label}): no focus() call, no windows.update({focused}), no tab or Space switch`, async () => {
    const focusCalls = [];
    const browserCalls = installBrowserSpy();
    const doc = fakeDoc(focusCalls);
    const refresh = createStatusBarRefresher({ doc, getClient, online: () => true, now: () => NOW * 1000 });

    for (let i = 0; i < 3; i++) await refresh();

    // The refresh did run: the bar was rewritten.
    assert.match(doc.els.get("status-label-internet").textContent, /^Internet: /);
    assert.match(doc.els.get("status-pill").attrs["aria-label"], /^Link status: /);

    assert.deepEqual(focusCalls, [], "refresh must not focus, blur, scroll or replace any element");
    assert.deepEqual(noFocusedUpdate(browserCalls), [], "refresh must not call windows.update({ focused })");
    assert.deepEqual(browserCalls, [], "refresh must not touch windows, tabs or Spaces at all");
  });
}

test("refresh keeps keyboard focus on the status bar: the same button stays in place", async () => {
  const focusCalls = [];
  installBrowserSpy();
  const doc = fakeDoc(focusCalls);
  const pill = doc.getElementById("status-pill");
  doc.activeElement = pill;
  const refresh = createStatusBarRefresher({ doc, getClient: CLIENTS.paired, online: () => false, now: () => NOW * 1000 });

  await refresh();

  assert.equal(doc.getElementById("status-pill"), pill);
  assert.equal(doc.activeElement, pill);
  assert.deepEqual(focusCalls, []);
  assert.match(pill.attrs["aria-label"], /Open Dashboard\.$/);
});

test("an overtaken refresh renders nothing; the newest one wins", async () => {
  const focusCalls = [];
  installBrowserSpy();
  const doc = fakeDoc(focusCalls);
  let releaseSlow;
  const slow = new Promise((resolve) => { releaseSlow = resolve; });
  let call = 0;
  const getClient = async () => {
    call += 1;
    if (call === 1) {
      await slow;
      return { link: async () => { throw new Error("stale"); } };
    }
    return { link: async () => healthyLinkFixture() };
  };
  const refresh = createStatusBarRefresher({ doc, getClient, online: () => true, now: () => NOW * 1000 });

  const first = refresh();
  await refresh();
  const newest = doc.els.get("status-label-radio").textContent;
  releaseSlow();
  await first;

  assert.equal(doc.els.get("status-label-radio").textContent, newest);
  assert.match(newest, /rig answering/);
  assert.deepEqual(focusCalls, []);
});

// DT-17: the Station stops answering; the bar keeps the last radio reading,
// marked with its read time, and still makes no focus call (DT-13).
test("Station stops answering: the bar keeps the last radio reading, as of its read time", async () => {
  const focusCalls = [];
  const browserCalls = installBrowserSpy();
  const doc = fakeDoc(focusCalls);
  let down = false;
  const client = {
    link: async () => {
      if (down) throw Object.assign(new Error("x"), { code: "connection_failed" });
      return healthyLinkFixture();
    }
  };
  let nowMs = NOW * 1000;
  const refresh = createStatusBarRefresher({ doc, getClient: async () => client, online: () => true, now: () => nowMs });

  await refresh();
  assert.equal(doc.els.get("status-label-radio").textContent, "Radio: rig answering, read just now");

  down = true;
  nowMs += 10 * 60 * 1000;
  await refresh();
  const radio = doc.els.get("status-label-radio").textContent;
  assert.match(radio, /^Radio: rig answering, read 10 min ago; Station not answering, as of \d\d:\d\d$/);
  assert.equal(doc.els.get("status-dot-radio").className, "status-dot is-warn");
  assert.doesNotMatch(doc.els.get("status-pill").attrs["aria-label"], /connected|online|contact/i);
  assert.deepEqual(focusCalls, []);
  assert.deepEqual(browserCalls, []);
});

test("a refusal after a good read clears the radio reading to 'not reported'", async () => {
  installBrowserSpy();
  const doc = fakeDoc([]);
  let refused = false;
  const client = {
    link: async () => {
      if (refused) throw Object.assign(new Error("x"), { code: "forbidden" });
      return healthyLinkFixture();
    }
  };
  const refresh = createStatusBarRefresher({ doc, getClient: async () => client, online: () => true, now: () => NOW * 1000 });
  await refresh();
  refused = true;
  await refresh();
  assert.equal(doc.els.get("status-label-radio").textContent, "Radio: not reported");
});

// #69: the bar tells an unreachable Station from a Station error, a refusal
// and no pairing. The read goes through the paired device client only.
const failing = (code) => async () => ({
  link: async () => { throw Object.assign(new Error("x"), code === undefined ? {} : { code }); }
});
const READ_CASES = [
  ["answered", async () => ({ link: async () => healthyLinkFixture() }), "Station: answering"],
  ["no pairing", async () => null, "Station: not paired"],
  ["pairing restore failed", async () => { throw new Error("restore"); }, "Station: not paired"],
  ["network failure or timeout", failing("connection_failed"), "Station: not answering"],
  ["HTTP 5xx", failing("unavailable"), "Station: answered with an error"],
  ["HTTP 404", failing("not_found"), "Station: does not offer this read (404)"],
  ["HTTP 429", failing("rate_limited"), "Station: busy, try again shortly (429)"],
  ["response failed validation", failing("invalid_response"), "Station: answered with an error"],
  ["HTTP 401", failing("unauthorized"), "Station: refused this computer (401)"],
  ["HTTP 403", failing("forbidden"), "Station: missing a permission (403)"],
  ["local error, no code", failing(undefined), "Station: not read (local error)"]
];

for (const [label, getClient, stationText] of READ_CASES) {
  test(`#69 ${label}: "${stationText}"; Grid and Queued stay not reported; no loopback fetch`, async () => {
    installBrowserSpy();
    const fetches = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => { fetches.push(String(url)); throw new Error("no fetch"); };
    try {
      const doc = fakeDoc([]);
      for (const online of [true, false]) {
        const refresh = createStatusBarRefresher({ doc, getClient, online: () => online, now: () => NOW * 1000 });
        await refresh();
        assert.equal(doc.els.get("status-label-station").textContent, stationText);
        assert.equal(doc.els.get("status-label-internet").textContent, online ? "Internet: unverified" : "Internet: offline");
        assert.equal(doc.els.get("status-label-grid").textContent, "Grid: not reported");
        assert.equal(doc.els.get("status-label-queue").textContent, "Queued: not reported");
        assert.doesNotMatch(doc.els.get("status-pill").attrs["aria-label"], /online|connected|contact|reachable/i);
      }
      assert.deepEqual(fetches, [], "the bar never reads the Station except through the paired client");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test("#69 a refused read never shows a radio reading, even one read earlier", async () => {
  installBrowserSpy();
  const doc = fakeDoc([]);
  let code = null;
  const client = { link: async () => { if (code) throw Object.assign(new Error("x"), { code }); return healthyLinkFixture(); } };
  const refresh = createStatusBarRefresher({ doc, getClient: async () => client, online: () => true, now: () => NOW * 1000 });
  await refresh();
  for (const next of ["unavailable", "unauthorized", "forbidden", "invalid_response"]) {
    code = next;
    await refresh();
    assert.equal(doc.els.get("status-label-radio").textContent, "Radio: not reported", next);
  }
});

// Queued: a count only from a queue summary read that succeeded in this
// refresh. Any failure or refusal is "not reported", and no count is kept
// from an earlier read (#69 AC 3).
const QUEUE_CASES = [
  ["read succeeds", async () => queueSummaryFixture(4), "Queued: 4"],
  ["empty queue", async () => queueSummaryFixture(0), "Queued: 0"],
  ["Station could not read its queue", async () => queueSummaryFixture(null),
    "Queued: unknown (the Station could not read its queue)"],
  ...["connection_failed", "unavailable", "unauthorized", "forbidden", "not_found", "rate_limited",
    "invalid_response", undefined].map((code) => [
    `read fails (${code ?? "no code"})`,
    async () => { throw Object.assign(new Error("x"), code === undefined ? {} : { code }); },
    "Queued: not reported"
  ])
];

for (const [label, outboundQueueSummary, text] of QUEUE_CASES) {
  test(`Queued, ${label}: "${text}"`, async () => {
    installBrowserSpy();
    const doc = fakeDoc([]);
    const client = { link: async () => healthyLinkFixture(), outboundQueueSummary };
    const refresh = createStatusBarRefresher({ doc, getClient: async () => client, online: () => true, now: () => NOW * 1000 });
    await refresh();
    assert.equal(doc.els.get("status-label-queue").textContent, text);
    // The queue read does not change the Station field, which is the link read's.
    assert.equal(doc.els.get("status-label-station").textContent, "Station: answering");
  });
}

test("Queued: a failed read after a good one drops the count; it is never carried over", async () => {
  installBrowserSpy();
  const doc = fakeDoc([]);
  let code = null;
  const client = {
    link: async () => healthyLinkFixture(),
    outboundQueueSummary: async () => {
      if (code) throw Object.assign(new Error("x"), { code });
      return queueSummaryFixture(5);
    }
  };
  const refresh = createStatusBarRefresher({ doc, getClient: async () => client, online: () => true, now: () => NOW * 1000 });
  await refresh();
  assert.equal(doc.els.get("status-label-queue").textContent, "Queued: 5");
  for (const next of ["connection_failed", "forbidden", "unauthorized", "invalid_response"]) {
    code = next;
    await refresh();
    assert.equal(doc.els.get("status-label-queue").textContent, "Queued: not reported", next);
  }
});

test("Queued: the Station not answering at all shows no count, even with a good queue read earlier", async () => {
  installBrowserSpy();
  const doc = fakeDoc([]);
  let down = false;
  const fail = () => { throw Object.assign(new Error("x"), { code: "connection_failed" }); };
  const client = {
    link: async () => (down ? fail() : healthyLinkFixture()),
    outboundQueueSummary: async () => (down ? fail() : queueSummaryFixture(3))
  };
  const refresh = createStatusBarRefresher({ doc, getClient: async () => client, online: () => true, now: () => NOW * 1000 });
  await refresh();
  down = true;
  await refresh();
  assert.equal(doc.els.get("status-label-station").textContent, "Station: not answering");
  assert.equal(doc.els.get("status-label-queue").textContent, "Queued: not reported");
});

test("Queued: a client without the queue read (lab adapter) stays 'not reported'", async () => {
  installBrowserSpy();
  const doc = fakeDoc([]);
  const refresh = createStatusBarRefresher({ doc, getClient: async () => ({ link: async () => healthyLinkFixture() }),
    online: () => true, now: () => NOW * 1000 });
  await refresh();
  assert.equal(doc.els.get("status-label-queue").textContent, "Queued: not reported");
});
