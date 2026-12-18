import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountSentStatusView } from "./sent-status-view.js";
import { getSentStatusFixturesForAccount } from "../fixtures/sent-status-fixtures.js";
import { formatTimestamp } from "../lib/freshness.js";
import { mapStationHistoryEntryToRow } from "../models/sent-status-model.js";
import { ACCOUNT_SENT_MAX } from "../../station/status-parse.js";

// Minimal DOM test double (same approach as available-view.test.js). It
// verifies control state and the truthful/account-privacy guarantees this view
// was explicitly corrected to make in PR #7 review (see sent-status-view.js's
// header) — NOT Thunderbird layout, focus, screenshots or live product QA.
//
// The stub has no `innerHTML` at all (#113): the view builds every node with
// createElement and textContent, so a markup-bearing account name or row
// string can be checked to stay text without a real HTML parser.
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
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  replaceChildren(...children) {
    this.children = children;
  }
  setAttribute(key, value) {
    this.attributes[key] = value;
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  // Only "#id" selectors, matched against ids set with setAttribute.
  querySelector(selector) {
    return descendants(this).find((node) => "#" + node.attributes?.id === selector);
  }
}
function descendants(element) {
  return (element.children ?? []).flatMap((child) => [child, ...descendants(child)]);
}
// Text a reader would get: every node's own text, in document order.
function allText(element) {
  return descendants(element).map((node) => node.textContent).join(" ");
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

  const text = allText(container);
  assert.match(text, /Real delivery evidence unavailable/i);
  assert.match(text, /demo data/i);
  // It states plainly that local acceptance is not remote delivery.
  assert.match(text, /local acceptance is not remote delivery/i);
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
    ["Weather report", "Queued at Station"],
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
  const headings = descendants(container).filter((node) => node.tag === "th").map((th) => th.textContent);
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

    // Belt and braces: across the whole table, "Delivered" appears in State
    // cells only as many times as the fixtures genuinely have delivered rows.
    const deliveredBadges = rows
      .flatMap((row) => descendants(row.children[stateColumn] ?? new Element("td")))
      .filter((node) => isBadge(node) && node.textContent === "Delivered");
    const expectedDelivered = expectedRows.filter(([, badge]) => badge === "Delivered");
    assert.equal(
      deliveredBadges.length,
      expectedDelivered.length,
      "a weaker state must never be rendered as Delivered"
    );
  });
}

test("#113: the view writes no markup, and account and row text stays text", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const name = '<img src=x onerror="alert(1)">';

  await mountSentStatusView(container, { email: "ship@station.test", name });

  for (const node of [container, ...descendants(container)]) {
    assert.equal(node.html, undefined);
    assert.notEqual(node.tag, "img");
    assert.notEqual(node.tag, "script");
  }
  const heading = descendants(container).find((node) => node.tag === "h1");
  assert.equal(heading.textContent, `Sent status — ${name}`);
  const strong = descendants(container).find((node) => node.tag === "strong");
  assert.equal(strong.textContent, "ship@station.test");
});

test("#113: the frame is in order, progress and evidence are nodes, and the source has no markup sinks", async () => {
  installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, { email: "ship@station.test", name: "Ship One" });

  assert.deepEqual(container.children.map((node) => node.tag), ["h1", "p", "div", "table"]);
  const headings = descendants(container).filter((node) => node.tag === "th").map((th) => th.textContent);
  assert.deepEqual(headings, ["Subject", "Recipients", "Important", "State", "Bytes", "Progress", "Evidence", "Action"]);

  const rows = container.querySelector("#sent-status-tbody").children;
  const progress = columnIndex(container, "Progress");
  const evidence = columnIndex(container, "Evidence");
  for (const row of rows) {
    const progressNotes = row.children[progress].children.filter((node) => node.className === "gap-note");
    assert.equal(progressNotes.length, 1, "each Progress cell has one note");
    const track = row.children[progress].children.find((node) => node.className === "progress-track");
    if (track) {
      const fill = track.children[0];
      assert.equal(fill.className, "progress-fill");
      assert.equal(fill.style.width, progressNotes[0].textContent);
    } else {
      assert.equal(progressNotes[0].textContent, "Not measured");
    }
    const notes = row.children[evidence].children.map((node) => node.textContent);
    assert.match(notes[0], /^Left local queue: /);
    assert.match(notes[1], /^Confirmed transport\/delivery: /);
    assert.match(notes[2], /^Confirmed receipt: /);
  }

  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./sent-status-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

// --- Progress and Evidence cells per fixture row (#74) ----------------------
//
// The tests above check each row's State badge. These tie each row's Progress
// and Evidence cells to the fixture row that produced it, so a cell can never
// show another row's bytes, times or waiting reason, and a weaker state can
// never read as finished.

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
  // The Subject cell's own text is the subject; the Demo badge is a child.
  const bySubject = (subject) => {
    const matches = rows.filter((row) => row.children[columns.subject]?.textContent === subject);
    assert.equal(matches.length, 1, `expected exactly one row with subject "${subject}"`);
    return matches[0];
  };
  return { rows, columns, bySubject };
}

