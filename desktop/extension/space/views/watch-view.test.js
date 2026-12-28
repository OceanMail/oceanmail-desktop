import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mountWatchView, errorKind, WATCH_ATTEMPT_LIMIT } from "./watch-view.js";
import { descendants, elementRefusingMarkup, installDocument, textParts } from "./test-support/fake-dom.js";

// Watch reads the Station only through the paired device client (Desktop
// #81). Any global fetch is a loopback read and fails the test.

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
});

// The shared fake DOM (test-support/fake-dom.js, #288): the view builds
// nodes with createElement, createTextNode, textContent, setAttribute,
// appendChild and replaceChildren only (#105), and writing innerHTML throws.
const Element = elementRefusingMarkup("the Watch view must not write innerHTML (#105)");

function mountPoint() {
  installDocument(Element);
  return new Element("section");
}

// Text a reader would get: every text node, in document order.
function allText(node) {
  return textParts(node).join("\n");
}

function stateOf(container) {
  return container.children[0]?.attributes["data-station-state"];
}

function hasClass(container, name) {
  return descendants(container).some((node) => (node.className ?? "").split(" ").includes(name));
}

function tileText(container, label) {
  const tile = descendants(container).find((node) => node.className === "watch-tile" && node.children[0].textContent === label);
  return tile.children.slice(1).map((node) => node.textContent);
}

// #354: Watch's hidden heading, which names where the status bar puts focus.
function isWatchHeading(node) {
  return node?.tag === "h1" && node.className === "visually-hidden" && node.textContent === "Watch";
}

function isLoading(container) {
  return container.children.length === 2 &&
    isWatchHeading(container.children[0]) &&
    container.children[1].tag === "p" &&
    container.children[1].className === "placeholder-copy" &&
    container.children[1].textContent === "Loading Watch view…";
}

function forbidFetch() {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    throw new Error(`unexpected unauthenticated fetch: ${url}`);
  };
  return calls;
}

const NOW = Math.floor(Date.now() / 1000);

const LINK = Object.freeze({
  observed_at_unix: NOW,
  transport_recorder_present: true,
  remote_systems: [
    {
      remote_system: "shore<b>",
      attempts_recorded: 3,
      attempts_without_finish: 0,
      last_started_at_unix: NOW - 120,
      last_finished_at_unix: NOW - 100,
      last_process_success_at_unix: NOW - 100,
      last_process_failure_at_unix: null,
      last_progress_at_unix: NOW - 100
    }
  ],
  radio: { observer: "not_configured", last_snapshot: null, consecutive_failures: 0, last_error: null },
  not_available: [],
  note: ""
});

const ATTEMPTS = Object.freeze([
  { attempt_id: "a1", remote_system: "shore<b>", adapter: "uucp", started_at_unix: NOW - 600,
    finished_at_unix: NOW - 590, process_exit_code: 1, recorded_state: "process_exit_failure",
    mapped_jobs_queued_at_start: 1, event_count: 2 },
  { attempt_id: "a2", remote_system: "shore<b>", adapter: "uucp", started_at_unix: NOW - 120,
    finished_at_unix: NOW - 100, process_exit_code: 0, recorded_state: "process_exit_success",
    mapped_jobs_queued_at_start: 1, event_count: 4 }
]);

function fakeClient({ link = async () => LINK, linkAttempts = async () => ATTEMPTS } = {}) {
  const calls = [];
  return {
    calls,
    link: async () => { calls.push("link"); return link(); },
    linkAttempts: async (opts) => { calls.push(["linkAttempts", opts]); return linkAttempts(opts); }
  };
}

function codeError(code) {
  const err = new Error(`Station pairing: ${code}`);
  err.code = code;
  return err;
}

// --- Stale-render guards (oceanmail-desktop#1) ------------------------------

test("a render already superseded before it starts writes nothing at all", async () => {
  forbidFetch();
  const container = mountPoint();
  const current = document.createTextNode("already showing a completed, current render");
  container.replaceChildren(current);

  await mountWatchView(container, () => false, { statusClient: fakeClient() });

  assert.deepEqual(container.childNodes, [current]);
});

test("a render that becomes stale only after its Station reads resolve still shows its own loading state, never stale final content", async () => {
  forbidFetch();
  const container = mountPoint();
  let checks = 0;
  const isCurrent = () => checks++ === 0;

  await mountWatchView(container, isCurrent, { statusClient: fakeClient() });

  assert.ok(isLoading(container));
});

