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
// - `Implemented`: one unauthenticated loopback read, `health()`, kept only for
//   the Station page's opt-in "Development: check a Station on this computer"
//   panel (space/views/station-view.js). Since Station #116 health is the only
//   loopback route a Station answers without a credential; every other one
//   (the identity read `GET /api/v1/station` included) needs
//   `station_status_read` and answers 401 without it, so the identity read is
//   removed (#177). It is for development and lab use, alongside the opt-in
//   Phase 4J laboratory adapter re-exported below; nothing else may call it.
//   The queue, queue history, queue observer and storage security reads had
//   no caller and are removed (#110).
// - `NotYetAvailable`: OceanMail concepts the docs require (see
//   docs/design/mail-transfer-and-retrieval.md,
//   scheduling-budgets-and-priority.md) that the
//   Station does not expose yet. They fail loudly instead of returning
//   invented data, so the OceanMail Space can show "not available from
//   Station yet" rather than fabricate state. See
//   ../../docs/STATION_API_CONTRACT_GAPS.md for the tracked list.

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";

// Opt-in development integration with Station Phase 4J. Never wire this lab
// credential mechanism into normal account provisioning or Available fixtures.
// Loopback is an optional host permission (#111): the adapter and the
// development check below ask for it only when a developer opts in.
export { createLabAuthClient, requestLoopbackPermission, LOOPBACK_PERMISSION } from "./lab-auth-client.js";

// Bounded like lab-auth-client.js's read(): a Station that accepts the TCP
// connection but never responds must not hang the Station page's development
// check indefinitely with no way to distinguish "stuck" from "slow".
const STATION_REQUEST_TIMEOUT_MS = 5000;

async function getJson(baseUrl, path) {
  let response;
  // The timeout covers the body too: a Station that sends its headers and
  // then stalls is "timeout", the same as one that never answers (#354).
  // Thunderbird rejects such a body with AbortError, not with the signal's
  // own TimeoutError, so the signal is asked, not only the error's name.
  const signal = AbortSignal.timeout(STATION_REQUEST_TIMEOUT_MS);
  try {
    response = await fetch(`${baseUrl}${path}`, { method: "GET", signal });
    if (response.ok) return await response.json();
  } catch (err) {
    if (err && (err.name === "TimeoutError" || (err.name === "AbortError" && signal.aborted))) {
      const timeout = new Error(`Station API ${path} did not respond within ${STATION_REQUEST_TIMEOUT_MS}ms`);
      timeout.code = "timeout";
      throw timeout;
    }
    throw err;
  }
  // `status` lets the caller state the answer in words (401 is "refused
  // this computer", not a Station fault) instead of showing this message.
  const error = new Error(`Station API ${path} returned HTTP ${response.status}`);
  error.status = response.status;
  throw error;
}

// Development and lab only: the one unauthenticated loopback read, for the
// Station page's opt-in development panel. Not a data source for any view;
// use the paired device client instead. No identity read: since Station #116
// `GET /api/v1/station` needs a `station_status_read` credential (#177).
export const Implemented = {
  health: (baseUrl = DEFAULT_BASE_URL) => getJson(baseUrl, "/api/v1/health")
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
  budgets: () => notYetAvailable("send/receive budget state")
};
