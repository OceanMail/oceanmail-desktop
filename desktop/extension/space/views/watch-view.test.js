import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mountWatchView, errorKind, WATCH_ATTEMPT_LIMIT } from "./watch-view.js";

// Watch reads the Station only through the paired device client (Desktop
// #81). Any global fetch is a loopback read and fails the test.

const originalFetch = globalThis.fetch;
const LOADING_HTML = `<p class="placeholder-copy">Loading Watch view…</p>`;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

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
  const container = { innerHTML: "already showing a completed, current render" };

  await mountWatchView(container, () => false, { statusClient: fakeClient() });

  assert.equal(container.innerHTML, "already showing a completed, current render");
});

test("a render that becomes stale only after its Station reads resolve still shows its own loading state, never stale final content", async () => {
  forbidFetch();
  const container = { innerHTML: "" };
  let checks = 0;
  const isCurrent = () => checks++ === 0;

  await mountWatchView(container, isCurrent, { statusClient: fakeClient() });

  assert.equal(container.innerHTML, LOADING_HTML);
});

test("a still-current watch render replaces the loading placeholder", async () => {
  forbidFetch();
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: fakeClient() });

  assert.notEqual(container.innerHTML, LOADING_HTML);
  assert.ok(container.innerHTML.includes("watch-view"));
});

test("mountWatchView defaults to current and not paired when given no arguments", async () => {
  const fetchCalls = forbidFetch();
  const container = { innerHTML: "" };

  await mountWatchView(container);

  assert.ok(container.innerHTML.includes('data-station-state="not_paired"'));
  assert.deepEqual(fetchCalls, []);
});

// --- Acceptance criteria (Desktop #81) --------------------------------------

test("not paired: Watch says so and makes no Station reads", async () => {
  const fetchCalls = forbidFetch();
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: () => null });

  assert.deepEqual(fetchCalls, [], "no loopback or other fetch when not paired");
  assert.ok(container.innerHTML.includes('data-station-state="not_paired"'));
  assert.ok(container.innerHTML.includes("Not paired"));
  assert.ok(container.innerHTML.includes("not paired with a Station"));
});

test("paired: link and recent attempts come from the paired client; queue is not reported", async () => {
  const fetchCalls = forbidFetch();
  const client = fakeClient();
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: () => client });

  assert.deepEqual(fetchCalls, []);
  assert.deepEqual(client.calls, ["link", ["linkAttempts", { limit: WATCH_ATTEMPT_LIMIT }]]);
  const html = container.innerHTML;
  assert.ok(html.includes('data-station-state="ok"'));
  assert.ok(html.includes("Reachable (paired)"));
  assert.ok(html.includes("1 remote system"));
  assert.ok(html.includes("Last attempt started 2 min ago"));
  assert.ok(html.includes("Radio: not observed"));
  assert.ok(html.includes("2 recent, 1 failed"));
  assert.ok(html.includes("process exited OK"), "latest attempt is the newest by start time");
  assert.ok(html.includes("Process success is not delivery"));
  assert.match(html, /Outbound queue<\/div>\s*<div class="watch-tile-value">Not reported/);
});

test("paired: Station strings are escaped, never rendered as markup", async () => {
  forbidFetch();
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: fakeClient() });

  assert.ok(!container.innerHTML.includes("shore<b>"));
  assert.ok(container.innerHTML.includes("shore&lt;b&gt;"));
});

test("paired: an empty Station reports no attempts rather than an error", async () => {
  forbidFetch();
  const client = fakeClient({
    link: async () => ({ ...LINK, remote_systems: [] }),
    linkAttempts: async () => []
  });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  assert.ok(container.innerHTML.includes('data-station-state="ok"'));
  assert.ok(container.innerHTML.includes("No attempts"));
  assert.ok(container.innerHTML.includes("None recorded"));
});

test("HTTP error: 401 is an authorization problem that points at re-pairing", async () => {
  forbidFetch();
  const client = fakeClient({ link: async () => { throw codeError("unauthorized"); } });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  const html = container.innerHTML;
  assert.ok(html.includes('data-station-state="unauthorized"'));
  assert.ok(html.includes("Not authorized"));
  assert.ok(html.includes("(401)"));
  assert.ok(html.includes("pair this computer again"));
  assert.ok(!html.includes("Unreachable"));
});

test("HTTP error: 403 is an authorization problem that points at the missing permission", async () => {
  forbidFetch();
  const client = fakeClient({ link: async () => { throw codeError("forbidden"); } });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  const html = container.innerHTML;
  assert.ok(html.includes('data-station-state="forbidden"'));
  assert.ok(html.includes("Not authorized"));
  assert.ok(html.includes("station_status_read"));
  assert.ok(!html.includes("Unreachable"));
});

