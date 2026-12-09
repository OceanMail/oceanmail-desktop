import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountSentStatusView } from "./sent-status-view.js";
import { getSentStatusFixturesForAccount } from "../fixtures/sent-status-fixtures.js";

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

// Expected State badge per fixture row, keyed by account and subject. These
// are the current labels in sent-status-fixtures.js + STATE_LABEL; the test
// below ties every badge to the row that produced it.
const EXPECTED_STATE_BADGES = {
  "ship@station.test": [
    ["Weather report", "Waiting"],
    ["Arrival notice", "Delivered"]
  ],
  "bob@station.test": [
    ["Parts request", "Transmitting"],
    ["Engine photo", "Remotely accepted — receipt unconfirmed"]
  ]
};

// Column position of a header, read from the rendered <thead> so the test
// follows the table if columns are ever reordered.
function columnIndex(container, heading) {
  const headings = [...container.innerHTML.matchAll(/<th>([^<]*)<\/th>/g)].map((match) => match[1]);
  const index = headings.indexOf(heading);
  assert.notEqual(index, -1, `the table must have a "${heading}" column`);
  return index;
}

function isBadge(node) {
  return node.tag === "span" && /\bbadge\b/.test(node.className ?? "");
}

for (const [email, expectedRows] of Object.entries(EXPECTED_STATE_BADGES)) {
  test(`each State badge belongs to its own fixture row and never overstates delivery (${email})`, async () => {
    installFetchTripwire();
    const container = new Element("main");

    await mountSentStatusView(container, { email, name: "Account" });

    const subjectColumn = columnIndex(container, "Subject");
    const stateColumn = columnIndex(container, "State");
    const rows = container.querySelector("#sent-status-tbody").children;

    // No extra, unexpected rows: every rendered row is one we check below.
    assert.equal(rows.length, expectedRows.length, "rendered rows must match the expected fixture rows");

    for (const [subject, expectedBadge] of expectedRows) {
      const matches = rows.filter((row) => row.children[subjectColumn]?.textContent === subject);
      assert.equal(matches.length, 1, `expected exactly one row with subject "${subject}"`);

      const stateCell = matches[0].children[stateColumn];
      assert.ok(stateCell, `row "${subject}" must have a State cell`);
      const badges = descendants(stateCell).filter(isBadge);
      assert.equal(badges.length, 1, `row "${subject}" must carry exactly one State badge`);
      assert.equal(badges[0].textContent, expectedBadge, `wrong State badge for row "${subject}"`);
    }

    // Belt and braces: across every cell of every row (not only State
    // cells), a "Delivered" badge appears only as many times as the fixtures
    // genuinely have delivered rows.
    for (const row of rows) {
      assert.ok(row.children[stateColumn], "every row must have a State cell");
    }
    const deliveredBadges = rows
      .flatMap((row) => descendants(row))
      .filter((node) => isBadge(node) && node.textContent === "Delivered");
    const expectedDelivered = expectedRows.filter(([, badge]) => badge === "Delivered");
    assert.equal(
      deliveredBadges.length,
      expectedDelivered.length,
      "a weaker state must never be rendered as Delivered"
    );
  });
}

// --- Progress and Evidence cells per fixture row (#74) ----------------------
//
// Both cells are written with innerHTML, which the stub stores verbatim
// without parsing. cellText() strips the tags so a row's rendered text can be
// compared with its own fixture.