test("a still-current watch render replaces the loading placeholder", async () => {
  forbidFetch();
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: fakeClient() });

  assert.ok(!isLoading(container));
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].className, "watch-view");
});

test("mountWatchView defaults to current and not paired when given no arguments", async () => {
  const fetchCalls = forbidFetch();
  const container = mountPoint();

  await mountWatchView(container);

  assert.ok(stateOf(container) === "not_paired");
  assert.deepEqual(fetchCalls, []);
});

// --- Acceptance criteria (Desktop #81) --------------------------------------

test("not paired: Watch says so and makes no Station reads", async () => {
  const fetchCalls = forbidFetch();
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: () => null });

  assert.deepEqual(fetchCalls, [], "no loopback or other fetch when not paired");
  assert.ok(stateOf(container) === "not_paired");
  assert.ok(allText(container).includes("Not paired"));
  assert.ok(allText(container).includes("not paired with a Station"));
});

test("paired: link and recent attempts come from the paired client; queue is not reported", async () => {
  const fetchCalls = forbidFetch();
  const client = fakeClient();
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: () => client });

  assert.deepEqual(fetchCalls, []);
  assert.deepEqual(client.calls, ["link", ["linkAttempts", { limit: WATCH_ATTEMPT_LIMIT }]]);
  const html = allText(container);
  assert.ok(stateOf(container) === "ok");
  assert.ok(html.includes("Answering (paired)"));
  assert.ok(html.includes("1 remote system"));
  assert.ok(html.includes("Last attempt started 2 min ago"));
  assert.ok(html.includes("Radio: not observed"));
  assert.ok(html.includes("2 recent, 1 failed"));
  assert.ok(html.includes("process exited OK"), "latest attempt is the newest by start time");
  assert.ok(html.includes("Process success is not delivery"));
  assert.equal(tileText(container, "Outbound queue")[0], "Not reported");
});

test("paired: Station strings are shown as text, never rendered as markup (#105)", async () => {
  forbidFetch();
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: fakeClient() });

  assert.ok(allText(container).includes("Latest: shore<b>, process exited OK"));
  for (const node of [container, ...descendants(container)]) {
    assert.equal(Object.getOwnPropertyDescriptor(node, "innerHTML"), undefined);
    assert.notEqual(node.tag, "b");
  }
});

test("paired: an empty Station reports no attempts rather than an error", async () => {
  forbidFetch();
  const client = fakeClient({
    link: async () => ({ ...LINK, remote_systems: [] }),
    linkAttempts: async () => []
  });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  assert.ok(stateOf(container) === "ok");
  assert.ok(allText(container).includes("No attempts"));
  assert.ok(allText(container).includes("None recorded"));
});

test("HTTP error: 401 is an authorization problem that points at re-pairing", async () => {
  forbidFetch();
  const client = fakeClient({ link: async () => { throw codeError("unauthorized"); } });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  const html = allText(container);
  assert.ok(stateOf(container) === "unauthorized");
  assert.ok(html.includes("Not authorized"));
  assert.ok(html.includes("(401)"));
  assert.ok(html.includes("pair this computer again"));
  assert.ok(!html.includes("Not answering"));
});

test("HTTP error: 403 is an authorization problem that points at the missing permission", async () => {
  forbidFetch();
  const client = fakeClient({ link: async () => { throw codeError("forbidden"); } });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  const html = allText(container);
  assert.ok(stateOf(container) === "forbidden");
  assert.ok(html.includes("Not authorized"));
  assert.ok(html.includes("station_status_read"));
  assert.ok(!html.includes("Not answering"));
});

test("HTTP error: a Station 5xx is a Station error, distinct from auth and unreachable", async () => {
  forbidFetch();
  const client = fakeClient({ linkAttempts: async () => { throw codeError("unavailable"); } });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  const html = allText(container);
  assert.ok(stateOf(container) === "error");
  assert.ok(html.includes("Station error"));
  // The read that did succeed is still shown.
  assert.ok(html.includes("1 remote system"));
});

// #90: a 404 and a 429 are said plainly, not "Station error".
for (const [code, value, note] of [
  ["not_found", "Read not offered", "does not offer this read (404)"],
  ["rate_limited", "Busy, try again shortly", "(429)"]
]) {
  test(`HTTP ${code}: the Station tile says it plainly, not "Station error"`, async () => {
    forbidFetch();
    const client = fakeClient({ linkAttempts: async () => { throw codeError(code); } });
    const container = mountPoint();

    await mountWatchView(container, () => true, { statusClient: client });

    const html = allText(container);
    assert.equal(stateOf(container), code);
    assert.ok(html.includes(value));
    assert.ok(html.includes(note));
    assert.ok(!html.includes("Station error"));
    assert.ok(html.includes("1 remote system"));
  });
}

