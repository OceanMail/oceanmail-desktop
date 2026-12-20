import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mountStationView, LOOPBACK_REFUSED_MESSAGE, LOOPBACK_ALIAS_MESSAGE } from "./station-view.js";

// Same stale-render race class PR #1 fixed in dashboard-view.js/watch-view.js,
// but here it is entirely internal to the check-connection click handler
// (this view is mounted once, not remounted, so there is no external
// isCurrent() guard to reuse — the fix is a local per-click generation
// counter instead).

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
});

class Element {
  constructor(tag) {
    this.tag = tag;
    this.listeners = {};
    this.children = [];
    this.attributes = {};
    this.value = "";
    this.className = "";
    this.ownText = "";
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  replaceChildren(...children) {
    this.children = children;
  }
  get textContent() {
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value) {
    this.children = [];
    this.ownText = String(value);
  }
  // #284: the Station page builds DOM nodes; writing markup fails the test.
  set innerHTML(_value) {
    throw new Error("the Station page must not write innerHTML (#284)");
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (!(child instanceof Element)) continue;
      if ("#" + child.attributes.id === selector) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}

const fakeDocument = () => ({
  createElement: (tag) => new Element(tag),
  createTextNode: (text) => ({ textContent: String(text) })
});

function mount() {
  globalThis.document = fakeDocument();
  const container = new Element("main");
  mountStationView(container);
  const checkBtn = container.querySelector("#station-check-btn");
  const resultEl = container.querySelector("#station-result");
  const baseUrlInput = container.querySelector("#station-base-url");
  baseUrlInput.value = "http://127.0.0.1:8080";
  return { checkBtn, resultEl };
}

test("a stale first check does not overwrite a newer second check's result", async () => {
  const { checkBtn, resultEl } = mount();

  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let fetchCall = 0;
  globalThis.fetch = async () => {
    fetchCall += 1;
    if (fetchCall === 1) {
      await firstGate;
      return { ok: true, status: 200, json: async () => ({ call: "first" }) };
    }
    return { ok: true, status: 200, json: async () => ({ call: "second" }) };
  };

  const firstClick = checkBtn.listeners.click();
  const secondClick = checkBtn.listeners.click();
  await secondClick;

  assert.match(resultEl.textContent, /"call": "second"/);

  releaseFirst();
  await firstClick;

  assert.match(
    resultEl.textContent,
    /"call": "second"/,
    "the stale first response must not overwrite the newer result"
  );
});

test("a stale first check's error does not overwrite a newer second check's success", async () => {
  const { checkBtn, resultEl } = mount();

  let rejectFirst;
  const firstGate = new Promise((_resolve, reject) => {
    rejectFirst = reject;
  });
  let fetchCall = 0;
  globalThis.fetch = async () => {
    fetchCall += 1;
    if (fetchCall === 1) {
      await firstGate;
    }
    return { ok: true, status: 200, json: async () => ({ call: "second" }) };
  };

  const firstClick = checkBtn.listeners.click().catch(() => {});
  const secondClick = checkBtn.listeners.click();
  await secondClick;

  assert.match(resultEl.textContent, /"call": "second"/);

  rejectFirst(new Error("stale connection reset"));
  await firstClick;

  assert.match(
    resultEl.textContent,
    /"call": "second"/,
    "a stale failure must not overwrite the newer successful result"
  );
});

test("a single check renders its result normally", async () => {
  const { checkBtn, resultEl } = mount();
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });

  await checkBtn.listeners.click();

  assert.match(resultEl.textContent, /"ok": true/);
});

// #177: since Station #116 only health answers without a credential. The
// panel reads health only, and states each outcome in words.
test("the development check reads only the health route", async () => {
  const { checkBtn, resultEl } = mount();
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
  };

  await checkBtn.listeners.click();

  assert.deepEqual(urls, ["http://127.0.0.1:8080/api/v1/health"]);
  assert.match(resultEl.textContent, /"health"/);
  assert.match(resultEl.textContent, /"status": "ok"/);
});

