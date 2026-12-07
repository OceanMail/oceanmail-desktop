// Station view: the primary location for communications management/network
// visibility (docs/design/desktop-interface-inheritance.md, "Station").
// Deep Station management remains the Station's own web-management surface
// (docs/design/client-user-experience.md, "Station management
// integration"); this view renders the frequently-used OceanMail status
// check. Reached via its own native Thunderbird Spaces-toolbar button
// (docs/decisions/0007-native-thunderbird-shell.md); the fuller Dashboard
// (models/dashboard-model.js) is rendered directly below it on the same
// page by space.js, not behind a separate click-through.

import { Implemented } from "../../station/station-client.js";
import { formatEvidenceTrail, formatLinkStatus } from "./link-status-format.js";

// `statusClient` is an authenticated Station client exposing link() and
// messageEvidenceByMessageId(), or a function returning the current one (or
// null). It comes from ADR-013 device pairing (station/pairing-service.js)
// or the opt-in Phase 4J laboratory adapter (createLabAuthClient). Without
// one the panels say so instead of calling unauthenticated or invented
// routes.
export function mountStationView(container, { statusClient } = {}) {
  container.innerHTML = `
    <h1>Station</h1>
    <p class="placeholder-copy">
      This panel calls a real <code>oceanmail-station</code> instance when
      one is available at the configured loopback address
      (<code>extension/station/station-client.js</code>) — it is not
      mocked. If Station is not reachable, that is reported honestly below
      rather than assumed running. A fuller operational summary follows.
    </p>
    <div class="station-check">
      <label>
        Station base URL
        <input id="station-base-url" type="text" value="http://127.0.0.1:8080" />
      </label>
      <button id="station-check-btn" class="btn btn-primary" type="button">Check Station connection</button>
    </div>
    <pre id="station-result" class="station-result">Not checked yet.</pre>
    <h2>Link and radio</h2>
    <div class="station-check">
      <button id="station-link-btn" class="btn" type="button">Refresh link status</button>
    </div>
    <pre id="station-link-result" class="station-result">Not checked yet.</pre>
    <h2>Message evidence (operator, whole vessel)</h2>
    <div class="station-check">
      <label>
        Message-ID
        <input id="station-evidence-mid" type="text" value="" />
      </label>
      <button id="station-evidence-btn" class="btn" type="button">Show evidence trail</button>
    </div>
    <pre id="station-evidence-result" class="station-result">Not checked yet.</pre>
  `;
  const resetLinkPanels = mountLinkPanels(container, statusClient);

  const checkBtn = container.querySelector("#station-check-btn");
  const resultEl = container.querySelector("#station-result");
  const baseUrlInput = container.querySelector("#station-base-url");

  // Generation counter guards against the same stale-render race PR #1 fixed
  // in dashboard-view.js/watch-view.js: a slow first click's response must
  // never overwrite a faster, newer click's result once the user has
  // re-checked (e.g. after editing the base URL and clicking again before
  // the first request resolves).
  let requestGeneration = 0;

  checkBtn.addEventListener("click", async () => {
    const baseUrl = baseUrlInput.value.trim().replace(/\/$/, "");
    const generation = ++requestGeneration;
    resultEl.textContent = "Checking...";
    try {
      const [health, station] = await Promise.all([
        Implemented.health(baseUrl),
        Implemented.station(baseUrl)
      ]);
      if (generation !== requestGeneration) {
        // A newer click has already started or finished; applying this
        // now-stale response would overwrite it.
        return;
      }
      resultEl.textContent = JSON.stringify({ health, station }, null, 2);
    } catch (err) {
      if (generation !== requestGeneration) {
        return;
      }
      resultEl.textContent = `Failed: ${err.message}\n\nIs oceanmail-station running and bound to loopback at this address?`;
    }
  });
  // Call when the paired Station client changes (paired, forgotten or
  // replaced): clears results that belong to the previous Station and drops
  // its pending reads.
  return { resetLinkPanels };
}

const NO_AUTH_MESSAGE =
  "Needs authenticated Station access. Pair this computer with the Station " +
  "above (project ADR-013); an admin must also grant the needed permission.";

function errorText(err) {
  switch (err && err.code) {
    case "unauthorized": return "Station refused the credential (401).";
    case "forbidden": return "This credential lacks the required Station permission (403).";
    case "not_found": return "Station has no record for that Message-ID.";
    case "invalid_argument": return "Enter a Message-ID.";
    case "invalid_response": return "Station response failed validation; nothing shown.";
    case "connection_failed": return "Station not reachable.";
    default: return "Station unavailable.";
  }
}

function mountLinkPanels(container, statusClientOrGetter) {
  const currentClient = () =>
    (typeof statusClientOrGetter === "function" ? statusClientOrGetter() : statusClientOrGetter) || null;
  const linkBtn = container.querySelector("#station-link-btn");
  const linkEl = container.querySelector("#station-link-result");
  const evidenceBtn = container.querySelector("#station-evidence-btn");
  const evidenceEl = container.querySelector("#station-evidence-result");
  const midInput = container.querySelector("#station-evidence-mid");
  let linkGeneration = 0;
  let evidenceGeneration = 0;

  linkBtn.addEventListener("click", async () => {
    const statusClient = currentClient();
    if (!statusClient) { linkEl.textContent = NO_AUTH_MESSAGE; return; }
    const generation = ++linkGeneration;
    linkEl.textContent = "Checking...";
    try {
      const link = await statusClient.link();
      if (generation === linkGeneration) linkEl.textContent = formatLinkStatus(link);
    } catch (err) {
      if (generation === linkGeneration) linkEl.textContent = errorText(err);
    }
  });

  evidenceBtn.addEventListener("click", async () => {
    const statusClient = currentClient();
    if (!statusClient) { evidenceEl.textContent = NO_AUTH_MESSAGE; return; }
    const generation = ++evidenceGeneration;
    evidenceEl.textContent = "Checking...";
    try {
      const trail = await statusClient.messageEvidenceByMessageId(midInput.value.trim());
      if (generation === evidenceGeneration) evidenceEl.textContent = formatEvidenceTrail(trail);
    } catch (err) {
      if (generation === evidenceGeneration) evidenceEl.textContent = errorText(err);
    }
  });

  return () => {
    linkGeneration++;
    evidenceGeneration++;
    linkEl.textContent = "Not checked yet.";
    evidenceEl.textContent = "Not checked yet.";
  };
}