test("a Station error on one read outranks a 404 or 429 on the other", async () => {
  for (const code of ["not_found", "rate_limited"]) {
    forbidFetch();
    const client = fakeClient({
      link: async () => { throw codeError(code); },
      linkAttempts: async () => { throw codeError("unavailable"); }
    });
    const container = mountPoint();
    await mountWatchView(container, () => true, { statusClient: client });
    assert.equal(stateOf(container), "error", code);
  }
});

test("network failure: shown as unreachable, distinct from authorization", async () => {
  forbidFetch();
  const client = fakeClient({
    link: async () => { throw codeError("connection_failed"); },
    linkAttempts: async () => { throw codeError("connection_failed"); }
  });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  const html = allText(container);
  assert.ok(stateOf(container) === "unreachable");
  assert.ok(html.includes("Not answering"));
  assert.ok(!html.includes("Not authorized"));
  assert.ok(html.includes("Not available: see Station above."));
});

test("errorKind maps device-client failure codes", () => {
  assert.equal(errorKind(codeError("unauthorized")), "unauthorized");
  assert.equal(errorKind(codeError("forbidden")), "forbidden");
  assert.equal(errorKind(codeError("waiting_for_approval")), "waiting_for_approval");
  assert.equal(errorKind(codeError("connection_failed")), "unreachable");
  assert.equal(errorKind(codeError("invalid_response")), "error");
  assert.equal(errorKind(codeError("unavailable")), "error");
  assert.equal(errorKind(codeError("not_found")), "not_found");
  assert.equal(errorKind(codeError("rate_limited")), "rate_limited");
  assert.equal(errorKind(new Error("boom")), "local");
  assert.equal(errorKind(new TypeError("x")), "local");
  assert.equal(errorKind(null), "local");
});

// --- Mixed failures, local errors, radio and link states (review on #84) ----

test("mixed failures: an authorization problem outranks a network failure on the other read", async () => {
  forbidFetch();
  for (const [linkCode, attemptsCode] of [["connection_failed", "forbidden"], ["forbidden", "connection_failed"]]) {
    const client = fakeClient({
      link: async () => { throw codeError(linkCode); },
      linkAttempts: async () => { throw codeError(attemptsCode); }
    });
    const container = mountPoint();
    await mountWatchView(container, () => true, { statusClient: client });
    assert.ok(stateOf(container) === "forbidden", `${linkCode} + ${attemptsCode}`);
  }
});

test("mixed failures: unreachable outranks a Station error, and 401 outranks 403", async () => {
  forbidFetch();
  const cases = [
    [["unavailable", "connection_failed"], "unreachable"],
    [["forbidden", "unauthorized"], "unauthorized"],
    [["invalid_response", "unavailable"], "error"]
  ];
  for (const [[linkCode, attemptsCode], expected] of cases) {
    const client = fakeClient({
      link: async () => { throw codeError(linkCode); },
      linkAttempts: async () => { throw codeError(attemptsCode); }
    });
    const container = mountPoint();
    await mountWatchView(container, () => true, { statusClient: client });
    assert.ok(stateOf(container) === expected, `${linkCode} + ${attemptsCode}`);
  }
});

test("local error: an uncoded failure says the Station was not reached, not a Station error", async () => {
  forbidFetch();
  const client = fakeClient({
    link: async () => { throw new TypeError("subtle.sign failed"); },
    linkAttempts: async () => { throw new TypeError("subtle.sign failed"); }
  });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  const html = allText(container);
  assert.ok(stateOf(container) === "local");
  assert.ok(html.includes("the Station was not reached"));
  assert.ok(!html.includes("Station error"));
});