test("a 401 reads as the Station refusing this computer, not as a Station error", async () => {
  const { checkBtn, resultEl } = mount();
  globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });

  await checkBtn.listeners.click();

  assert.match(resultEl.textContent, /^Station refused this computer \(401\)\./);
  assert.match(resultEl.textContent, /pair this computer above/);
  assert.doesNotMatch(resultEl.textContent, /error|Failed|HTTP 401|not answering/i);
});

test("the development check states every other outcome in words", async () => {
  const cases = [
    [() => ({ ok: false, status: 403, json: async () => ({}) }), /^Station answered: this computer is missing a permission \(403\)\.$/],
    [() => ({ ok: false, status: 404, json: async () => ({}) }), /^Station does not offer the health read \(404\)\./],
    [() => ({ ok: false, status: 503, json: async () => ({}) }), /^Station answered with an error \(HTTP 503\)\.$/],
    [() => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("bad json"); } }), /^Station answered, but not with JSON/],
    [() => { const e = new Error("t"); e.name = "TimeoutError"; throw e; }, /^Station not answering: no reply within 5 seconds\.$/],
    [() => { throw new TypeError("fetch failed"); }, /^Station not answering at this address\./]
  ];
  for (const [respond, expected] of cases) {
    const { checkBtn, resultEl } = mount();
    globalThis.fetch = async () => respond();
    await checkBtn.listeners.click();
    assert.match(resultEl.textContent, expected);
  }
});

function mountWith(statusClient) {
  globalThis.document = fakeDocument();
  const container = new Element("main");
  mountStationView(container, { statusClient });
  return container;
}

test("link and evidence panels say authentication is missing instead of calling Station", async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("must not fetch"); };
  const container = mountWith(undefined);
  await container.querySelector("#station-link-btn").listeners.click();
  await container.querySelector("#station-evidence-btn").listeners.click();
  assert.match(container.querySelector("#station-link-result").textContent, /Pair this computer/);
  assert.match(container.querySelector("#station-evidence-result").textContent, /Pair this computer/);
  assert.equal(called, false);
});

test("link and evidence panels render client results and stable errors", async () => {
  const { parseLinkSummary, parseEvidenceTrail } = await import("../../station/status-parse.js");
  const { linkFixture, trailFixture } = await import("../fixtures/station-status-fixtures.js");
  const client = {
    link: async () => parseLinkSummary(linkFixture()),
    messageEvidenceByMessageId: async (mid) => {
      if (mid === "<missing@a.test>") throw Object.assign(new Error("x"), { code: "not_found" });
      return parseEvidenceTrail(trailFixture({ accepted_into_station_postfix: 1 }));
    }
  };
  const container = mountWith(client);
  await container.querySelector("#station-link-btn").listeners.click();
  assert.match(container.querySelector("#station-link-result").textContent, /stationb: 2 attempt/);
  container.querySelector("#station-evidence-mid").value = " <m@a.test> ";
  await container.querySelector("#station-evidence-btn").listeners.click();
  assert.match(container.querySelector("#station-evidence-result").textContent, /\[x\] Accepted/);
  container.querySelector("#station-evidence-mid").value = "<missing@a.test>";
  await container.querySelector("#station-evidence-btn").listeners.click();
  assert.equal(container.querySelector("#station-evidence-result").textContent,
    "Station has no record for that Message-ID.");
});

// #90: a 404 or 429 on the link read is said plainly, not "Station unavailable",
// and a 404 there is not mistaken for a missing Message-ID.
for (const [code, expected] of [
  ["not_found", "Station does not offer this read (404). It may need an update."],
  ["rate_limited", "Station is busy; try again shortly (429)."]
]) {
  test(`link panel says ${code} plainly`, async () => {
    const client = { link: async () => { throw Object.assign(new Error("x"), { code }); } };
    const container = mountWith(client);
    await container.querySelector("#station-link-btn").listeners.click();
    assert.equal(container.querySelector("#station-link-result").textContent, expected);
  });
}

