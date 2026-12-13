import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountSentStatusView } from "./sent-status-view.js";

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

// --- #99: Sent status follows an account switch -----------------------------
// The same container is reused when the user moves from one account's Sent
// status to another's. Only the newest account's rows may remain. Today the
// view has no Station source (see its header), so its only data is this
// account's fixture rows and it writes the page before its first await: there
// is no window in which an older account's mount can resolve late. The tests
// below pin that, so a future Station-backed source cannot add such a window
// without a stale-response check and a test of its own.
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