test("radio states are labelled honestly", async () => {
  forbidFetch();
  const snapshot = (ptt) => ({ observed_at_unix: NOW, frequency_hz: 7000000, mode: "USB", ptt_active: ptt, command_errors: [] });
  const cases = [
    [{ observer: "not_configured", last_snapshot: null, consecutive_failures: 0, last_error: null }, "Radio: not observed"],
    [{ observer: "rigctld_read_only", last_snapshot: null, consecutive_failures: 2, last_error: "x" }, "Radio: no reading yet"],
    [{ observer: "rigctld_read_only", last_snapshot: snapshot(true), consecutive_failures: 0, last_error: null }, "Radio: transmitting"],
    [{ observer: "rigctld_read_only", last_snapshot: snapshot(false), consecutive_failures: 0, last_error: null }, "Radio: PTT off"],
    [{ observer: "rigctld_read_only", last_snapshot: snapshot(null), consecutive_failures: 0, last_error: null }, "Radio: PTT unknown"],
    [{ observer: "rigctld_read_only", last_snapshot: snapshot(false), consecutive_failures: 3, last_error: "x" }, "Radio: PTT off (stale)"]
  ];
  for (const [radio, expected] of cases) {
    const client = fakeClient({ link: async () => ({ ...LINK, radio }) });
    const container = mountPoint();
    await mountWatchView(container, () => true, { statusClient: client });
    assert.ok(allText(container).includes(expected), expected);
  }
});

test("no transport recorder is reported as such, not as zero attempts", async () => {
  forbidFetch();
  const client = fakeClient({ link: async () => ({ ...LINK, transport_recorder_present: false, remote_systems: [] }) });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  assert.ok(allText(container).includes("No recorder"));
  assert.ok(allText(container).includes("No attempt recorded"));
});

test("a Station timestamp ahead of this computer's clock is not shown as recent", async () => {
  forbidFetch();
  const future = { ...LINK.remote_systems[0], last_started_at_unix: NOW + 3600 };
  const client = fakeClient({ link: async () => ({ ...LINK, remote_systems: [future] }) });
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: client });

  assert.ok(allText(container).includes("in the future (clocks disagree)"));
});

// --- DT-17: offline, last-known data with its read time ----------------------

test("Station stops answering: Watch keeps the last link and attempts, marked as of their read time", async () => {
  forbidFetch();
  let down = false;
  const fail = async () => { throw codeError("connection_failed"); };
  const client = fakeClient({
    link: async () => (down ? fail() : LINK),
    linkAttempts: async () => (down ? fail() : ATTEMPTS)
  });
  const container = mountPoint();
  await mountWatchView(container, () => true, { statusClient: client });
  assert.ok(!hasClass(container, "watch-last-known"), "a live read carries no last-known note");

  down = true;
  await mountWatchView(container, () => true, { statusClient: client });
  const html = allText(container);
  assert.ok(stateOf(container) === "unreachable");
  assert.ok(html.includes("Not answering"));
  // Last values stay on screen, not "Not available".
  assert.ok(html.includes("1 remote system"));
  assert.ok(html.includes("2 recent, 1 failed"));
  assert.ok(!html.includes("Not available: see Station above."));
  const notes = html.match(/The Station did not answer\. Showing the last values read, as of \d\d:\d\d; they are not current\./g);
  assert.equal(notes.length, 2, "both the link and attempts tiles carry their read time");
  assert.doesNotMatch(html, /connected|online|contact/i);
});

test("a refusal after a good read shows the refusal, not the older values", async () => {
  forbidFetch();
  let refused = false;
  const client = fakeClient({
    link: async () => { if (refused) throw codeError("forbidden"); return LINK; },
    linkAttempts: async () => { if (refused) throw codeError("forbidden"); return ATTEMPTS; }
  });
  const container = mountPoint();
  await mountWatchView(container, () => true, { statusClient: client });
  refused = true;
  await mountWatchView(container, () => true, { statusClient: client });
  assert.ok(allText(container).includes("Not authorized"));
  assert.ok(!allText(container).includes("1 remote system"));
  assert.ok(!hasClass(container, "watch-last-known"));
});

test("a new pairing never shows the previous pairing's values", async () => {
  forbidFetch();
  const container = mountPoint();
  await mountWatchView(container, () => true, { statusClient: fakeClient() });
  const fail = async () => { throw codeError("connection_failed"); };
  await mountWatchView(container, () => true, { statusClient: fakeClient({ link: fail, linkAttempts: fail }) });
  assert.ok(allText(container).includes("Not available: see Station above."));
  assert.ok(!hasClass(container, "watch-last-known"));
});

// --- #105: built from DOM nodes, never markup --------------------------------

