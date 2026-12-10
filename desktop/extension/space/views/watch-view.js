// Watch / Compact mode: a dense, high-value-only presentation suitable for
// leaving OceanMail visible aboard a vessel underway
// (docs/design/desktop-interface-inheritance.md, "Compact/watch mode").
// This is deliberately NOT the same feature as collapsing the primary
// navigation rail — it replaces the main content region with a single
// column of the highest-value status tiles.
//
// Station data comes only from the paired ADR-013 device client
// (station/pairing-service.js), never from unauthenticated loopback: the
// Station refuses every loopback route but /api/v1/health (Station #116),
// and its LAN listener serves no queue routes. So:
//  - not paired: Watch says so and makes no Station reads at all;
//  - paired: link state and recent link attempts come from
//    /api/v1/link and /api/v1/link/attempts through the device client;
//  - outbound queue size and history are "not reported" until the Station
//    serves them on the LAN listener;
//  - 401/403 is an authorization problem, shown distinctly from
//    "unreachable".
// OChat activity is deferred (Chat is not implemented) and labelled so.

import { getAllFixtureAvailableRows } from "../fixtures/available-fixtures.js";

// Recent link attempts shown in Watch. Small on purpose: Watch is a glance.
export const WATCH_ATTEMPT_LIMIT = 5;

/**
 * @param {HTMLElement} container
 * @param {() => boolean} [isCurrent] - See `mountDashboardView`'s parameter
 *   of the same name (dashboard-view.js): checked both before this call
 *   writes anything and again after the async Station reads resolve, so a
 *   superseded call neither stomps an up-to-date render with its own
 *   "Loading…" placeholder nor overwrites it with stale final content.
 * @param {object} [options]
 * @param {object|(() => object|null)|null} [options.statusClient] - the
 *   paired device client (exposing link() and linkAttempts()), a function
 *   returning the current one, or null. Null means not paired.
 */
export async function mountWatchView(container, isCurrent = () => true, { statusClient = null } = {}) {
  if (!isCurrent()) {
    return;
  }
  const client = (typeof statusClient === "function" ? statusClient() : statusClient) || null;

  let station;
  if (!client) {
    station = { state: "not_paired" };
  } else {
    container.replaceChildren(el("p", "placeholder-copy", "Loading Watch view…"));
    station = await readStation(client);
    if (!isCurrent()) {
      return;
    }
  }

  container.replaceChildren(
    renderWatch(station, {
      internetOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
      nowUnix: Math.floor(Date.now() / 1000)
    })
  );
}

// Reads link and recent attempts in parallel. Each read fails on its own;
// the Station tile shows the most actionable failure (ERROR_RANK), so a
// 403 on one read is not hidden by a network failure on the other.
async function readStation(client) {
  const [link, attempts] = await Promise.all([
    settle("link", () => client.link()),
    settle("linkAttempts", () => client.linkAttempts({ limit: WATCH_ATTEMPT_LIMIT }))
  ]);
  const kinds = [link, attempts].filter((r) => r.error).map((r) => errorKind(r.error));
  kinds.sort((a, b) => ERROR_RANK.indexOf(a) - ERROR_RANK.indexOf(b));
  return {
    state: kinds[0] ?? "ok",
    link: link.value ?? null,
    attempts: attempts.value ?? null
  };
}

async function settle(name, read) {
  try {
    return { value: await read() };
  } catch (error) {
    // Device-client errors carry only a code (no URLs or headers); log the
    // code, or the error class for an uncoded local failure.
    console.warn(`[OceanMail] Watch: ${name} failed: ${error?.code ?? error?.name ?? "unknown"}`);
    return { error };
  }
}

// Most actionable first: an authorization problem needs an admin, an
// unreachable Station needs the network, a Station error needs the Station,
// and a local error never reached the Station at all.
const ERROR_RANK = Object.freeze(["unauthorized", "forbidden", "unreachable", "error", "local"]);

// Device-client failure codes (station/device-pairing.js) to Watch states.
// An error without a code (e.g. signing with a bad local key, or a bug)
// never reached the Station, so it is "local", not a Station error.
export function errorKind(err) {
  switch (err && err.code) {
    case "unauthorized":
      return "unauthorized";
    case "forbidden":
      return "forbidden";
    case "connection_failed":
      return "unreachable";
    case undefined:
    case null:
    case "":
      return "local";
    default:
      return "error";
  }
}