function cellText(cell) {
  return (cell.html ?? cell.textContent).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

async function renderedRows(email) {
  installFetchTripwire();
  const container = new Element("main");
  await mountSentStatusView(container, { email, name: "Account" });
  const columns = {
    subject: columnIndex(container, "Subject"),
    state: columnIndex(container, "State"),
    progress: columnIndex(container, "Progress"),
    evidence: columnIndex(container, "Evidence")
  };
  const rows = container.querySelector("#sent-status-tbody").children;
  const bySubject = (subject) => {
    const matches = rows.filter((row) => row.children[columns.subject]?.textContent.startsWith(subject));
    assert.equal(matches.length, 1, `expected exactly one row with subject "${subject}"`);
    return matches[0];
  };
  return { rows, columns, bySubject };
}

const EXPECTED_PROGRESS = [
  ["ship@station.test", "Weather report", "0%"],
  ["ship@station.test", "Arrival notice", "100%"],
  ["bob@station.test", "Parts request", "42%"],
  ["bob@station.test", "Engine photo", "100%"]
];

for (const [email, subject, expected] of EXPECTED_PROGRESS) {
  test(`Progress cell for "${subject}" shows ${expected}, from its own fixture row`, async () => {
    const { columns, bySubject } = await renderedRows(email);
    const cell = bySubject(subject).children[columns.progress];
    assert.ok(cell, `row "${subject}" must have a Progress cell`);
    assert.equal(cellText(cell), expected);
    assert.match(cell.html, new RegExp(`width:${expected}`), "the bar width matches the label");
  });
}

test("Evidence cell: Engine photo (remotely accepted) has no confirmed receipt", async () => {
  const { columns, bySubject } = await renderedRows("bob@station.test");
  const text = cellText(bySubject("Engine photo").children[columns.evidence]);
  assert.match(text, /Confirmed receipt: not yet available/);
  assert.doesNotMatch(text, /Confirmed transport\/delivery: not yet available/, "transport time is recorded for this row");
  assert.doesNotMatch(text, /Waiting:/);
});

test("Evidence cell: Weather report (waiting) has no transport/delivery and shows its waiting reason", async () => {
  const { columns, bySubject } = await renderedRows("ship@station.test");
  const text = cellText(bySubject("Weather report").children[columns.evidence]);
  assert.match(text, /Left local queue: —/);
  assert.match(text, /Confirmed transport\/delivery: not yet available/);
  assert.match(text, /Confirmed receipt: not yet available/);
  assert.match(text, /Waiting: Waiting for next Grid opportunity/);
});

test("Evidence cell: Arrival notice (delivered) shows recorded times, none 'not yet available'", async () => {
  const { columns, bySubject } = await renderedRows("ship@station.test");
  const text = cellText(bySubject("Arrival notice").children[columns.evidence]);
  assert.doesNotMatch(text, /not yet available/);
  assert.doesNotMatch(text, /Left local queue: —/);
});

// The weaker states have no fixture row. Fixtures are out of scope for #74,
// so these tests reuse a real fixture row and temporarily change its state
// (the fixture arrays are frozen; their row objects are not), restoring it in
// `finally` so no other test sees the change.
async function withRowState(email, subject, state, fn) {
  const row = getSentStatusFixturesForAccount(email).find((r) => r.subject === subject);
  assert.ok(row, `fixture row "${subject}" must exist`);
  const saved = { state: row.state, bytesTotal: row.bytesTotal, bytesTransferred: row.bytesTransferred };
  row.state = state;
  // Without byte evidence the Progress cell depends on state alone.
  row.bytesTotal = null;
  row.bytesTransferred = null;
  try {
    return await fn();
  } finally {
    Object.assign(row, saved);
  }
}

const WEAKER_STATE_LABELS = [
  ["left_local_queue", "Left local queue — downstream unconfirmed"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
  ["unknown", "Unknown / unconfirmed"],
  // Unrecognised state: the STATE_LABEL fallback shows the raw state.
  ["some_future_state", "some_future_state"]
];

for (const [state, label] of WEAKER_STATE_LABELS) {
  test(`state "${state}" renders exactly "${label}", never Delivered or 100%`, async () => {
    await withRowState("ship@station.test", "Weather report", state, async () => {
      const { rows, columns, bySubject } = await renderedRows("ship@station.test");
      const row = bySubject("Weather report");
      const badges = descendants(row.children[columns.state]).filter(isBadge);
      assert.equal(badges.length, 1);
      assert.equal(badges[0].textContent, label);
      assert.equal(cellText(row.children[columns.progress]), "Not measured");
      // Only the genuinely delivered Arrival notice row is Delivered.
      const delivered = rows.flatMap((r) => descendants(r)).filter((n) => isBadge(n) && n.textContent === "Delivered");
      assert.equal(delivered.length, 1);
    });
  });
}

test("the fixture row is restored after a state override", async () => {
  const row = getSentStatusFixturesForAccount("ship@station.test").find((r) => r.subject === "Weather report");
  assert.equal(row.state, "queued");
  assert.equal(row.bytesTotal, 4200);
  assert.equal(row.bytesTransferred, 0);
});