test("#105: the tiles are in order, each a label then its values", async () => {
  forbidFetch();
  const container = mountPoint();

  await mountWatchView(container, () => true, { statusClient: fakeClient() });

  const view = container.children[0];
  assert.equal(view.tag, "div");
  assert.ok(isWatchHeading(view.children[0]), "the view opens with its hidden heading (#354)");
  const tiles = view.children.slice(1);
  const labels = tiles.map((tile) => {
    assert.equal(tile.className, "watch-tile");
    assert.equal(tile.children[0].className, "watch-tile-label");
    // The label's own text; a demo tile's label goes on with a "Demo" badge.
    return tile.children[0].firstChild.textContent;
  });
  assert.deepEqual(labels, [
    "Station",
    "Radio link",
    "Recent link attempts",
    "Outbound queue",
    "Internet (this device, unverified)",
    "Available OMail (all accounts)",
    "OChat"
  ]);
  assert.deepEqual(tileText(container, "Station"), ["Answering (paired)", "Link status read through this computer's pairing."]);
  const availableLabel = tiles[5].children[0];
  const badge = availableLabel.children.find((node) => node.tag === "span");
  assert.equal(badge.className, "badge badge-fixture");
  assert.equal(badge.textContent, "Demo");
});

test("#105: the source writes no markup", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./watch-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

// The Station tile uses the Dashboard's and the status bar's words (DT-25,
// #69): answered or did not answer; never "reachable", "online",
// "connected" or "contact", in any state.
test("Station tile: answering or not answering, never a live-link word, in every state", async () => {
  forbidFetch();
  const fail = (code) => async () => { throw codeError(code); };
  const cases = [
    [null, "Not paired"],
    [fakeClient(), "Answering (paired)"],
    [fakeClient({ link: fail("connection_failed"), linkAttempts: fail("connection_failed") }), "Not answering"],
    [fakeClient({ link: fail("unavailable"), linkAttempts: fail("unavailable") }), "Station error"],
    [fakeClient({ link: fail("unauthorized"), linkAttempts: fail("unauthorized") }), "Not authorized"],
    [fakeClient({ link: fail("forbidden"), linkAttempts: fail("forbidden") }), "Not authorized"],
    [fakeClient({ link: async () => { throw new Error("local"); }, linkAttempts: async () => { throw new Error("local"); } }), "Not read"]
  ];
  for (const [client, value] of cases) {
    const container = mountPoint();
    await mountWatchView(container, () => true, { statusClient: client });
    const [shown, sub] = tileText(container, "Station");
    assert.equal(shown, value);
    assert.doesNotMatch(`${shown} ${sub}`, /reachable|online|connected|contact/i, value);
  }
});

// --- #104: overlapping reads resolved out of order -------------------------
//
// space.js's renderStationDashboardSection bumps a generation on every call
// (Watch/Dashboard toggle, re-pairing) and passes `isCurrent` as "my
// generation is still the newest". `renders()` drives Watch the same way:
// whichever read resolves last, only the newest render may reach the page.

// A promise whose settlement the test controls.
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

// A paired client whose reads stay pending until the test settles them:
// client.reads[i] is the i-th render's { link, attempts } pair.
function pendingClient() {
  const client = { reads: [] };
  client.link = () => {
    const read = { link: deferred(), attempts: null };
    client.reads.push(read);
    return read.link.promise;
  };
  client.linkAttempts = () => {
    const read = client.reads[client.reads.length - 1];
    read.attempts = deferred();
    return read.attempts.promise;
  };
  return client;
}

// Mirrors renderStationDashboardSection's generation check.
function renders(container) {
  let generation = 0;
  return (statusClient) => {
    const mine = ++generation;
    return mountWatchView(container, () => mine === generation, { statusClient });
  };
}

// One read's answer, told apart by the remote system's name.
function answer(read, remote) {
  read.link.resolve({ ...LINK, remote_systems: [{ ...LINK.remote_systems[0], remote_system: remote }] });
  read.attempts.resolve(ATTEMPTS.map((a) => ({ ...a, remote_system: remote })));
}

function refuse(read) {
  read.link.reject(codeError("unauthorized"));
  read.attempts.reject(codeError("unauthorized"));
}

test("#104: two overlapping Watch reads resolved out of order render only the newer one", async () => {
  forbidFetch();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const container = mountPoint();
    const client = pendingClient();
    const render = renders(container);

    const older = render(client);
    const newer = render(client);
    assert.equal(client.reads.length, 2, "both renders' reads are in flight at once");

    answer(client.reads[1], "newer-shore");
    await newer;
    assert.match(allText(container), /Latest: newer-shore/);

    answer(client.reads[0], "older-shore");
    await older;
    await settle();
    assert.match(allText(container), /Latest: newer-shore/, "the newer read still shows after the older one resolves");
    assert.doesNotMatch(allText(container), /older-shore/, "the older read never reaches the page");
    assert.equal(stateOf(container), "ok");
  } finally {
    console.warn = warn;
  }
});