const STATION_TILE = Object.freeze({
  not_paired: { value: "Not paired", sub: "Pair this computer with the Station on this page." },
  ok: { value: "Reachable (paired)", sub: "Link status read through this computer's pairing." },
  // device-pairing.js authedGet has already re-proved possession once, so
  // a 401 here usually means the Station no longer accepts this device.
  unauthorized: {
    value: "Not authorized",
    sub: "The Station refused this computer's credential (401). It may have been revoked; pair this computer again."
  },
  forbidden: {
    value: "Not authorized",
    sub: "This computer's credential lacks a Station permission (403). A Station admin must grant station_status_read."
  },
  unreachable: { value: "Unreachable", sub: "Paired, but the Station did not answer." },
  error: { value: "Station error", sub: "The Station answered with an error or a response that failed validation." },
  local: { value: "Not read", sub: "This computer could not make the request (a local error); the Station was not reached." }
});

// Built with DOM APIs, never innerHTML (Desktop #105): Station strings
// reach the page only as text nodes, so they cannot inject markup.
export function renderWatch(station, { internetOnline, nowUnix }) {
  const stationTile = STATION_TILE[station.state] || STATION_TILE.error;
  const availableCount = getAllFixtureAvailableRows().filter((r) => r.eligible).length;
  const root = el("div", "watch-view");
  root.setAttribute("data-station-state", station.state);
  root.append(
    tile("Station", [value(stationTile.value), sub(stationTile.sub)]),
    tile("Radio link", linkTile(station, nowUnix)),
    tile("Recent link attempts", attemptsTile(station, nowUnix)),
    tile("Outbound queue", [
      value("Not reported"),
      sub("The Station does not yet serve queue size or history to paired computers.")
    ]),
    tile("Internet (this device, unverified)", [value(internetOnline ? "Unverified" : "Offline")]),
    tile(
      ["Available OMail (all accounts) ", el("span", "badge badge-fixture", "Demo")],
      [
        value(`${availableCount} waiting`),
        sub("Per-account detail: open Available under each account's Mail folder")
      ]
    ),
    tile("OChat", [value("Not implemented"), sub("Deferred to a later tranche")])
  );
  return root;
}

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function tile(label, body) {
  return el("div", "watch-tile", el("div", "watch-tile-label", ...[label].flat()), ...body);
}

function value(text) {
  return el("div", "watch-tile-value", text);
}

function sub(text) {
  return el("div", "watch-tile-sub", text);
}

function notShown(station) {
  return station.state === "not_paired" ? "Not available: not paired with a Station." : "Not available: see Station above.";
}

function linkTile(station, nowUnix) {
  const link = station.link;
  if (!link) {
    return [value("—"), sub(notShown(station))];
  }
  const systems = link.remote_systems;
  const lastStarted = systems.reduce((max, s) => Math.max(max, s.last_started_at_unix), -1);
  const text = !link.transport_recorder_present
    ? "No recorder"
    : systems.length === 0
      ? "No attempts"
      : `${systems.length} remote system${systems.length === 1 ? "" : "s"}`;
  const started = lastStarted >= 0 ? `Last attempt started ${ago(lastStarted, nowUnix)}` : "No attempt recorded";
  return [value(text), sub(`${started} · Radio: ${radioText(link.radio)}`)];
}
function radioText(radio) {
  if (radio.observer === "not_configured") return "not observed";
  if (radio.last_snapshot === null) return "no reading yet";
  const ptt = radio.last_snapshot.ptt_active;
  const state = ptt === null ? "PTT unknown" : ptt ? "transmitting" : "PTT off";
  return radio.consecutive_failures > 0 ? `${state} (stale)` : state;
}

const ATTEMPT_LABELS = Object.freeze({
  no_finish_recorded: "no finish recorded",
  process_exit_success: "process exited OK",
  process_exit_failure: "process failed"
});

function attemptsTile(station, nowUnix) {
  const attempts = station.attempts;
  if (!attempts) {
    return [value("—"), sub(notShown(station))];
  }
  if (attempts.length === 0) {
    return [value("None recorded")];
  }
  const latest = attempts.reduce((a, b) => (b.started_at_unix > a.started_at_unix ? b : a));
  const failures = attempts.filter((a) => a.recorded_state === "process_exit_failure").length;
  const label = ATTEMPT_LABELS[latest.recorded_state] || latest.recorded_state;
  return [
    value(`${attempts.length} recent, ${failures} failed`),
    sub(`Latest: ${latest.remote_system}, ${label}, ${ago(latest.started_at_unix, nowUnix)}. Process success is not delivery.`)
  ];
}

function ago(unix, nowUnix) {
  // A Station clock ahead of this computer's must not read as "just now".
  if (unix - nowUnix > 60) return "in the future (clocks disagree)";
  const s = Math.max(0, nowUnix - unix);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
