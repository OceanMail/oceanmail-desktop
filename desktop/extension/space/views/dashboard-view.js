// Dashboard view: opened from the persistent status pill. Renders
// models/dashboard-model.js's view-model, built from real Station responses
// plus this device's own navigator.onLine signal. Never fabricates
// observations — see dashboard-model.js for the exact real/gap boundary.
//
// Station reads go only through the paired device client (ADR-013,
// station/device-pairing.js): health() and link() on the paired origin.
// Without a paired client the Dashboard reads nothing. It never falls back
// to the unauthenticated loopback routes, which a current Station refuses
// and its LAN listener does not serve.

import { buildDashboardModel } from "../models/dashboard-model.js";
import { formatBytes, formatDuration } from "../lib/freshness.js";
import { DASHBOARD_PREVIEW } from "../fixtures/dashboard-preview-fixtures.js";

/**
 * @param {HTMLElement} container
 * @param {() => boolean} [isCurrent] - Checked both before this call writes
 *   anything and again after the async Station reads resolve, right before
 *   the final render write. Defaults to always-current for direct callers.
 *   A caller that can re-trigger this mount before a prior call's own
 *   preceding async work (e.g. loading preferences) or Station reads
 *   resolve (a toggle a user can click repeatedly) must pass a real check:
 *   the entry check stops an already-superseded call from ever replacing an
 *   up-to-date render with its own "Loading…" placeholder — a call stale
 *   only *after* the reads still needs the second check, since it already
 *   passed the entry check and wrote that placeholder itself — see
 *   space.js's `renderStationDashboardSection`.
 * @param {object} [options]
 * @param {object|(() => object|null)|null} [options.statusClient] - the
 *   paired device client (health(), link()), or a function returning the
 *   current one or null. Null means not paired.
 */
export async function mountDashboardView(container, isCurrent = () => true, { statusClient = null } = {}) {
  if (!isCurrent()) {
    // Already superseded before doing anything: leave whatever the current
    // render put in the container alone, including its own loading state.
    return;
  }
  const client = (typeof statusClient === "function" ? statusClient() : statusClient) || null;

  let reads = { health: null, link: null, healthError: null, linkError: null };
  if (client) {
    container.innerHTML = `<h1>Dashboard</h1><p class="placeholder-copy">Loading Station state…</p>`;
    const [health, link] = await Promise.allSettled([client.health(), client.link()]);
    if (!isCurrent()) {
      // A newer render (e.g. a fast second toggle click) has already started
      // or finished; applying this now-stale response would overwrite it.
      return;
    }
    reads = {
      health: health.status === "fulfilled" ? health.value : null,
      healthError: health.status === "rejected" ? health.reason : null,
      link: link.status === "fulfilled" ? link.value : null,
      linkError: link.status === "rejected" ? link.reason : null
    };
  }

  const nowUnix = Math.floor(Date.now() / 1000);
  const model = buildPairedDashboardModel({
    paired: Boolean(client),
    ...reads,
    internetOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
    nowUnix
  });

  container.innerHTML = renderDashboard(model, previewOn ? DASHBOARD_PREVIEW : null);
  wirePreviewToggle(container, isCurrent, statusClient);
}

/**
 * Builds the Dashboard view-model from what the paired client returned.
 * The LAN API serves health and link only; the Station record, outbound
 * queue, observer and storage security stay null so their cards say "not
 * reported", never a value from a failed or absent read.
 * @returns {object} buildDashboardModel() output plus `connection` and `radio`
 */
export function buildPairedDashboardModel({ paired, health, healthError, link, linkError, internetOnline, nowUnix }) {
  const base = buildDashboardModel({
    health,
    station: null,
    outboundQueue: null,
    observerStatus: null,
    storageSecurity: null,
    internetOnline,
    nowUnix
  });

  let connection;
  if (!paired) {
    connection = { state: "not_paired", text: "This computer is not paired with a Station. Pair it on this page to see Station state." };
  } else if (health) {
    connection = { state: "connected", text: "" };
  } else {
    connection = readProblem(healthError);
  }

  let radio = null;
  if (connection.state === "connected") {
    radio = link ? radioTile(link, nowUnix) : radioProblemTile(readProblem(linkError));
  }

  const warnings = [];
  if (connection.state === "not_paired") {
    warnings.push({ severity: "info", message: connection.text });
  } else if (connection.state !== "connected") {
    warnings.push({ severity: "warning", message: `${connection.text} Communications state below is unavailable, not zero.` });
  } else {
    warnings.push(...base.warnings);
    if (!link && linkError) {
      warnings.push({ severity: "warning", message: `Radio and link status: ${readProblem(linkError).text}` });
    }
  }

  return { ...base, connection, radio, warnings };
}

