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

  container.innerHTML = `
    <h1>Dashboard</h1>
    <p class="page-lead">
      A summary of what the Station reports. Anything the Station does not
      report is shown as not available, never as a made-up value. Detailed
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

    <div class="dashboard-grid">
      <div class="card">
        <div class="card-title-row"><h2>Station connectivity</h2></div>
        ${
          model.stationConnectivity.reachable
            ? `<div class="field-grid">
                <div class="field"><span class="field-label">Station ID</span><span class="field-value is-mono">${escapeHtml(model.stationConnectivity.stationId)}</span></div>
                <div class="field"><span class="field-label">Service version</span><span class="field-value is-mono">${escapeHtml(model.stationConnectivity.serviceVersion)}</span></div>
                <div class="field"><span class="field-label">API version</span><span class="field-value is-mono">${escapeHtml(model.stationConnectivity.apiVersion)}</span></div>
              </div>`
            : `<span class="badge badge-warning">Unreachable</span>`
        }
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Internet (this device, unverified)</h2></div>
        <span class="badge ${model.internet.online ? "badge-neutral" : "badge-warning"}">
          ${model.internet.online ? "Unverified — device reports network available" : "Offline"}
        </span>
        <p class="gap-note" style="margin-top:8px;">
          This computer says it is connected to a network. That does not
          prove the Internet is reachable (a boat network can be up with no
          Internet behind it), and it is not the Station's view.
        </p>
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Queue / progress</h2></div>
        ${
          model.queue
            ? `<div class="field-grid">
                <div class="field"><span class="field-label">Entries observed</span><span class="field-value">${model.queue.entryCount}</span></div>
                <div class="field"><span class="field-label">Observation freshness</span><span class="field-value">${escapeHtml(model.queue.freshness)}</span></div>
              </div>`
            : `<span class="gap-note">Not available — Station unreachable.</span>`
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
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Grid freshness</h2></div>
        <span class="gap-note">Not available yet: the Station does not report Grid or link state.</span>
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Send/receive budgets</h2></div>
        <span class="gap-note">Not available yet: the Station does not report budgets. Available shows a preview with sample data.</span>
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
            : `<span class="gap-note">Not available — Station unreachable.</span>`
        }
      </div>

      <div class="card">
        <div class="card-title-row"><h2>Regional/operational data version</h2></div>
        <span class="gap-note">Not available yet: the Station does not report it.</span>
      </div>
    </div>
  `;
}

function boolBadge(value) {
  return `<span class="badge ${value ? "badge-success" : "badge-neutral"}">${value ? "Yes" : "No"}</span>`;
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = String(text);
  return div.innerHTML;
}