// A Progress cell is either a bar with its percentage note, or one
// "Not measured" note and no bar.
function progressReading(cell) {
  assert.ok(cell, "the row must have a Progress cell");
  const notes = cell.children.filter((node) => node.className === "gap-note");
  assert.equal(notes.length, 1, "a Progress cell has exactly one note");
  const tracks = cell.children.filter((node) => node.className === "progress-track");
  assert.ok(tracks.length <= 1, "a Progress cell has at most one bar");
  if (tracks.length === 0) return { label: notes[0].textContent, width: null };
  const fill = tracks[0].children[0];
  assert.equal(fill.className, "progress-fill");
  return { label: notes[0].textContent, width: fill.style.width };
}

function evidenceNotes(cell) {
  assert.ok(cell, "the row must have an Evidence cell");
  for (const node of cell.children) assert.equal(node.className, "gap-note");
  return cell.children.map((node) => node.textContent);
}

// The Evidence notes a fixture row should produce, built from that row's own
// timestamps and waiting reason.
function expectedEvidence(fixture) {
  const notes = [
    `Left local queue: ${formatTimestamp(fixture.leftLocalQueueAtUnix ?? null)}`,
    `Confirmed transport/delivery: ${fixture.transmittedAtUnix ? formatTimestamp(fixture.transmittedAtUnix) : "not yet available"}`,
    `Confirmed receipt: ${fixture.confirmedReceiptAtUnix ? formatTimestamp(fixture.confirmedReceiptAtUnix) : "not yet available"}`
  ];
  if (fixture.waitingReason) notes.push(`Waiting: ${fixture.waitingReason}`);
  return notes;
}

const EXPECTED_PROGRESS = {
  "ship@station.test": [
    ["Weather report", "0%"],
    ["Arrival notice", "100%"]
  ],
  "bob@station.test": [
    ["Parts request", "42%"],
    ["Engine photo", "100%"]
  ]
};

for (const [email, expectedRows] of Object.entries(EXPECTED_PROGRESS)) {
  test(`#74: each Progress cell shows its own fixture row's bytes, bar and label agreeing (${email})`, async () => {
    const { rows, columns, bySubject } = await renderedRows(email);
    assert.equal(rows.length, expectedRows.length, "rendered rows must match the expected fixture rows");
    for (const [subject, pct] of expectedRows) {
      const reading = progressReading(bySubject(subject).children[columns.progress]);
      assert.equal(reading.label, pct, `wrong Progress label for row "${subject}"`);
      assert.equal(reading.width, pct, `the bar for row "${subject}" must match its label`);
    }
  });

  test(`#74: each Evidence cell shows its own fixture row's times and waiting reason (${email})`, async () => {
    const { rows, columns, bySubject } = await renderedRows(email);
    const fixtures = getSentStatusFixturesForAccount(email);
    assert.equal(rows.length, fixtures.length);
    for (const fixture of fixtures) {
      const notes = evidenceNotes(bySubject(fixture.subject).children[columns.evidence]);
      assert.deepEqual(notes, expectedEvidence(fixture), `wrong Evidence for row "${fixture.subject}"`);
    }
  });
}

test("#74: Evidence never claims more than each sample row records", async () => {
  const ship = await renderedRows("ship@station.test");
  const weather = evidenceNotes(ship.bySubject("Weather report").children[ship.columns.evidence]);
  assert.deepEqual(weather, [
    "Left local queue: —",
    "Confirmed transport/delivery: not yet available",
    "Confirmed receipt: not yet available",
    "Waiting: Waiting for next Grid opportunity"
  ]);
  const arrival = evidenceNotes(ship.bySubject("Arrival notice").children[ship.columns.evidence]).join(" | ");
  assert.doesNotMatch(arrival, /not yet available|: —|Waiting:/, "the delivered row has every time recorded");

  const bob = await renderedRows("bob@station.test");
  const parts = evidenceNotes(bob.bySubject("Parts request").children[bob.columns.evidence]);
  assert.deepEqual(parts, [
    "Left local queue: —",
    "Confirmed transport/delivery: not yet available",
    "Confirmed receipt: not yet available"
  ], "a transmitting row has no confirmed times and no waiting note");
  const engine = evidenceNotes(bob.bySubject("Engine photo").children[bob.columns.evidence]);
  assert.equal(engine.length, 3);
  assert.doesNotMatch(engine[0], /: —$/);
  assert.doesNotMatch(engine[1], /not yet available/);
  assert.equal(engine[2], "Confirmed receipt: not yet available", "remotely accepted is not a confirmed receipt");
});

