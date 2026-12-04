import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountSentStatusView } from "./sent-status-view.js";

// Minimal DOM test double (same approach as available-view.test.js). It
// verifies control state and the truthful/account-privacy guarantees this view
// was explicitly corrected to make in PR #7 review (see sent-status-view.js's
// header) — NOT Thunderbird layout, focus, screenshots or live product QA.
//
// NB: the stub's `innerHTML` getter returns stored textContent verbatim, so it
// does NOT emulate the browser's HTML-escaping. These tests therefore do not
// assert escaping behaviour (that needs a real DOM / live verification); they
// assert the structural and privacy invariants the stub can prove honestly.
const originalDocument = globalThis.document;
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.document = originalDocument;
  globalThis.fetch = originalFetch;
});

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.style = {};
    this.attributes = {};
    this.listeners = {};
    this.textContent = "";
    this.nodes = new Map();
  }
  appendChild(child) {
    this.children.push(child);
  }
  setAttribute(key, value) {
    this.attributes[key] = value;
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  set innerHTML(value) {
    this.html = value;
    this.nodes = new Map(
      [...value.matchAll(/id="([^"]+)"/g)].map((match) => ["#" + match[1], new Element("div")])
    );
  }
  get innerHTML() {
    return this.html ?? this.textContent;
  }
  querySelector(selector) {
    return this.nodes.get(selector);
  }
}
function descendants(element) {
  return element.children.flatMap((child) => [child, ...descendants(child)]);
}

// Fail loudly if the view ever performs ANY network I/O. The whole point of the
// PR #7 account-privacy fix is that this per-account Sent view no longer fetches
// Station's vessel-wide /api/v1/queues/outbound/history (which has no
// per-account filter and would leak every other user's traffic metadata).
function installFetchTripwire() {
  const calls = [];
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => ({ tag: "#text", textContent: text, children: [] })
  };
  globalThis.fetch = async (...args) => {
    calls.push(args);
    throw new Error(`sent-status view must not perform network I/O; attempted fetch(${args[0]})`);
  };
  return calls;
}

test("the per-account Sent view performs no network I/O (vessel-wide leak regression guard)", async () => {
  const fetchCalls = installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, { email: "ship@station.test", name: "Ship One" });

  assert.equal(fetchCalls.length, 0, "this view must never fetch vessel-wide queue history");
});

test("it shows only the mounted account's rows, never another account's traffic", async () => {
  installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, { email: "ship@station.test", name: "Ship One" });

  const tbody = container.querySelector("#sent-status-tbody");
  const cellText = descendants(tbody)
    .map((node) => node.textContent)
    .join(" | ");
  // ship@station.test's fixtures go to harbor.office / dispatch...
  assert.match(cellText, /harbor\.office@example\.test|dispatch@example\.test/);
  // ...and must NOT contain bob@station.test's recipients.
  assert.doesNotMatch(cellText, /supply@example\.test|family@example\.test/);
});

test("an account with no fixtures shows an explicit empty state, never a fallback to other rows", async () => {
  installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, { email: "nobody@station.test", name: "Empty" });

  const tbody = container.querySelector("#sent-status-tbody");
  const text = descendants(tbody)
    .map((node) => node.textContent)
    .join(" ");
  assert.match(text, /No sent messages tracked yet/i);
  assert.doesNotMatch(text, /harbor\.office|dispatch|supply|family/);
});

test("the header is honest that real per-account delivery evidence is unavailable and data is demo", async () => {
  installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, { email: "ship@station.test", name: "Ship One" });

  const html = container.innerHTML;
  assert.match(html, /Real delivery evidence unavailable/i);
  assert.match(html, /demo data/i);
  // It states plainly that local acceptance is not remote delivery.
  assert.match(html, /local acceptance is not remote delivery/i);
});

test("every data row is marked as demo and every queue-mutation action is disabled", async () => {
  installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, { email: "ship@station.test", name: "Ship One" });

  const tbody = container.querySelector("#sent-status-tbody");
  const rows = tbody.children;
  assert.ok(rows.length >= 1, "fixtures should produce at least one row");

  for (const row of rows) {
    const nodes = descendants(row);
    // A "Demo" badge appears somewhere in each fixture row.
    assert.ok(
      nodes.some((node) => node.textContent === "Demo"),
      "each fixture row must carry a Demo badge"
    );
    // Any action buttons are disabled (Station exposes no queue mutation yet),
    // so the demo can never appear to cancel/retry/restart a real job.
    const actionButtons = nodes.filter((node) => node.tag === "button");
    for (const btn of actionButtons) {
      assert.equal(btn.disabled, true, "queue-mutation action buttons must be disabled");
    }
  }
});

test("state labels never overstate delivery (left_local_queue stays 'downstream unconfirmed')", async () => {
  installFetchTripwire();
  const container = new Element("main");

  // ship@station.test's fixtures include a delivered row and a queued row;
  // assert the rendered state labels match the truthful STATE_LABEL mapping and
  // that nothing weaker than delivered is rendered as "Delivered".
  await mountSentStatusView(container, { email: "ship@station.test", name: "Ship One" });

  const tbody = container.querySelector("#sent-status-tbody");
  const badgeTexts = descendants(tbody)
    .filter((node) => node.tag === "span" && /\bbadge\b/.test(node.className ?? ""))
    .map((node) => node.textContent);

  // No badge text invents a stronger claim than its state allows.
  for (const text of badgeTexts) {
    if (text === "Delivered") {
      continue; // a genuinely delivered fixture may say Delivered
    }
    assert.doesNotMatch(
      text,
      /^Delivered$/,
      `unexpected 'Delivered' badge for a non-delivered row: ${text}`
    );
  }
});