test("HTTP error: a Station 5xx is a Station error, distinct from auth and unreachable", async () => {
  forbidFetch();
  const client = fakeClient({ linkAttempts: async () => { throw codeError("unavailable"); } });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  const html = container.innerHTML;
  assert.ok(html.includes('data-station-state="error"'));
  assert.ok(html.includes("Station error"));
  // The read that did succeed is still shown.
  assert.ok(html.includes("1 remote system"));
});

test("network failure: shown as unreachable, distinct from authorization", async () => {
  forbidFetch();
  const client = fakeClient({
    link: async () => { throw codeError("connection_failed"); },
    linkAttempts: async () => { throw codeError("connection_failed"); }
  });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  const html = container.innerHTML;
  assert.ok(html.includes('data-station-state="unreachable"'));
  assert.ok(html.includes("Unreachable"));
  assert.ok(!html.includes("Not authorized"));
  assert.ok(html.includes("Not available: see Station above."));
});

test("errorKind maps device-client failure codes", () => {
  assert.equal(errorKind(codeError("unauthorized")), "unauthorized");
  assert.equal(errorKind(codeError("forbidden")), "forbidden");
  assert.equal(errorKind(codeError("connection_failed")), "unreachable");
  assert.equal(errorKind(codeError("invalid_response")), "error");
  assert.equal(errorKind(codeError("rate_limited")), "error");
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
    const container = { innerHTML: "" };
    await mountWatchView(container, () => true, { statusClient: client });
    assert.ok(container.innerHTML.includes('data-station-state="forbidden"'), `${linkCode} + ${attemptsCode}`);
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
    const container = { innerHTML: "" };
    await mountWatchView(container, () => true, { statusClient: client });
    assert.ok(container.innerHTML.includes(`data-station-state="${expected}"`), `${linkCode} + ${attemptsCode}`);
  }
});

test("local error: an uncoded failure says the Station was not reached, not a Station error", async () => {
  forbidFetch();
  const client = fakeClient({
    link: async () => { throw new TypeError("subtle.sign failed"); },
    linkAttempts: async () => { throw new TypeError("subtle.sign failed"); }
  });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  const html = container.innerHTML;
  assert.ok(html.includes('data-station-state="local"'));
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
    const container = { innerHTML: "" };
    await mountWatchView(container, () => true, { statusClient: client });
    assert.ok(container.innerHTML.includes(expected), expected);
  }
});

test("no transport recorder is reported as such, not as zero attempts", async () => {
  forbidFetch();
  const client = fakeClient({ link: async () => ({ ...LINK, transport_recorder_present: false, remote_systems: [] }) });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  assert.ok(container.innerHTML.includes("No recorder"));
  assert.ok(container.innerHTML.includes("No attempt recorded"));
});

test("a Station timestamp ahead of this computer's clock is not shown as recent", async () => {
  forbidFetch();
  const future = { ...LINK.remote_systems[0], last_started_at_unix: NOW + 3600 };
  const client = fakeClient({ link: async () => ({ ...LINK, remote_systems: [future] }) });
  const container = { innerHTML: "" };

  await mountWatchView(container, () => true, { statusClient: client });

  assert.ok(container.innerHTML.includes("in the future (clocks disagree)"));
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
  const container = { innerHTML: "" };
  await mountWatchView(container, () => true, { statusClient: client });
  assert.ok(!container.innerHTML.includes("watch-last-known"), "a live read carries no last-known note");

  down = true;
  await mountWatchView(container, () => true, { statusClient: client });
  const html = container.innerHTML;
  assert.ok(html.includes('data-station-state="unreachable"'));
  assert.ok(html.includes("Unreachable"));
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
  const container = { innerHTML: "" };
  await mountWatchView(container, () => true, { statusClient: client });
  refused = true;
  await mountWatchView(container, () => true, { statusClient: client });
  assert.ok(container.innerHTML.includes("Not authorized"));
  assert.ok(!container.innerHTML.includes("1 remote system"));
  assert.ok(!container.innerHTML.includes("watch-last-known"));
});

test("a new pairing never shows the previous pairing's values", async () => {
  forbidFetch();
  const container = { innerHTML: "" };
  await mountWatchView(container, () => true, { statusClient: fakeClient() });
  const fail = async () => { throw codeError("connection_failed"); };
  await mountWatchView(container, () => true, { statusClient: fakeClient({ link: fail, linkAttempts: fail }) });
  assert.ok(container.innerHTML.includes("Not available: see Station above."));
  assert.ok(!container.innerHTML.includes("watch-last-known"));
});