/**
 * Maps a device-client failure code to what the user is told. 401/403 are
 * authorization problems, never "unreachable".
 */
export function readProblem(error) {
  switch (error && error.code) {
    case "unauthorized":
      return { state: "auth", label: "Not authorized", text: "The Station refused this computer's credential. Pair this computer again." };
    case "forbidden":
      return { state: "auth", label: "Not authorized", text: "This computer is paired but lacks the Station permission to read status. A Station admin can grant it." };
    case "connection_failed":
      return { state: "unreachable", label: "Unreachable", text: "The paired Station did not answer. Check that it is on and on this network." };
    case "station_mismatch":
      return { state: "error", label: "Different Station", text: "A different Station answered at the paired address." };
    default:
      return { state: "error", label: "Station error", text: "The Station returned an error or a response this version cannot read." };
  }
}

function radioProblemTile(problem) {
  return { state: problem.state === "auth" ? "down" : "none", label: problem.label, detail: problem.text };
}

function ago(nowUnix, unix) {
  return `${formatDuration(Math.max(0, nowUnix - unix))} ago`;
}

/**
 * Radio tile from the Station link summary (parseLinkSummary output).
 * Radio readings are not message evidence, and "no observer" is unknown,
 * not idle.
 */
export function radioTile(link, nowUnix) {
  const r = link.radio;
  let tile;
  if (r.observer === "not_configured") {
    tile = { state: "none", label: "Not observed", detail: "No radio observer is configured on the Station. State unknown, not idle." };
  } else if (r.last_snapshot === null) {
    tile = {
      state: "warn",
      label: "No reading yet",
      detail: `The Station's radio observer has no reading (failures: ${r.consecutive_failures}).`
    };
  } else {
    const s = r.last_snapshot;
    const freq = s.frequency_hz === null ? "Frequency unknown" : `${(s.frequency_hz / 1000).toFixed(1)} kHz`;
    const ptt = s.ptt_active === null ? "PTT unknown" : s.ptt_active ? "transmitting" : "PTT off";
    const stale = r.consecutive_failures > 0 ? ` Stale: last ${r.consecutive_failures} poll(s) failed.` : "";
    tile = {
      state: r.consecutive_failures > 0 ? "warn" : "ok",
      label: freq,
      detail: `Mode ${s.mode ?? "unknown"}, ${ptt}, reading ${ago(nowUnix, s.observed_at_unix)}.${stale}`
    };
  }
  let peers;
  if (!link.transport_recorder_present || link.remote_systems.length === 0) {
    peers = "No link attempts recorded.";
  } else {
    const last = link.remote_systems.reduce((a, b) => (b.last_started_at_unix > a.last_started_at_unix ? b : a));
    peers = `Last link attempt: ${last.remote_system}, started ${ago(nowUnix, last.last_started_at_unix)}.`;
  }
  return { ...tile, detail: `${tile.detail} ${peers}` };
}

// Sample-data preview switch. Kept in memory for this page only, so a
// restart always comes back to the real-data view.
let previewOn = false;

/** Test hook: reset or set the preview switch. */
export function setDashboardPreview(on) {
  previewOn = Boolean(on);
}

function wirePreviewToggle(container, isCurrent, statusClient) {
  const button = typeof container.querySelector === "function" ? container.querySelector('[data-action="toggle-preview"]') : null;
  if (!button) {
    return;
  }
  button.addEventListener("click", () => {
    previewOn = !previewOn;
    mountDashboardView(container, isCurrent, { statusClient });
  });
}