// The weaker states, and a state with no byte evidence, have no fixture row.
// Fixtures stay as they are for #74, so these tests change one real fixture
// row (the account's array is frozen; its row objects are not) and restore it
// in `finally`, so no other test sees the change.
async function withRow(email, subject, overrides, fn) {
  const row = getSentStatusFixturesForAccount(email).find((r) => r.subject === subject);
  assert.ok(row, `fixture row "${subject}" must exist`);
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, row[key]]));
  Object.assign(row, overrides);
  try {
    return await fn();
  } finally {
    Object.assign(row, saved);
  }
}

const WEAKER_STATES = [
  ["queued", "Queued at Station"],
  ["transmitting", "Transmitting"],
  ["left_local_queue", "Left local queue — downstream unconfirmed"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
  ["unknown", "Unknown / unconfirmed"],
  // An unrecognised state reads as unknown, never as its raw value.
  ["some_future_state", "Unknown / unconfirmed"]
];

for (const [state, label] of WEAKER_STATES) {
  test(`#74: "${state}" with no byte evidence reads "${label}" and "Not measured", never Delivered or 100%`, async () => {
    await withRow("ship@station.test", "Weather report", { state, bytesTotal: null, bytesTransferred: null }, async () => {
      const { rows, columns, bySubject } = await renderedRows("ship@station.test");
      const row = bySubject("Weather report");
      const badges = descendants(row.children[columns.state]).filter(isBadge);
      assert.equal(badges.length, 1);
      assert.equal(badges[0].textContent, label);
      assert.deepEqual(progressReading(row.children[columns.progress]), { label: "Not measured", width: null });
      // Only the genuinely delivered Arrival notice row is Delivered.
      const delivered = rows.flatMap((r) => descendants(r)).filter((n) => isBadge(n) && n.textContent === "Delivered");
      assert.equal(delivered.length, 1);
    });
  });
}

for (const state of ["delivered", "remote_accepted"]) {
  test(`#74: "${state}" with no byte evidence shows a full bar from its state`, async () => {
    await withRow("bob@station.test", "Parts request", { state, bytesTotal: null, bytesTransferred: null }, async () => {
      const { columns, bySubject } = await renderedRows("bob@station.test");
      const reading = progressReading(bySubject("Parts request").children[columns.progress]);
      assert.deepEqual(reading, { label: "100%", width: "100%" });
    });
  });
}

test("#74: a byte count past the total is capped at 100%", async () => {
  await withRow("bob@station.test", "Parts request", { bytesTransferred: 9000 }, async () => {
    const { columns, bySubject } = await renderedRows("bob@station.test");
    const reading = progressReading(bySubject("Parts request").children[columns.progress]);
    assert.deepEqual(reading, { label: "100%", width: "100%" });
  });
});

test("#74: fixture rows are restored after each override", () => {
  const weather = getSentStatusFixturesForAccount("ship@station.test").find((r) => r.subject === "Weather report");
  assert.equal(weather.state, "queued");
  assert.equal(weather.bytesTotal, 4200);
  assert.equal(weather.bytesTransferred, 0);
  const parts = getSentStatusFixturesForAccount("bob@station.test").find((r) => r.subject === "Parts request");
  assert.equal(parts.state, "transmitting");
  assert.equal(parts.bytesTotal, 6000);
  assert.equal(parts.bytesTransferred, 2520);
});

// --- #99: Sent status follows an account switch -----------------------------
// The same container is reused when the user moves from one account's Sent
// status to another's. Only the newest account's rows may remain. Without a
// paired client the view's only data is this account's fixture rows and it
// writes the page before its first await. With a paired client (#82) the
// Station read is awaited, and a stale-response check drops a late answer:
// see the "#82/#99" tests further down.
const SHIP = { email: "ship@station.test", name: "Ship One" };
const BOB = { email: "bob@station.test", name: "Bob" };
const EMPTY = { email: "nobody@station.test", name: "Empty" };

function subjects(container) {
  const subjectColumn = columnIndex(container, "Subject");
  return container
    .querySelector("#sent-status-tbody")
    .children.map((row) => row.children[subjectColumn]?.textContent);
}

test("#99: switching account A to B renders only B's rows", async () => {
  installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, SHIP);
  assert.deepEqual(subjects(container).sort(), ["Arrival notice", "Weather report"]);

  await mountSentStatusView(container, BOB);
  assert.deepEqual(subjects(container).sort(), ["Engine photo", "Parts request"]);
  const text = allText(container);
  assert.doesNotMatch(text, /Weather report|Arrival notice|harbor\.office|dispatch@/);
  assert.doesNotMatch(text, /ship@station\.test|Ship One/);
  assert.match(text, /bob@station\.test/);
  assert.equal(descendants(container).filter((node) => node.tag === "h1").length, 1);
  assert.equal(descendants(container).filter((node) => node.tag === "table").length, 1);
});