test("changing the paired client clears shown results and drops pending reads", async () => {
  globalThis.document = fakeDocument();
  const container = new Element("main");
  let release;
  const slow = new Promise((r) => { release = r; });
  let client = { link: async () => { await slow; return { summary: "from A" }; } };
  const view = mountStationView(container, { statusClient: () => client });
  const pending = container.querySelector("#station-link-btn").listeners.click();
  client = null;
  view.resetLinkPanels();
  release();
  await pending;
  assert.equal(container.querySelector("#station-link-result").textContent, "Not checked yet.");
  assert.equal(container.querySelector("#station-evidence-result").textContent, "Not checked yet.");
});

// DT-17: offline, last-known data with its read time.
test("Station stops answering: the link panel keeps the last link status, marked as of its read time", async () => {
  const { parseLinkSummary } = await import("../../station/status-parse.js");
  const { linkFixture } = await import("../fixtures/station-status-fixtures.js");
  let down = false;
  const client = {
    link: async () => {
      if (down) throw Object.assign(new Error("x"), { code: "connection_failed" });
      return parseLinkSummary(linkFixture());
    }
  };
  const container = mountWith(client);
  const click = container.querySelector("#station-link-btn").listeners.click;
  const result = container.querySelector("#station-link-result");
  await click();
  assert.doesNotMatch(result.textContent, /The Station did not answer/);

  down = true;
  await click();
  const lines = result.textContent.split("\n");
  assert.equal(lines[0], "Station not answering.");
  assert.match(lines[1], /^The Station did not answer\. Showing the last values read, as of \d\d:\d\d; they are not current\.$/);
  // The last link status follows, below a blank line.
  assert.equal(lines[2], "");
  assert.match(lines.slice(3).join("\n"), /^RADIO\n[\s\S]*stationb: 2 attempt/);
});

test("a Station refusal after a good read shows the refusal only", async () => {
  const { parseLinkSummary } = await import("../../station/status-parse.js");
  const { linkFixture } = await import("../fixtures/station-status-fixtures.js");
  let refused = false;
  const client = {
    link: async () => {
      if (refused) throw Object.assign(new Error("x"), { code: "forbidden" });
      return parseLinkSummary(linkFixture());
    }
  };
  const container = mountWith(client);
  const click = container.querySelector("#station-link-btn").listeners.click;
  await click();
  refused = true;
  await click();
  assert.equal(container.querySelector("#station-link-result").textContent,
    "This credential lacks the required Station permission (403).");
});

// #111: the development check asks for the optional loopback permission in the click.
function withPermissions(api, fn) {
  const saved = globalThis.browser;
  globalThis.browser = { permissions: api };
  return Promise.resolve(fn()).finally(() => {
    if (saved === undefined) delete globalThis.browser; else globalThis.browser = saved;
  });
}

test("development check stops with a clear message when loopback access is refused", async () => {
  const requests = [];
  await withPermissions({ request: (query) => { requests.push(query); return Promise.resolve(false); } }, async () => {
    const { checkBtn, resultEl } = mount();
    globalThis.fetch = () => { assert.fail("must not fetch"); };
    const click = checkBtn.listeners.click();
    assert.deepEqual(requests, [{ origins: ["http://127.0.0.1/*"] }], "asked inside the click");
    await click;
    assert.equal(resultEl.textContent, LOOPBACK_REFUSED_MESSAGE);
  });
});

test("development check reads health once loopback access is granted", async () => {
  await withPermissions({ request: () => Promise.resolve(true) }, async () => {
    const { checkBtn, resultEl } = mount();
    globalThis.fetch = async (url) => {
      assert.equal(url, "http://127.0.0.1:8080/api/v1/health");
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
    };
    await checkBtn.listeners.click();
    assert.match(resultEl.textContent, /"status": "ok"/);
  });
});

test("development check does not ask for loopback access for another address", async () => {
  await withPermissions({ request: () => assert.fail("must not ask") }, async () => {
    globalThis.document = fakeDocument();
    const container = new Element("main");
    mountStationView(container);
    container.querySelector("#station-base-url").value = "http://192.168.1.5:8080";
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) });
    await container.querySelector("#station-check-btn").listeners.click();
    assert.match(container.querySelector("#station-result").textContent, /"status": "ok"/);
  });
});