// Layout follows the OceanMail dashboard mockup: a row of status tiles,
// then transfer and budget cards, then data and position cards, then the
// stations-in-range freshness strip. A tile the Station cannot fill yet is
// drawn in its "not reported" state, never with sample numbers, unless the
// user switches on the sample-data preview. Then every previewed value
// carries a "Demo data" badge and the page shows a demo-data notice.
const NOT_REPORTED = "Not reported by the Station yet";
const NOT_REPORTED_LC = "not reported by the Station yet";
const DEMO_BADGE = `<span class="badge badge-fixture">Demo data</span>`;

/**
 * @param {object} model - buildDashboardModel() output (real data only)
 * @param {object|null} [preview] - DASHBOARD_PREVIEW, or null for the
 *   normal view. Only fills sections the Station does not report; never
 *   replaces a real value.
 * @returns {string} HTML
 */
export function renderDashboard(model, preview = null) {
  const station = model.stationConnectivity;
  const connection = model.connection ?? (station.reachable ? { state: "connected" } : { state: "unreachable", label: "Unreachable", text: "Check that the Station is on and this computer is paired." });
  const internetOnline = model.internet.online;
  const p = preview;
  return `
    <div class="card-title-row dashboard-heading">
      <h1>Dashboard</h1>
      ${entryPoint("full-dashboard", "View full dashboard", "The full dashboard")}
      <button type="button" class="btn btn-sm" data-action="toggle-preview" aria-pressed="${p ? "true" : "false"}">
        ${p ? "Hide sample preview" : "Show sample preview"}
      </button>
    </div>
    <p class="page-lead">
      A summary of what the Station reports. Anything the Station does not
      report is shown as not reported, never as a made-up value. Detailed
      diagnostics stay on the Station itself.
    </p>

    ${
      p
        ? `<div class="notice notice-fixture" role="note">
            ${DEMO_BADGE}
            <span>Sample preview. Sections marked Demo data are filled with
            sample values to show the planned layout. They are not from your
            Station. Station connectivity and any radio reading are still
            real.</span>
          </div>`
        : ""
    }

    ${
      model.warnings.length > 0
        ? `<ul class="warning-list" style="margin-bottom:16px;">
            ${model.warnings
              .map(
                (w) =>
                  `<li class="warning-item is-${w.severity}"><span aria-hidden="true">${w.severity === "warning" ? "⚠" : "ℹ"}</span> ${escapeHtml(w.message)}</li>`
              )
              .join("")}
          </ul>`
        : ""
    }

    <div class="status-tiles" role="list">
      ${statusTile(stationTile(connection, station))}
      ${
        model.radio
          ? statusTile({ icon: ICONS.radio, title: "Radio", state: model.radio.state, label: model.radio.label, detail: escapeHtml(model.radio.detail) })
          : previewTile(ICONS.radio, "Radio", p?.radio)
      }
      ${previewTile(ICONS.grid, "Grid", p?.grid)}
      ${statusTile({
        icon: ICONS.internet,
        title: "Internet (this computer)",
        state: internetOnline ? "warn" : "none",
        label: internetOnline ? "Network up, unverified" : "Offline",
        detail: internetOnline
          ? "This computer has a network. That does not prove the Internet is reachable."
          : "This computer reports no network."
      })}
    </div>

    <div class="dashboard-grid">
      <div class="card">
        <div class="card-title-row"><h2>Active transfer</h2></div>
        ${
          model.queue
            ? `<div class="field-grid">
                <div class="field"><span class="field-label">Messages waiting to leave</span><span class="field-value">${model.queue.entryCount}</span></div>
                <div class="field"><span class="field-label">Last observed</span><span class="field-value">${escapeHtml(model.queue.freshness)}</span></div>
              </div>`
            : unavailableNote(connection, "Messages waiting to leave")
        }
        ${
          model.observer
            ? `<div class="field-grid" style="margin-top:10px;">
                <div class="field"><span class="field-label">Observer mode</span><span class="field-value">${escapeHtml(model.observer.mode)}</span></div>
                <div class="field"><span class="field-label">Last success</span><span class="field-value">${escapeHtml(model.observer.lastSuccessFreshness)}</span></div>
                <div class="field"><span class="field-label">Consecutive failures</span><span class="field-value">${model.observer.consecutiveFailures}</span></div>
              </div>`
            : ""
        }
        ${
          p?.transfer
            ? transferProgress(p.transfer)
            : `<p class="gap-note" style="margin-top:10px;">Transfer progress, rate and ETA: ${NOT_REPORTED_LC}.</p>`
        }
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Today's budgets</h2>${p ? DEMO_BADGE : ""}</div>
        ${
          p?.budgets
            ? p.budgets.map((b) => meterRow(b.label, b)).join("")
            : `${meterRow("Send")}${meterRow("Receive")}${meterRow("Grid credits")}
               <p class="gap-note" style="margin-top:10px;">${NOT_REPORTED}. Available shows a preview with sample data.</p>`
        }
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Regional data</h2>${p?.regions ? DEMO_BADGE : ""}</div>
        ${
          p?.regions
            ? regionalData(p.regions)
            : `<p class="gap-note">Region revisions and last update: ${NOT_REPORTED_LC}.</p>`
        }
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Position</h2>${p?.position ? DEMO_BADGE : ""}</div>
        ${
          p?.position
            ? positionFields(p.position)
            : `<p class="gap-note">GPS position, course, speed and fix age: ${NOT_REPORTED_LC}.</p>`
        }
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Grid visibility</h2>${p?.gridVisibility ? DEMO_BADGE : ""}</div>
        ${
          p?.gridVisibility
            ? gridVisibility(p.gridVisibility)
            : `<p class="gap-note">Relays, known contacts and hops reachable: ${NOT_REPORTED_LC}.</p>`
        }
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Storage security</h2></div>
        ${
          model.security
            ? `<div class="field-grid">
                <div class="field"><span class="field-label">Production storage ready</span><span class="field-value">${boolBadge(model.security.productionStorageReady)}</span></div>
                <div class="field"><span class="field-label">Application-layer encryption</span><span class="field-value">${boolBadge(model.security.applicationStorageEncryption)}</span></div>
                <div class="field"><span class="field-label">Per-user key separation</span><span class="field-value">${boolBadge(model.security.perUserKeySeparation)}</span></div>
                <div class="field"><span class="field-label">Host volume encryption verified</span><span class="field-value">${boolBadge(model.security.hostVolumeEncryptionVerified)}</span></div>
              </div>
              ${model.security.note ? `<p class="gap-note" style="margin-top:8px;">${escapeHtml(model.security.note)}</p>` : ""}`
            : unavailableNote(connection, "Storage security")
        }
      </div>
    </div>

    <div class="card stations-in-range">
      <div class="card-title-row"><h2>Stations in range</h2>${p?.stationsInRange ? DEMO_BADGE : ""}${entryPoint("map-grid", "Open Map / Grid", "The Map / Grid view")}</div>
      <div class="freshness-strip">
        ${freshnessBucket("fresh", "Fresh", "heard under 10 min ago", p?.stationsInRange?.fresh)}
        ${freshnessBucket("aging", "Aging", "10 to 60 min", p?.stationsInRange?.aging)}
        ${freshnessBucket("stale", "Stale", "over 60 min", p?.stationsInRange?.stale)}
        ${freshnessBucket("none", "No confidence", "not heard", p?.stationsInRange?.none)}
      </div>
      ${p?.stationsInRange ? "" : `<p class="gap-note" style="margin-top:10px;">Which stations were heard, and when: ${NOT_REPORTED_LC}.</p>`}
    </div>
  `;
}

