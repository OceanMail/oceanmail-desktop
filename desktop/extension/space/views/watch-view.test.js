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

for (const code of ["unauthorized", "forbidden"]) {
  test(`HTTP error: ${code} is shown as an authorization problem, not unreachable`, async () => {
    forbidFetch();
    const client = fakeClient({ link: async () => { throw codeError(code); } });
    const container = { innerHTML: "" };

    await mountWatchView(container, () => true, { statusClient: client });

    const html = container.innerHTML;
    assert.ok(html.includes('data-station-state="auth"'));
    assert.ok(html.includes("Not authorized"));
    assert.ok(!html.includes("Unreachable"));
  });
}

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
  assert.equal(errorKind(codeError("unauthorized")), "auth");
  assert.equal(errorKind(codeError("forbidden")), "auth");
  assert.equal(errorKind(codeError("connection_failed")), "unreachable");
  assert.equal(errorKind(codeError("invalid_response")), "error");
  assert.equal(errorKind(new Error("boom")), "error");
  assert.equal(errorKind(null), "error");
});
