import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mountDashboardView, buildPairedDashboardModel, readProblem, radioTile } from "./dashboard-view.js";
import { failure } from "../../station/device-pairing.js";

// STATIC / UNIT. The Dashboard reads only through an injected paired device
// client (health(), link()); a fetch spy proves it never falls back to the
// unauthenticated loopback routes. Also covers the stale-async-response race:
// `renderStationDashboardSection` (space.js) can call this again (the user
// re-clicks the Watch/Dashboard toggle) before a prior call's Station reads
// have resolved.

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;
const LOADING_HTML = `<h1>Dashboard</h1><p class="placeholder-copy">Loading Station state…</p>`;
const NOW = Math.floor(Date.now() / 1000);
let fetchCalls;

beforeEach(() => {
  fetchCalls = [];
  globalThis.fetch = async (url) => {
    fetchCalls.push(String(url));
    throw new Error("the Dashboard must not call fetch directly");
  };
  // Escapes like the browser so untrusted Station text can be checked.
  globalThis.document = {
    createElement: () => {
      let text = "";
      return {
        set textContent(v) { text = String(v); },
        get innerHTML() { return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
      };
    }
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
});

const HEALTH = Object.freeze({
  status: "ok", service: "oceanmail-station", api_version: "v1",
  service_version: "0.9.1", station_id: "station-boat"
});

function linkSummary(overrides = {}) {
  return {
    observed_at_unix: NOW,
    transport_recorder_present: true,
    remote_systems: [
      { remote_system: "shore-a", attempts_recorded: 3, attempts_without_finish: 0, last_started_at_unix: NOW - 600,
        last_finished_at_unix: NOW - 590, last_process_success_at_unix: NOW - 590, last_process_failure_at_unix: null,
        last_progress_at_unix: NOW - 590 },
      { remote_system: "shore-b", attempts_recorded: 1, attempts_without_finish: 1, last_started_at_unix: NOW - 120,
        last_finished_at_unix: null, last_process_success_at_unix: null, last_process_failure_at_unix: null,
        last_progress_at_unix: null }
    ],
    radio: {
      observer: "rigctld_read_only", last_attempt_at_unix: NOW - 5, last_success_at_unix: NOW - 5,
      consecutive_failures: 0, last_error: null, last_snapshot_age_seconds: 5,
      last_snapshot: { observed_at_unix: NOW - 5, frequency_hz: 14105000, mode: "USB", passband_hz: 2400,
        ptt_active: false, command_errors: [] },
      note: "n"
    },
    not_available: [],
    note: "n",
    ...overrides
  };
}

function fakeClient({ health = async () => HEALTH, link = async () => linkSummary() } = {}) {
  const calls = [];
  return {
    calls,
    health: () => { calls.push("health"); return health(); },
    link: () => { calls.push("link"); return link(); }
  };
}

test("a render already superseded before it starts writes nothing and reads nothing", async () => {
  // Codex review finding on oceanmail-desktop#1: a call stale before it
  // starts must not stomp a current render with its own placeholder.
  const client = fakeClient();
  const container = { innerHTML: "already showing a completed, current render" };

  await mountDashboardView(container, () => false, { statusClient: client });

  assert.equal(container.innerHTML, "already showing a completed, current render");
  assert.deepEqual(client.calls, []);
});

test("a render that becomes stale only after its Station reads resolve keeps its own loading state", async () => {
  const container = { innerHTML: "" };
  let checks = 0;
  const isCurrent = () => checks++ === 0;

  await mountDashboardView(container, isCurrent, { statusClient: fakeClient() });

  assert.equal(container.innerHTML, LOADING_HTML);
});

test("not paired: says so and makes no Station or loopback reads", async () => {
  for (const statusClient of [undefined, null, () => null]) {
    const container = { innerHTML: "" };
    await mountDashboardView(container, () => true, statusClient === undefined ? undefined : { statusClient });
    assert.match(container.innerHTML, /Not paired/);
    assert.match(container.innerHTML, /not paired with a Station/);
    assert.ok(!container.innerHTML.includes("Unreachable"));
    assert.ok(!container.innerHTML.includes("Messages waiting to leave</span><span class=\"field-value\""));
  }
  assert.deepEqual(fetchCalls, [], "no loopback reads");
});

test("paired success: health and radio/peer fields come from the client; unserved tiles say not reported", async () => {
  const client = fakeClient();
  const container = { innerHTML: "" };

  await mountDashboardView(container, () => true, { statusClient: () => client });

  const html = container.innerHTML;
  assert.deepEqual(client.calls.sort(), ["health", "link"]);
  assert.deepEqual(fetchCalls, []);
  assert.match(html, /Connected/);
  assert.match(html, /station-boat · version 0\.9\.1/);
  assert.match(html, /14105\.0 kHz/);
  assert.match(html, /Mode USB, PTT off/);
  assert.match(html, /Last link attempt: shore-b/, "the most recently started peer");
  assert.match(html, /Messages waiting to leave: not reported by the Station yet/);
  assert.match(html, /Storage security: not reported by the Station yet/);
  assert.ok(!/field-label">Messages waiting to leave/.test(html), "no queue count");
  assert.ok(!html.includes("Production storage ready"), "no storage values");
  assert.ok(!html.includes("Unreachable"));
});

test("a 401 or 403 from the Station is an authorization problem, not unreachable", async () => {
  for (const code of ["unauthorized", "forbidden"]) {
    // Health is public on the LAN listener, so the usual case is link() refused.
    const linkRefused = { innerHTML: "" };
    await mountDashboardView(linkRefused, () => true, {
      statusClient: fakeClient({ link: async () => { throw failure(code); } })
    });
    assert.match(linkRefused.innerHTML, /Connected/);
    assert.match(linkRefused.innerHTML, /Not authorized/);
    assert.ok(!linkRefused.innerHTML.includes("Unreachable"), code);

    const allRefused = { innerHTML: "" };
    await mountDashboardView(allRefused, () => true, {
      statusClient: fakeClient({ health: async () => { throw failure(code); }, link: async () => { throw failure(code); } })
    });
    assert.match(allRefused.innerHTML, /Not authorized/);
    assert.match(allRefused.innerHTML, /Not available: not authorized by the Station/);
    assert.ok(!allRefused.innerHTML.includes("Unreachable"), code);
  }
});

test("network failure shows unreachable and no values", async () => {
  const fail = async () => { throw failure("connection_failed"); };
  const container = { innerHTML: "" };
  await mountDashboardView(container, () => true, { statusClient: fakeClient({ health: fail, link: fail }) });
  assert.match(container.innerHTML, /Unreachable/);
  assert.match(container.innerHTML, /Not available: Station unreachable/);
  assert.ok(!container.innerHTML.includes("kHz"));
});

test("an HTTP error or another Station at the paired address is a Station error", async () => {
  for (const code of ["unavailable", "invalid_response", "station_mismatch"]) {
    const fail = async () => { throw failure(code); };
    const container = { innerHTML: "" };
    await mountDashboardView(container, () => true, { statusClient: fakeClient({ health: fail, link: fail }) });
    assert.match(container.innerHTML, code === "station_mismatch" ? /Different Station/ : /Station error/);
    assert.ok(!container.innerHTML.includes("Unreachable"), code);
    assert.ok(!container.innerHTML.includes("Connected"), code);
  }
});

test("readProblem maps codes; unknown errors are Station errors", () => {
  assert.equal(readProblem(failure("unauthorized")).state, "auth");
  assert.equal(readProblem(failure("forbidden")).state, "auth");
  assert.equal(readProblem(failure("connection_failed")).state, "unreachable");
  assert.equal(readProblem(new Error("x")).state, "error");
  assert.equal(readProblem(null).state, "error");
});

test("radio tile: no observer is unknown, not idle; stale readings warn", () => {
  const none = radioTile(linkSummary({ radio: { ...linkSummary().radio, observer: "not_configured", last_snapshot: null } }), NOW);
  assert.equal(none.state, "none");
  assert.match(none.detail, /unknown, not idle/);

  const stale = radioTile(linkSummary({ radio: { ...linkSummary().radio, consecutive_failures: 2 } }), NOW);
  assert.equal(stale.state, "warn");
  assert.match(stale.detail, /last 2 poll\(s\) failed/);

  const noPeers = radioTile(linkSummary({ transport_recorder_present: false, remote_systems: [] }), NOW);
  assert.match(noPeers.detail, /No link attempts recorded/);
});

test("model keeps queue, observer and security null even when connected", () => {
  const model = buildPairedDashboardModel({
    paired: true, health: HEALTH, healthError: null, link: linkSummary(), linkError: null,
    internetOnline: true, nowUnix: NOW
  });
  assert.equal(model.connection.state, "connected");
  assert.equal(model.queue, null);
  assert.equal(model.observer, null);
  assert.equal(model.security, null);
  assert.deepEqual(model.warnings, []);
});