test("#99: switching to an account with no rows clears the previous account's rows", async () => {
  installFetchTripwire();
  const container = new Element("main");

  await mountSentStatusView(container, BOB);
  await mountSentStatusView(container, EMPTY);

  const text = allText(container);
  assert.match(text, /No sent messages tracked yet/i);
  assert.doesNotMatch(text, /Parts request|Engine photo|supply@|family@|bob@station\.test/);
});

test("#99: the page is written before the mount yields, so A's mount cannot land after B's", async () => {
  installFetchTripwire();
  const container = new Element("main");

  // Not awaited: the account's page must already be in the container when the
  // call returns. An await before the write (for example a Station read with
  // no stale-response check) fails here.
  const first = mountSentStatusView(container, SHIP);
  assert.deepEqual(subjects(container).sort(), ["Arrival notice", "Weather report"]);
  const second = mountSentStatusView(container, BOB);
  assert.deepEqual(subjects(container).sort(), ["Engine photo", "Parts request"]);

  // A's promise settling after the switch changes nothing.
  await first;
  await second;
  assert.deepEqual(subjects(container).sort(), ["Engine photo", "Parts request"]);
  assert.doesNotMatch(allText(container), /Weather report|Arrival notice|ship@station\.test/);
});

test("#99: switching back and forth never mixes the two accounts' rows", async () => {
  installFetchTripwire();
  const container = new Element("main");

  for (const account of [SHIP, BOB, SHIP, EMPTY, BOB]) {
    await mountSentStatusView(container, account);
  }
  assert.deepEqual(subjects(container).sort(), ["Engine photo", "Parts request"]);
  assert.doesNotMatch(allText(container), /Weather report|Arrival notice|No sent messages tracked yet/);
});

// --- #98: the account Sent view never shows vessel-wide rows ----------------
// Station's outbound history (GET /api/v1/queues/outbound/history) is
// vessel-wide: it has no per-account filter, so it holds every account's
// traffic. Today the Sent view has no Station source at all (see its header):
// its rows come only from the mounted account's own fixture rows, looked up by
// that account's address, and its notice says the vessel's evidence stays on
// the Station page. These tests pin that with a Station that WOULD answer:
// fetch and every `browser` API resolve with a vessel-wide history that holds
// other accounts' rows and lab-only receipt evidence. If a later change reads
// that history into this view without an account check, the rows here fail.
const VESSEL_WIDE_HISTORY = Object.freeze({
  entries: [
    {
      observation_id: "obs-other-1",
      sender: "stranger@station.test",
      recipients: [{ address: "stranger.contact@example.test" }],
      subject: "Stranger private subject",
      message_size: 2048,
      present_in_postfix: false,
      left_postfix_at_unix: 1765600000,
      first_seen_at_unix: 1765599000
    },
    {
      observation_id: "obs-bob-1",
      sender: "bob@station.test",
      recipients: [{ address: "supply@example.test" }],
      subject: "Parts request",
      message_size: 6000,
      present_in_postfix: true,
      first_seen_at_unix: 1765599500
    },
    {
      // Phase 4I lab evidence: a returned receipt whose trust is
      // lab_peer_transport_unverified. Field names past the history shape are
      // hostile inputs for this test, not a Station contract.
      observation_id: "obs-other-2",
      sender: "stranger@station.test",
      recipients: [{ address: "stranger.contact@example.test" }],
      subject: "Stranger lab receipt",
      message_size: 512,
      present_in_postfix: false,
      left_postfix_at_unix: 1765600100,
      evidence_level: "lab_peer_transport_unverified",
      receipt_trust: "lab_peer_transport_unverified",
      state: "delivered",
      delivered_at_unix: 1765600200,
      confirmed_receipt_at_unix: 1765600300,
      receipt_at_unix: 1765600300,
      message_id: "<lab-receipt@station.test>"
    }
  ]
});
const OTHER_ACCOUNT_TEXT = /stranger|Stranger|obs-other|lab-receipt/;