test("#104: a late refusal from a superseded Watch read never replaces the newer answer, nor the reverse", async () => {
  forbidFetch();
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const newerRefused of [false, true]) {
      const container = mountPoint();
      const client = pendingClient();
      const render = renders(container);

      const older = render(client);
      const newer = render(client);
      if (newerRefused) refuse(client.reads[1]);
      else answer(client.reads[1], "newer-shore");
      await newer;
      const expected = newerRefused ? "unauthorized" : "ok";
      assert.equal(stateOf(container), expected);

      if (newerRefused) answer(client.reads[0], "older-shore");
      else refuse(client.reads[0]);
      await older;
      await settle();
      assert.equal(stateOf(container), expected, `newer ${expected} stays after the older read resolves`);
      assert.doesNotMatch(allText(container), /older-shore/);
    }
  } finally {
    console.warn = warn;
  }
});

test("#104: two overlapping Watch reads resolved in order end on the newer one", async () => {
  forbidFetch();
  const container = mountPoint();
  const client = pendingClient();
  const render = renders(container);

  const older = render(client);
  const newer = render(client);
  answer(client.reads[0], "older-shore");
  await older;
  assert.ok(isLoading(container), "the superseded read leaves the newer render's loading state alone");
  answer(client.reads[1], "newer-shore");
  await newer;
  assert.match(allText(container), /Latest: newer-shore/);
  assert.doesNotMatch(allText(container), /older-shore/);
});

test("#104: re-pairing: a late read from the previous pairing never replaces the new pairing's Watch", async () => {
  forbidFetch();
  const container = mountPoint();
  const previous = pendingClient();
  const next = pendingClient();
  let paired = previous;
  const render = renders(container);

  const older = render(() => paired);
  paired = next;
  const newer = render(() => paired);

  answer(next.reads[0], "new-pairing");
  await newer;
  answer(previous.reads[0], "old-pairing");
  await older;
  await settle();
  assert.match(allText(container), /Latest: new-pairing/);
  assert.doesNotMatch(allText(container), /old-pairing/);
});

// #354: in Watch mode the status bar's focus must land on something with a
// name. focusDashboard() looks for the section's first h1 or h2.
test("#354 the status bar's focus lands on Watch's hidden heading, loading or rendered", async () => {
  const { focusDashboard } = await import("../lib/status-bar-nav.js");
  forbidFetch();
  const body = installDocument(Element);
  const section = new Element("div");
  section.id = "station-dashboard-section";
  body.appendChild(section);

  let release;
  const client = fakeClient({ link: () => new Promise((resolve) => { release = resolve; }) });
  const mounting = mountWatchView(section, () => true, { statusClient: client });
  assert.ok(isLoading(section));
  assert.equal(focusDashboard(document), true);
  assert.ok(isWatchHeading(document.activeElement), "loading: focus on the hidden Watch heading");
  assert.equal(document.activeElement.getAttribute("tabindex"), "-1");

  release(LINK);
  await mounting;
  assert.ok(!isLoading(section));
  assert.equal(focusDashboard(document), true);
  assert.ok(isWatchHeading(document.activeElement), "rendered: focus on the hidden Watch heading");
  assert.equal(section.hasAttribute("aria-label"), false, "the section needs no name of its own");
});

test("#369 focus on Watch's loading heading moves to the finished view's heading; other focus stays", async () => {
  const { focusDashboard } = await import("../lib/status-bar-nav.js");
  forbidFetch();
  const body = installDocument(Element);
  const section = new Element("div");
  section.id = "station-dashboard-section";
  body.appendChild(section);
  let release;
  const mounting = mountWatchView(section, () => true,
    { statusClient: fakeClient({ link: () => new Promise((resolve) => { release = resolve; }) }) });
  focusDashboard(document);
  const loadingHeading = document.activeElement;
  assert.ok(isWatchHeading(loadingHeading));

  release(LINK);
  await mounting;
  assert.ok(!isLoading(section));
  assert.notEqual(document.activeElement, loadingHeading);
  assert.ok(isWatchHeading(document.activeElement));
  assert.ok(section.contains(document.activeElement), "focus is on the heading now in the page");

  // The next render, with focus somewhere else, leaves it there.
  const elsewhere = new Element("button");
  body.appendChild(elsewhere);
  elsewhere.focus();
  await mountWatchView(section, () => true, { statusClient: fakeClient() });
  assert.equal(document.activeElement, elsewhere);
});