function stationTile(connection, station) {
  const base = { icon: ICONS.station, title: "Station connectivity" };
  switch (connection.state) {
    case "connected":
      return { ...base, state: "ok", label: "Connected", detail: `${escapeHtml(station.stationId)} · version ${escapeHtml(station.serviceVersion)}` };
    case "not_paired":
      return { ...base, state: "none", label: "Not paired", detail: "Pair this computer with the Station on this page." };
    default:
      return { ...base, state: "down", label: connection.label, detail: escapeHtml(connection.text) };
  }
}

/**
 * Note for a card with no data. When the Station is connected the card's
 * data is simply not served to this device yet; otherwise it says why
 * nothing could be read. Never a count or value.
 */
function unavailableNote(connection, what) {
  switch (connection.state) {
    case "connected":
      return `<span class="gap-note">${escapeHtml(what)}: ${NOT_REPORTED_LC}.</span>`;
    case "not_paired":
      return `<span class="gap-note">Not available: not paired with a Station.</span>`;
    case "auth":
      return `<span class="gap-note">Not available: not authorized by the Station.</span>`;
    case "unreachable":
      return `<span class="gap-note">Not available: Station unreachable.</span>`;
    default:
      return `<span class="gap-note">Not available: Station error.</span>`;
  }
}

/**
 * A planned navigation entry point from the mockup, drawn disabled until the
 * Station reports the data behind it. The note is tied to the button with
 * aria-describedby so screen readers say why it is unavailable.
 * @param {string} id short id, used for data-action and the note id
 * @param {string} label button text
 * @param {string} what subject of the not-reported note
 * @returns {string} HTML
 */
