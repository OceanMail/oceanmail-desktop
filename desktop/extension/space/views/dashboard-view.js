// Dashboard view: opened from the persistent status pill. Renders
// models/dashboard-model.js's view-model, built from real Station responses
// plus this device's own navigator.onLine signal. Never fabricates
// observations — see dashboard-model.js for the exact real/gap boundary.

import { Implemented } from "../../station/station-client.js";
import { buildDashboardModel } from "../models/dashboard-model.js";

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
 *   only *after* Promise.all still needs the second check, since it already
 *   passed the entry check and wrote that placeholder itself — see
 *   space.js's `renderStationDashboardSection`.
 */
export async function mountDashboardView(container, isCurrent = () => true) {
  if (!isCurrent()) {
    // Already superseded before doing anything: leave whatever the current
    // render put in the container alone, including its own loading state.
    return;
  }
  container.innerHTML = `<h1>Dashboard</h1><p class="placeholder-copy">Loading Station state…</p>`;

  const [health, station, outboundQueue, observerStatus, storageSecurity] = await Promise.all([
    Implemented.health().catch(() => null),
    Implemented.station().catch(() => null),
    Implemented.outboundQueue().catch(() => null),
    Implemented.outboundQueueObserver().catch(() => null),
    Implemented.storageSecurity().catch(() => null)
  ]);

  if (!isCurrent()) {
    // A newer render (e.g. a fast second toggle click) has already started
    // or finished; applying this now-stale response would overwrite it.
    return;
  }

  const model = buildDashboardModel({
    health,
    station,
    outboundQueue,
    observerStatus,
    storageSecurity,
    internetOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
    nowUnix: Math.floor(Date.now() / 1000)
  });

  container.innerHTML = renderDashboard(model);
}

// Layout follows the OceanMail dashboard mockup: a row of status tiles,
// then transfer and budget cards, then data and position cards, then the
// stations-in-range freshness strip. A tile the Station cannot fill yet is
// drawn in its "not reported" state, never with sample numbers.
const NOT_REPORTED = "Not reported by the Station yet";
const NOT_REPORTED_LC = "not reported by the Station yet";

function renderDashboard(model) {
  const station = model.stationConnectivity;
  const internetOnline = model.internet.online;
  return `
    <h1>Dashboard</h1>
    <p class="page-lead">
      A summary of what the Station reports. Anything the Station does not
      report is shown as not reported, never as a made-up value. Detailed
      diagnostics stay on the Station itself.
    </p>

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
      ${statusTile({
        icon: ICONS.station,
        title: "Station connectivity",
        state: station.reachable ? "ok" : "down",
        label: station.reachable ? "Connected" : "Unreachable",
        detail: station.reachable
          ? `${escapeHtml(station.stationId)} · version ${escapeHtml(station.serviceVersion)}`
          : "Check that the Station is on and this computer is paired."
      })}
      ${statusTile({ icon: ICONS.radio, title: "Radio", state: "none", label: "Not reported", detail: NOT_REPORTED })}
      ${statusTile({ icon: ICONS.grid, title: "Grid", state: "none", label: "Not reported", detail: NOT_REPORTED })}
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
            : `<span class="gap-note">Not available: Station unreachable.</span>`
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
        <p class="gap-note" style="margin-top:10px;">Transfer progress, rate and ETA: ${NOT_REPORTED_LC}.</p>
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Today's budgets</h2></div>
        ${meterRow("Send")}
        ${meterRow("Receive")}
        ${meterRow("Grid credits")}
        <p class="gap-note" style="margin-top:10px;">${NOT_REPORTED}. Available shows a preview with sample data.</p>
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Regional data</h2></div>
        <p class="gap-note">Region revisions and last update: ${NOT_REPORTED_LC}.</p>
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Position</h2></div>
        <p class="gap-note">GPS position, course, speed and fix age: ${NOT_REPORTED_LC}.</p>
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Grid visibility</h2></div>
        <p class="gap-note">Relays, known contacts and hops reachable: ${NOT_REPORTED_LC}.</p>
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
            : `<span class="gap-note">Not available: Station unreachable.</span>`
        }
      </div>
    </div>

    <div class="card stations-in-range">
      <div class="card-title-row"><h2>Stations in range</h2></div>
      <div class="freshness-strip">
        ${freshnessBucket("fresh", "Fresh", "heard under 10 min ago")}
        ${freshnessBucket("aging", "Aging", "10 to 60 min")}
        ${freshnessBucket("stale", "Stale", "over 60 min")}
        ${freshnessBucket("none", "No confidence", "not heard")}
      </div>
      <p class="gap-note" style="margin-top:10px;">Which stations were heard, and when: ${NOT_REPORTED_LC}.</p>
    </div>
  `;
}

function statusTile({ icon, title, state, label, detail }) {
  return `<div class="status-tile is-${state}" role="listitem">
      <span class="status-tile-icon" aria-hidden="true">${icon}</span>
      <div class="status-tile-body">
        <span class="status-tile-title">${escapeHtml(title)}</span>
        <span class="status-tile-state"><span class="status-dot is-${state}"></span>${escapeHtml(label)}</span>
        <span class="status-tile-detail">${detail}</span>
      </div>
    </div>`;
}

function meterRow(label) {
  return `<div class="meter-row">
      <span class="meter-label">${escapeHtml(label)}</span>
      <span class="progress-track is-empty" aria-hidden="true"></span>
      <span class="meter-value">—</span>
    </div>`;
}

function freshnessBucket(kind, label, hint) {
  return `<div class="freshness-bucket">
      <span class="freshness-label"><span class="freshness-dot is-${kind}" aria-hidden="true"></span>${escapeHtml(label)}</span>
      <span class="freshness-count">—</span>
      <span class="freshness-hint">${escapeHtml(hint)}</span>
    </div>`;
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