// Gaeta's #191 N3: localhost and [::1] would look like a Station that is down.
test("development check says to use 127.0.0.1 for localhost and [::1], without asking or fetching", async () => {
  await withPermissions({ request: () => assert.fail("must not ask") }, async () => {
    globalThis.fetch = () => { assert.fail("must not fetch"); };
    for (const address of [
      "http://localhost:8080", "http://LOCALHOST:8080/", "http://localhost.:8080",
      "http://station.localhost:8080", "http://[::1]:8080", "http://[0:0:0:0:0:0:0:1]:8080"
    ]) {
      globalThis.document = fakeDocument();
      const container = new Element("main");
      mountStationView(container);
      container.querySelector("#station-base-url").value = address;
      await container.querySelector("#station-check-btn").listeners.click();
      assert.equal(container.querySelector("#station-result").textContent, LOOPBACK_ALIAS_MESSAGE, address);
    }
  });
  assert.match(LOOPBACK_ALIAS_MESSAGE, /use 127\.0\.0\.1/);
});

test("development check still checks 127.0.0.1 and names that merely contain localhost", async () => {
  const asked = [];
  await withPermissions({ request: (query) => { asked.push(query); return Promise.resolve(true); } }, async () => {
    for (const address of ["http://127.0.0.1:8080", "http://notlocalhost:8080"]) {
      globalThis.document = fakeDocument();
      const container = new Element("main");
      mountStationView(container);
      container.querySelector("#station-base-url").value = address;
      globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: "ok" }) });
      await container.querySelector("#station-check-btn").listeners.click();
      assert.match(container.querySelector("#station-result").textContent, /"status": "ok"/, address);
    }
  });
  assert.equal(asked.length, 1, "only 127.0.0.1 asks for loopback access");
});

// Gaeta's #193 N2: the localhost/[::1] early return must still start a new
// generation, so a slower 127.0.0.1 check clicked before it cannot overwrite
// the "use 127.0.0.1" text when its health read finally resolves.
test("a slow 127.0.0.1 check does not overwrite a newer localhost refusal", async () => {
  await withPermissions({ request: () => Promise.resolve(true) }, async () => {
    globalThis.document = fakeDocument();
    const container = new Element("main");
    mountStationView(container);
    const baseUrlInput = container.querySelector("#station-base-url");
    const resultEl = container.querySelector("#station-result");
    const click = container.querySelector("#station-check-btn").listeners.click;

    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      await firstGate;
      return { ok: true, status: 200, json: async () => ({ status: "ok" }) };
    };

    baseUrlInput.value = "http://127.0.0.1:8080";
    const firstClick = click();
    // Let the first click get past the permission prompt to its health read.
    for (let i = 0; i < 10 && fetches === 0; i++) await Promise.resolve();
    assert.equal(fetches, 1, "the first check is waiting on its health read");

    baseUrlInput.value = "http://localhost:8080";
    await click();
    assert.equal(resultEl.textContent, LOOPBACK_ALIAS_MESSAGE);

    releaseFirst();
    await firstClick;
    assert.equal(fetches, 1, "the localhost check did not fetch");
    assert.equal(
      resultEl.textContent,
      LOOPBACK_ALIAS_MESSAGE,
      "the stale 127.0.0.1 result must not overwrite the newer refusal"
    );
  });
});

test("#284: the page is built from nodes, in order, with its ids, and the source has no markup sinks", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./station-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  globalThis.document = fakeDocument();
  const container = new Element("main");
  mountStationView(container);
  assert.deepEqual(container.children.map((c) => c.tag), ["h2", "p", "div", "pre", "h2", "p", "div", "pre", "details"]);
  for (const id of ["station-link-btn", "station-link-result", "station-evidence-mid", "station-evidence-btn",
    "station-evidence-result", "station-base-url", "station-check-btn", "station-result"]) {
    assert.ok(container.querySelector(`#${id}`), id);
  }
  assert.equal(container.querySelector("#station-base-url").value, "http://127.0.0.1:8080");
  assert.equal(container.querySelector("#station-link-btn").textContent, "Refresh link status");
  assert.match(container.textContent, /Development: check a Station on this computer/);
  assert.match(container.textContent, /Calls the health route of an oceanmail-station running on this computer/);
});