// Like installFetchTripwire, but the Station answers instead of throwing, so a
// view that read it would get rows to show. Every read is recorded.
function installAnsweringStation() {
  const reads = [];
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => ({ tag: "#text", textContent: text, children: [] })
  };
  globalThis.fetch = async (...args) => {
    reads.push(["fetch", String(args[0])]);
    return {
      ok: true,
      status: 200,
      json: async () => structuredClone(VESSEL_WIDE_HISTORY),
      text: async () => JSON.stringify(VESSEL_WIDE_HISTORY)
    };
  };
  // Any extension API at any depth, called with anything, is recorded and
  // resolves with the same vessel-wide history.
  const api = (path) =>
    new Proxy(function () {}, {
      get: (_target, key) => (typeof key === "symbol" ? undefined : api(`${path}.${key}`)),
      apply: async () => {
        reads.push(["browser", path]);
        return structuredClone(VESSEL_WIDE_HISTORY);
      }
    });
  const originalBrowser = globalThis.browser;
  globalThis.browser = api("browser");
  const restore = () => {
    if (originalBrowser === undefined) delete globalThis.browser;
    else globalThis.browser = originalBrowser;
  };
  return { reads, restore };
}

async function mountWithAnsweringStation(account) {
  const station = installAnsweringStation();
  try {
    const container = new Element("main");
    await mountSentStatusView(container, account);
    // Let any read the view started but did not await settle and render.
    await new Promise((resolve) => setImmediate(resolve));
    return { container, reads: station.reads };
  } finally {
    station.restore();
  }
}

for (const account of [SHIP, BOB]) {
  test(`#98: an answering vessel-wide Station adds no rows to ${account.email}'s Sent view`, async () => {
    const { container, reads } = await mountWithAnsweringStation(account);

    assert.deepEqual(reads, [], "the account Sent view reads no Station history");
    const own = getSentStatusFixturesForAccount(account.email);
    assert.deepEqual(subjects(container).sort(), own.map((row) => row.subject).sort());
    const text = allText(container);
    assert.doesNotMatch(text, OTHER_ACCOUNT_TEXT);
    // Only the Demo rows: no real (unmarked) Station row is in the table.
    for (const row of container.querySelector("#sent-status-tbody").children) {
      assert.equal(row.className, "is-fixture-row");
    }
  });
}

test("#98: each account's rows are its own: the other account's subjects and recipients never appear", async () => {
  const fixtures = {
    [SHIP.email]: getSentStatusFixturesForAccount(SHIP.email),
    [BOB.email]: getSentStatusFixturesForAccount(BOB.email)
  };
  // The data the view looks up is keyed by account, and each row is that
  // account's own: its sender is the account it is listed under.
  for (const [email, rows] of Object.entries(fixtures)) {
    assert.ok(rows.length > 0);
    for (const row of rows) assert.equal(row.sender, email, `row "${row.subject}" is listed under ${email}`);
  }

  for (const [account, other] of [[SHIP, BOB], [BOB, SHIP]]) {
    const { container } = await mountWithAnsweringStation(account);
    const text = allText(container);
    for (const row of fixtures[other.email]) {
      assert.doesNotMatch(text, new RegExp(row.subject), `${account.email} must not see "${row.subject}"`);
      for (const recipient of row.recipients) assert.ok(!text.includes(recipient), `${account.email} must not see ${recipient}`);
    }
  }
});

test("#98: an account with no rows of its own gets none of anyone else's", async () => {
  const { container } = await mountWithAnsweringStation({ email: "stranger@station.test", name: "Stranger" });

  assert.deepEqual(subjects(container), ["No sent messages tracked yet."]);
  const body = allText(container.querySelector("#sent-status-tbody"));
  for (const account of [SHIP, BOB]) {
    for (const row of getSentStatusFixturesForAccount(account.email)) {
      assert.ok(!body.includes(row.subject), `"${row.subject}" belongs to ${account.email}`);
    }
  }
  assert.doesNotMatch(body, /Stranger private subject|Stranger lab receipt/);
});

