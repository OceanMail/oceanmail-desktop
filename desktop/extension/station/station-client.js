// Station API client boundary for OceanMail Desktop.
//
// The normal path to the Station is the paired device client: ADR-013 device
// pairing (pairing-service.js, device-pairing.js createDeviceClient) gives an
// authenticated client, and the Space views read the Station only through it
// (link status, link attempts, message evidence). Loopback is not
// authorization: no view reads an unauthenticated Station route as its data
// source (#110; Dashboard DT-25, Watch #81, status bar DT-01).
//
// What remains here:
// - `Implemented`: two unauthenticated loopback reads (health and identity),
//   kept only for the Station page's opt-in "Development: check a Station on
//   this computer" panel (space/views/station-view.js). They are for
//   development and lab use, alongside the opt-in Phase 4J laboratory adapter
//   re-exported below; nothing else may call them. The queue, queue history,
//   queue observer and storage security reads had no caller and are removed.
// - `NotYetAvailable`: OceanMail concepts the docs require (see
//   docs/design/mail-transfer-and-retrieval.md,
//   scheduling-budgets-and-priority.md, emergency-behavior.md) that the
//   Station does not expose yet. They fail loudly instead of returning
//   invented data, so the OceanMail Space can show "not available from
//   Station yet" rather than fabricate state. See
//   ../../docs/STATION_API_CONTRACT_GAPS.md for the tracked list.

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

// Opt-in development integration with Station Phase 4J. Never wire this lab
// credential mechanism into normal account provisioning or Available fixtures.
export { createLabAuthClient } from "./lab-auth-client.js";

// Bounded like lab-auth-client.js's read(): a Station that accepts the TCP
// connection but never responds must not hang the Station page's development
// check indefinitely with no way to distinguish "stuck" from "slow".
const STATION_REQUEST_TIMEOUT_MS = 5000;

async function getJson(baseUrl, path) {
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "GET",
      signal: AbortSignal.timeout(STATION_REQUEST_TIMEOUT_MS)
    });
  } catch (err) {
    if (err && err.name === "TimeoutError") {
      throw new Error(`Station API ${path} did not respond within ${STATION_REQUEST_TIMEOUT_MS}ms`);
    }
    throw err;
  }
  if (!response.ok) {
    throw new Error(`Station API ${path} returned HTTP ${response.status}`);
  }
  return response.json();
}

// Development and lab only: unauthenticated loopback reads for the Station
// page's opt-in development panel. Not a data source for any view; use the
// paired device client instead.
export const Implemented = {
  health: (baseUrl = DEFAULT_BASE_URL) => getJson(baseUrl, "/api/v1/health"),
  station: (baseUrl = DEFAULT_BASE_URL) => getJson(baseUrl, "/api/v1/station")
};

// OceanMail product concepts with no Station endpoint yet. Calling these is a
// deliberate placeholder, not a bug: it documents the boundary instead of
// hiding it behind a fabricated response.
function notYetAvailable(capability) {
  return Promise.reject(
    new Error(
      `Station API does not yet expose "${capability}". ` +
        "See docs/STATION_API_CONTRACT_GAPS.md for the required contract."
    )
  );
}

export const NotYetAvailable = {
  authenticate: () => notYetAvailable("authenticated Station API access"),
  availableManifest: () => notYetAvailable("Available OMail / retrieval manifest"),
  submitOutboundMessage: () => notYetAvailable("OMail compose submission"),
  budgets: () => notYetAvailable("send/receive budget state"),
  emergencySubmit: () => notYetAvailable("Emergency OMail submission")
};