export function entryPoint(id, label, what) {
  const noteId = `entry-note-${id}`;
  return `<span class="entry-point">
      <button type="button" class="btn btn-sm" data-action="open-${id}" disabled aria-describedby="${noteId}">${label}</button>
      <span class="gap-note" id="${noteId}">${what} needs data ${NOT_REPORTED_LC}.</span>
    </span>`;
}

function previewTile(icon, title, sample) {
  if (!sample) {
    return statusTile({ icon, title, state: "none", label: "Not reported", detail: NOT_REPORTED });
  }
  return statusTile({
    icon,
    title,
    state: sample.state,
    label: sample.label,
    detail: `${escapeHtml(sample.detail)} ${DEMO_BADGE}`
  });
}

/**
 * One status tile. `detail` is trusted HTML (callers escape their own
 * values); everything else is escaped here. `state` is one of ok, warn,
 * down or none; anything else falls back to none.
 */
export function statusTile({ icon, title, state, label, detail }) {
  const safeState = TILE_STATES.has(state) ? state : "none";
  return `<div class="status-tile is-${safeState}" role="listitem">
      <span class="status-tile-icon" aria-hidden="true">${icon}</span>
      <div class="status-tile-body">
        <span class="status-tile-title">${escapeHtml(title)}</span>
        <span class="status-tile-state"><span class="status-dot is-${safeState}"></span>${escapeHtml(label)}</span>
        <span class="status-tile-detail">${detail}</span>
      </div>
    </div>`;
}
const TILE_STATES = new Set(["ok", "warn", "down", "none"]);

/**
 * A budget meter. With no reading (or an unusable one) it draws the hatched
 * "not reported" track and a dash. With `used` and `limit` it draws a filled
 * track and "used / limit". With only `remainingText` it shows that text
 * and no track fill (a balance, not a ratio).
 */
export function meterRow(label, reading = null) {
  const hasRatio =
    reading &&
    Number.isFinite(reading.used) &&
    Number.isFinite(reading.limit) &&
    reading.limit > 0 &&
    reading.used >= 0;
  if (hasRatio) {
    const pct = Math.min(100, Math.round((reading.used / reading.limit) * 100));
    const level = pct >= 90 ? " is-high" : pct >= 75 ? " is-warn" : "";
    return `<div class="meter-row has-value">
      <span class="meter-label">${escapeHtml(label)}</span>
      <span class="progress-track" role="meter" aria-label="${escapeHtml(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span class="progress-fill${level}" style="width:${pct}%"></span></span>
      <span class="meter-value">${escapeHtml(`${formatBytes(reading.used)} / ${formatBytes(reading.limit)}`)}</span>
    </div>`;
  }
  if (reading && typeof reading.remainingText === "string" && reading.remainingText) {
    return `<div class="meter-row has-value">
      <span class="meter-label">${escapeHtml(label)}</span>
      <span class="meter-value">${escapeHtml(reading.remainingText)}</span>
    </div>`;
  }
  return `<div class="meter-row">
      <span class="meter-label">${escapeHtml(label)}</span>
      <span class="progress-track is-empty" aria-hidden="true"></span>
      <span class="meter-value">—</span>
    </div>`;
}

/**
 * One bucket of the stations-in-range strip. `count` is shown when it is a
 * non-negative whole number; otherwise the bucket shows a dash.
 */