test("#98: the view says vessel-wide evidence is kept out of this account's Sent view", async () => {
  const { container } = await mountWithAnsweringStation(SHIP);

  const notice = descendants(container).find((node) => node.attributes?.role === "note");
  assert.ok(notice, "the page has its evidence notice");
  const text = allText(notice);
  assert.match(text, /Real delivery evidence unavailable/);
  // #82: without a paired client the view shows demo rows and says so.
  assert.match(text, /not showing the Station's evidence for this account, so it shows only\s+demo data/);
  assert.match(text, /Evidence for the whole vessel stays on the Station page, never in one person's Sent view\./);
});

test("#98: lab_peer_transport_unverified evidence is never confirmed receipt or delivery", async () => {
  const lab = VESSEL_WIDE_HISTORY.entries.find((entry) => entry.evidence_level === "lab_peer_transport_unverified");
  const mapped = mapStationHistoryEntryToRow(lab);
  assert.equal(mapped.confirmedReceiptAtUnix, null, "a lab receipt is not confirmed receipt");
  assert.equal(mapped.transmittedAtUnix, null, "a lab receipt is not confirmed transport");
  assert.equal(mapped.state, "left_local_queue", "only Postfix-left evidence, however strong the entry claims");
  assert.equal(mapped.isFixture, false);

  // Shown in the view, as this account's own row, it still reads unconfirmed.
  const evidence = {
    state: mapped.state,
    bytesTotal: mapped.bytesTotal,
    bytesTransferred: mapped.bytesTransferred,
    transmittedAtUnix: mapped.transmittedAtUnix,
    leftLocalQueueAtUnix: mapped.leftLocalQueueAtUnix,
    confirmedReceiptAtUnix: mapped.confirmedReceiptAtUnix,
    waitingReason: mapped.waitingReason
  };
  await withRow("ship@station.test", "Weather report", evidence, async () => {
    const { columns, bySubject } = await renderedRows("ship@station.test");
    const row = bySubject("Weather report");
    const badges = descendants(row.children[columns.state]).filter(isBadge);
    assert.deepEqual(badges.map((b) => b.textContent), ["Left local queue — downstream unconfirmed"]);
    const notes = evidenceNotes(row.children[columns.evidence]);
    assert.ok(notes.includes("Confirmed receipt: not yet available"), notes.join(" | "));
    assert.ok(notes.includes("Confirmed transport/delivery: not yet available"), notes.join(" | "));
    assert.deepEqual(progressReading(row.children[columns.progress]), { label: "Not measured", width: null });
    assert.doesNotMatch(allText(row), /Delivered|Remotely accepted|lab_peer|1765600300/);
  });
});

// --- #82: the paired account's rows from the Station ------------------------
// The view reads GET /api/v1/accounts/{account_id}/sent through an injected
// paired device client (accountSent). The client's own validation is tested in
// station/device-pairing.test.js; these responses are already parsed.
const sentMessage = (id, patch = {}) => ({
  observation_id: `station-a:postfix:${id}:1700000000`,
  message_id: `<${id}@ship.test>`,
  strongest_recorded_step: "accepted_into_station_postfix",
  currently_present_in_postfix: true,
  ...patch
});
const sentResponse = (accountId, messages) => ({
  account_id: accountId, binding_source: "postfix-policy-end-of-message", messages, note: "n"
});
const stationClient = (byAccount, calls = []) => async () => ({
  accountSent: async (accountId) => {
    calls.push(accountId);
    const answer = byAccount[accountId];
    if (answer instanceof Error) throw answer;
    return answer;
  }
});
const coded = (code) => Object.assign(new Error("x"), { code });
// The Station keys Sent status by the account's login, not its address
// (Station main 69c500a): the lab account ship@station.test logs in as "ship".
const SHIP_L = Object.freeze({ ...SHIP, login: "ship" });
const BOB_L = Object.freeze({ ...BOB, login: "bob" });
const FIXTURE_SUBJECTS = /Weather report|Arrival notice|Engine photo|Parts request/;

test("#82: paired and granted: rows come from the Station for this account only, no demo rows", async () => {
  const fetchCalls = installFetchTripwire();
  const container = new Element("main");
  const calls = [];
  const getClient = stationClient({
    [SHIP_L.login]: sentResponse(SHIP_L.login, [
      sentMessage("A1"),
      sentMessage("A2", { currently_present_in_postfix: false, strongest_recorded_step: "left_postfix_queue" })
    ])
  }, calls);

  await mountSentStatusView(container, SHIP_L, { getClient });

  assert.deepEqual(calls, [SHIP_L.login]);
  assert.deepEqual(subjects(container).sort(), ["Message-ID <A1@ship.test>", "Message-ID <A2@ship.test>"]);
  const text = allText(container);
  assert.match(text, /From the Station/);
  assert.doesNotMatch(text, FIXTURE_SUBJECTS);
  assert.doesNotMatch(text, /\bDemo\b|demo data|Real delivery evidence unavailable/);
  assert.equal(fetchCalls.length, 0, "the view reads only through the paired client");
});

test("#82: Station rows never claim more than the furthest recorded step", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const getClient = stationClient({
    [SHIP_L.login]: sentResponse(SHIP_L.login, [
      sentMessage("Q1"),
      sentMessage("L1", { currently_present_in_postfix: false, strongest_recorded_step: "left_postfix_queue" }),
      sentMessage("N1", { currently_present_in_postfix: false, strongest_recorded_step: "ocp_custody_received_by_next_hop" }),
      sentMessage("U1", { currently_present_in_postfix: false, strongest_recorded_step: null, message_id: null })
    ])
  });

  await mountSentStatusView(container, SHIP_L, { getClient });

  const stateColumn = columnIndex(container, "State");
  const rows = container.querySelector("#sent-status-tbody").children;
  const states = rows.map((row) => allText(row.children[stateColumn]).trim());
  assert.deepEqual(states, [
    "Queued at Station",
    "Left local queue — downstream unconfirmed",
    "Left local queue — downstream unconfirmed",
    "Unknown / unconfirmed"
  ]);
  const text = allText(container);
  assert.doesNotMatch(text, /Delivered|Remotely accepted|Confirmed receipt: (?!not yet available)/);
  assert.match(text, /Furthest step the Station recorded: Stored by the next hop/);
  assert.match(text, /Furthest step the Station recorded: none/);
  assert.match(text, /Subject not reported/);
  assert.match(text, /Not reported/, "recipients are not invented");
  // A queued row's cancel stays disabled: the Station cannot cancel.
  const buttons = descendants(container).filter((node) => node.tag === "button");
  assert.ok(buttons.length > 0 && buttons.every((b) => b.disabled === true));
});

test("#82: the Station has no rows for this account: an empty state, not demo rows", async () => {
  installFetchTripwire();
  const container = new Element("main");
  await mountSentStatusView(container, SHIP_L, { getClient: stationClient({ [SHIP_L.login]: sentResponse(SHIP_L.login, []) }) });
  const text = allText(container);
  assert.match(text, /The Station has no sent messages recorded for this account/);
  assert.doesNotMatch(text, FIXTURE_SUBJECTS);
});

const PROBLEMS = [
  ["not paired", async () => null, /not paired with a Station/],
  ["pairing restore fails", async () => { throw new Error("restore"); }, /not paired with a Station/],
  ["no grant (403)", stationClient({ [SHIP_L.login]: coded("forbidden") }), /did not give this computer access to this account's Sent status \(403\)/],
  ["refused (401)", stationClient({ [SHIP_L.login]: coded("unauthorized") }), /refused this computer \(401\)/],
  ["not answering", stationClient({ [SHIP_L.login]: coded("connection_failed") }), /Station is not answering/],
  ["Station error", stationClient({ [SHIP_L.login]: coded("unavailable") }), /answered with an error/],
  ["response failed validation", stationClient({ [SHIP_L.login]: coded("invalid_response") }), /answered with an error/],
  ["another account's response", stationClient({ [SHIP_L.login]: sentResponse(BOB_L.login, [sentMessage("B1")]) }), /answered with an error/]
];

for (const [label, getClient, why] of PROBLEMS) {
  test(`#82: ${label}: the view says why and shows only labelled demo rows`, async () => {
    installFetchTripwire();
    const container = new Element("main");
    await mountSentStatusView(container, SHIP_L, { getClient });
    const text = allText(container);
    assert.match(text, /Station rows not shown/);
    assert.match(text, why);
    assert.match(text, /demo data/);
    assert.deepEqual(subjects(container).map((s) => s.replace(/\s*Demo$/, "")).sort(), ["Arrival notice", "Weather report"]);
    assert.doesNotMatch(text, /B1@ship\.test|From the Station/);
  });
}

// A client whose answers the test releases by hand, to land them late.
function deferredClient() {
  const pending = new Map();
  return {
    getClient: async () => ({
      accountSent: (accountId) => new Promise((resolve, reject) => pending.set(accountId, { resolve, reject }))
    }),
    answer: (accountId, value) => pending.get(accountId).resolve(value),
    fail: (accountId, err) => pending.get(accountId).reject(err),
    waitFor: async (accountId) => {
      for (let i = 0; !pending.has(accountId); i++) {
        if (i > 1000) throw new Error(`no read for ${accountId}`);
        await new Promise((r) => setImmediate(r));
      }
    }
  };
}

test("#82/#99: switching account A to B renders only B's Station rows", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const getClient = stationClient({
    [SHIP_L.login]: sentResponse(SHIP_L.login, [sentMessage("A1")]),
    [BOB_L.login]: sentResponse(BOB_L.login, [sentMessage("B1"), sentMessage("B2")])
  });
  await mountSentStatusView(container, SHIP_L, { getClient });
  await mountSentStatusView(container, BOB_L, { getClient });
  assert.deepEqual(subjects(container).sort(), ["Message-ID <B1@ship.test>", "Message-ID <B2@ship.test>"]);
  assert.doesNotMatch(allText(container), /A1@ship\.test|ship@station\.test|Ship One/);
});

test("#82/#99: a late response for A after switching to B is discarded", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const station = deferredClient();

  const first = mountSentStatusView(container, SHIP_L, { getClient: station.getClient });
  await station.waitFor(SHIP_L.login);
  const second = mountSentStatusView(container, BOB_L, { getClient: station.getClient });
  await station.waitFor(BOB_L.login);

  station.answer(BOB_L.login, sentResponse(BOB_L.login, [sentMessage("B1")]));
  await second;
  station.answer(SHIP_L.login, sentResponse(SHIP_L.login, [sentMessage("A1")]));
  await first;

  assert.deepEqual(subjects(container), ["Message-ID <B1@ship.test>"]);
  const text = allText(container);
  assert.doesNotMatch(text, /A1@ship\.test|ship@station\.test|Ship One/);
  assert.match(text, /bob@station\.test/);
});

test("#82/#99: a late failure for A after switching to B changes nothing", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const station = deferredClient();
  const first = mountSentStatusView(container, SHIP_L, { getClient: station.getClient });
  await station.waitFor(SHIP_L.login);
  const second = mountSentStatusView(container, BOB_L, { getClient: station.getClient });
  await station.waitFor(BOB_L.login);
  station.answer(BOB_L.login, sentResponse(BOB_L.login, [sentMessage("B1")]));
  await second;
  station.fail(SHIP_L.login, coded("forbidden"));
  await first;
  assert.deepEqual(subjects(container), ["Message-ID <B1@ship.test>"]);
  assert.doesNotMatch(allText(container), /Station rows not shown|Weather report|Arrival notice/);
});

test("#82/#99: while the Station read is pending, the previous account's rows are already gone", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const station = deferredClient();
  await mountSentStatusView(container, SHIP);
  const pending = mountSentStatusView(container, BOB_L, { getClient: station.getClient });
  assert.doesNotMatch(allText(container), /Weather report|Arrival notice|ship@station\.test/);
  assert.match(allText(container), /Reading this account's Sent status from the Station/);
  await station.waitFor(BOB_L.login);
  station.answer(BOB_L.login, sentResponse(BOB_L.login, []));
  await pending;
});