export function freshnessBucket(kind, label, hint, count = null) {
  const hasCount = Number.isInteger(count) && count >= 0;
  return `<div class="freshness-bucket">
      <span class="freshness-label"><span class="freshness-dot is-${escapeHtml(kind)}" aria-hidden="true"></span>${escapeHtml(label)}</span>
      <span class="freshness-count${hasCount ? " has-value" : ""}">${hasCount ? count : "—"}</span>
      <span class="freshness-hint">${escapeHtml(hint)}</span>
    </div>`;
}

export function transferProgress(t) {
  const pct = t.totalBytes > 0 ? Math.min(100, Math.round((t.doneBytes / t.totalBytes) * 100)) : 0;
  return `<div class="transfer-progress">
      <div class="transfer-progress-head">
        <span>${escapeHtml(`${t.direction}: ${t.item}`)} ${DEMO_BADGE}</span>
        <span class="meter-value has-value">${pct}%</span>
      </div>
      <span class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span class="progress-fill" style="width:${pct}%"></span></span>
      <div class="transfer-progress-meta">
        <span>${escapeHtml(`${formatBytes(t.doneBytes)} / ${formatBytes(t.totalBytes)}`)}</span>
        <span>${escapeHtml(`ETA ${formatDuration(t.etaSeconds)}`)}</span>
        <span>${escapeHtml(`Rate ${t.rateBytesPerSecond} B/s`)}</span>
        <span>${escapeHtml(t.mode)}</span>
      </div>
    </div>`;
}

function regionalData(regions) {
  return `<table class="compact-table">
      <thead><tr><th scope="col">Region</th><th scope="col" class="num">Revision</th></tr></thead>
      <tbody>
        ${regions.rows
          .map((r) => `<tr><td>${escapeHtml(r.name)}</td><td class="num">${escapeHtml(r.revision)}</td></tr>`)
          .join("")}
      </tbody>
    </table>
    <p class="gap-note" style="margin-top:8px;">Updated ${escapeHtml(regions.updatedText)}</p>`;
}

function positionFields(pos) {
  return `<div class="field-grid">
      <div class="field"><span class="field-label">Position</span><span class="field-value is-mono">${escapeHtml(`${pos.latitudeText} ${pos.longitudeText}`)}</span></div>
      <div class="field"><span class="field-label">Speed and course</span><span class="field-value">${escapeHtml(`${pos.speedKnots} kn · ${pos.courseDegrees}°`)}</span></div>
      <div class="field"><span class="field-label">GPS fix age</span><span class="field-value">${escapeHtml(`${pos.fixAgeSeconds} s`)}</span></div>
    </div>
    <p class="gap-note" style="margin-top:8px;">Communications only. Not for navigation.</p>`;
}

function gridVisibility(g) {
  const rows = [
    ["Eager relays", g.eagerRelays],
    ["Known contacts", g.knownContacts],
    ["Reluctant relays", g.reluctantRelays],
    ["Hops reachable", g.hopsReachable]
  ];
  return `<table class="compact-table">
      <tbody>
        ${rows.map(([k, v]) => `<tr><th scope="row">${escapeHtml(k)}</th><td class="num">${escapeHtml(v)}</td></tr>`).join("")}
      </tbody>
    </table>`;
}

const svg = (body) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICONS = {
  station: svg('<rect x="4" y="13" width="16" height="7" rx="1.5"/><path d="M8 13V9a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16.5" r="1"/>'),
  radio: svg('<path d="M12 13v8"/><path d="M8.5 9.5a5 5 0 0 1 7 0"/><path d="M5.5 6.5a9 9 0 0 1 13 0"/><circle cx="12" cy="12" r="1.3"/>'),
  grid: svg('<circle cx="5" cy="12" r="2"/><circle cx="19" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><circle cx="12" cy="12" r="2"/><path d="M7 12h3M13.7 11l3.6-3.8M13.7 13l3.6 3.8"/>'),
  internet: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>')
};

function boolBadge(value) {
  return `<span class="badge ${value ? "badge-success" : "badge-neutral"}">${value ? "Yes" : "No"}</span>`;
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = String(text);
  return div.innerHTML;
}