test("#82: the login differs from the address: rows are read and matched under the login", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const calls = [];
  const account = { email: "ship@station.test", name: "Ship One", login: "ship" };
  const getClient = stationClient({
    ship: sentResponse("ship", [sentMessage("S1")]),
    "ship@station.test": coded("forbidden")
  }, calls);
  await mountSentStatusView(container, account, { getClient });
  assert.deepEqual(calls, ["ship"]);
  assert.deepEqual(subjects(container), ["Message-ID <S1@ship.test>"]);
  // A response keyed by the address is another account to the Station.
  const byAddress = stationClient({ ship: sentResponse("ship@station.test", [sentMessage("X1")]) });
  await mountSentStatusView(container, account, { getClient: byAddress });
  assert.match(allText(container), /Station rows not shown/);
  assert.doesNotMatch(allText(container), /X1@ship\.test/);
});

test("#82: no login on the page: the Station is not asked, and the view says why", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const calls = [];
  await mountSentStatusView(container, SHIP, { getClient: stationClient({}, calls) });
  assert.deepEqual(calls, [], "never falls back to reading by address");
  const text = allText(container);
  assert.match(text, /opened without the account's login/);
  assert.match(text, /demo data/);
});

test("#82: the empty state says the Station lists only mail sent with a login", async () => {
  installFetchTripwire();
  const container = new Element("main");
  await mountSentStatusView(container, SHIP_L, { getClient: stationClient({ ship: sentResponse("ship", []) }) });
  assert.match(allText(container), /records a message only when the account logs in to send \(SMTP AUTH\)/);
});

test("#262: the view asks the Station for the most messages one read returns, not its default 50", async () => {
  installFetchTripwire();
  const container = new Element("main");
  const opts = [];
  const getClient = async () => ({
    accountSent: async (accountId, o) => {
      opts.push(o);
      return sentResponse(accountId, [sentMessage("A1")]);
    }
  });
  await mountSentStatusView(container, SHIP_L, { getClient });
  assert.deepEqual(opts, [{ limit: ACCOUNT_SENT_MAX }]);
  assert.doesNotMatch(allText(container), /Older messages not shown/);
});

test("#262: a full list says older messages may be left out; one short of full does not", async () => {
  installFetchTripwire();
  for (const [count, shown] of [[ACCOUNT_SENT_MAX, true], [ACCOUNT_SENT_MAX - 1, false]]) {
    const container = new Element("main");
    const messages = Array.from({ length: count }, (_, i) => sentMessage(`M${i}`));
    const getClient = stationClient({ [SHIP_L.login]: sentResponse(SHIP_L.login, messages) });
    await mountSentStatusView(container, SHIP_L, { getClient });
    const text = allText(container);
    if (shown) {
      assert.match(text, /Older messages not shown/);
      assert.match(text, new RegExp(`newest ${ACCOUNT_SENT_MAX} messages`));
      assert.match(text, /may hold older ones/);
    } else {
      assert.doesNotMatch(text, /Older messages not shown/, `count ${count}`);
    }
    assert.equal(subjects(container).length, count);
  }
});

