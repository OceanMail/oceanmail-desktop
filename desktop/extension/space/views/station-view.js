// Station view: the primary location for communications management/network
// visibility (docs/design/desktop-interface-inheritance.md, "Station").
// Deep Station management remains the Station's own web-management surface
// (docs/design/client-user-experience.md, "Station management
// integration"); this view renders the frequently-used OceanMail status
// check. Reached via its own native Thunderbird Spaces-toolbar button
// (docs/decisions/0007-native-thunderbird-shell.md); the fuller Dashboard
// (models/dashboard-model.js) is rendered directly below it on the same
// page by space.js, not behind a separate click-through.

import { Implemented, requestLoopbackPermission } from "../../station/station-client.js";
import { formatEvidenceTrail, formatLinkStatus } from "./link-status-format.js";
import { readWithLastKnown, lastKnownNote } from "../lib/last-known.js";
import { claimContainer, whileLive } from "../lib/mount-guard.js";

// The page's fixed structure, built from DOM nodes with text set as text
// (#284), like the other Space views (#68, #113): no markup is parsed, so
// nothing put on this page later can become HTML. Ids, labels and order are
// the ones the handlers below and the tests look up.
function stationPageNodes() {
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (name === "class") node.className = value;
      else node.setAttribute(name, value);
    }
    for (const child of children) {
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  };
  const result = (id) => el("pre", { id, class: "station-result" }, "Not checked yet.");
  const button = (id, text) => el("button", { id, class: "btn", type: "button" }, text);
  const textInput = (label, id, value) => {
    const input = el("input", { id, type: "text", value });
    input.value = value;
    return el("label", {}, `${label} `, input);
  };
  return [
    el("h2", {}, "Radio link"),
    el("p", { class: "page-lead" }, "What the Station's radio link is doing and its recent connection attempts, as the Station reports them."),
    el("div", { class: "station-check" }, button("station-link-btn", "Refresh link status")),
    result("station-link-result"),
    el("h2", {}, "Message evidence (operators, whole vessel)"),
    el("p", { class: "page-lead" }, "For a Station operator: what the Station recorded about one message, found by its Message-ID."),
    el("div", { class: "station-check" },
      textInput("Message-ID", "station-evidence-mid", ""),
      button("station-evidence-btn", "Show evidence trail")),
    result("station-evidence-result"),
    el("details", { class: "dev-details" },
      el("summary", {}, "Development: check a Station on this computer"),
      el("p", { class: "page-lead" },
        "Calls the health route of an ",
        el("code", {}, "oceanmail-station"),
        " running on this computer's loopback address, without pairing. Health is the only route a Station answers " +
        "without a credential; for anything more, pair this computer above. For development and lab use."),
      el("div", { class: "station-check" },
        textInput("Station base URL", "station-base-url", "http://127.0.0.1:8080"),
        button("station-check-btn", "Check Station connection")),
      result("station-result"))
  ];
}

// `statusClient` is an authenticated Station client exposing link() and
// messageEvidenceByMessageId(), or a function returning the current one (or
// null). It comes from ADR-013 device pairing (station/pairing-service.js)
// or the opt-in Phase 4J laboratory adapter (createLabAuthClient). Without
// one the panels say so instead of calling unauthenticated or invented
// routes.

export function mountStationView(container, { statusClient } = {}) {
  // #297: a handler of an earlier mount of this container does nothing.
  const isLive = claimContainer(container);
  container.replaceChildren(...stationPageNodes());
  const resetLinkPanels = mountLinkPanels(container, statusClient, isLive);

  const checkBtn = container.querySelector("#station-check-btn");
  const resultEl = container.querySelector("#station-result");
  const baseUrlInput = container.querySelector("#station-base-url");

  // Generation counter guards against the same stale-render race PR #1 fixed
  // in dashboard-view.js/watch-view.js: a slow first click's response must
  // never overwrite a faster, newer click's result once the user has
  // re-checked (e.g. after editing the base URL and clicking again before
  // the first request resolves).
  let requestGeneration = 0;

  checkBtn.addEventListener("click", whileLive(isLive, async () => {
    const baseUrl = baseUrlInput.value.trim().replace(/\/$/, "");
    const generation = ++requestGeneration;
    // The only loopback address OceanMail can be allowed to reach is
    // 127.0.0.1 (#111), so localhost and [::1] would read as a Station that
    // is down. Say what to type instead, without asking or fetching.
    if (isLoopbackAlias(baseUrl)) {
      resultEl.textContent = LOOPBACK_ALIAS_MESSAGE;
      return;
    }
    resultEl.textContent = "Checking...";
    // Loopback is an optional permission (#111). Asked for here, inside the
    // click, before anything asynchronous, because the prompt needs the
    // user's gesture.
    const permission = isLoopback(baseUrl) ? loopbackPermission() : null;
    try {
      if (permission && !(await permission)) {
        if (generation === requestGeneration) resultEl.textContent = LOOPBACK_REFUSED_MESSAGE;
        return;
      }
      const health = await Implemented.health(baseUrl);
      if (generation !== requestGeneration) {
        // A newer click has already started or finished; applying this
        // now-stale response would overwrite it.
        return;
      }
      resultEl.textContent = JSON.stringify({ health }, null, 2);
    } catch (err) {
      if (generation !== requestGeneration) {
        return;
      }
      resultEl.textContent = devCheckText(err);
    }
  }));
  // Call when the paired Station client changes (paired, forgotten or
  // replaced): clears results that belong to the previous Station and drops
  // its pending reads.
  return { resetLinkPanels };
}

export const LOOPBACK_REFUSED_MESSAGE =
  "Not checked: access to this computer's loopback address was not allowed. " +
  "OceanMail asks for it only for this development check; allow it to check a local Station.";

export const LOOPBACK_ALIAS_MESSAGE =
  "Not checked: use 127.0.0.1 for a Station on this computer, for example " +
  "http://127.0.0.1:8080. OceanMail can be allowed to reach only that loopback " +
  "address, so localhost and [::1] are not checked.";

// localhost (any case, with or without a trailing dot, or a name under it)
// and the IPv6 loopback [::1]. URL parsing lowercases the host and writes
// [0:0:0:0:0:0:0:1] as [::1].
function isLoopbackAlias(baseUrl) {
  let host;
  try { host = new URL(baseUrl).hostname; } catch { return false; }
  host = host.replace(/\.$/, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "[::1]";
}

function isLoopback(baseUrl) {
  try { return new URL(baseUrl).hostname === "127.0.0.1"; } catch { return false; }
}

// Resolves false only when the developer refuses. With no permissions API
// (the preview server's ordinary browser tab, served from loopback itself)
// the check goes ahead, and a missing grant shows as the fetch failure.
function loopbackPermission() {
  return requestLoopbackPermission().then(
    () => true,
    (err) => err.code !== "loopback_permission_refused"
  );
}

// The development check's outcome in words (#177). A 401 or 403 is the
// Station answering and refusing this computer, never a Station error; only
// an HTTP error status the Station chose to send reads "answered with an
// error". Same wording as the status bar's Station field (#69).
export function devCheckText(err) {
  const status = err && err.status;
  if (status === 401) {
    return "Station refused this computer (401). Without a credential a " +
      "Station answers only its health route; pair this computer above to read more.";
  }
  if (status === 403) return "Station answered: this computer is missing a permission (403).";
  if (status === 404) return "Station does not offer the health read (404). It may need an update.";
  if (Number.isInteger(status)) return `Station answered with an error (HTTP ${status}).`;
  if (err && err.code === "timeout") return "Station not answering: no reply within 5 seconds.";
  if (err && err.name === "SyntaxError") return "Station answered, but not with JSON; nothing shown.";
  return "Station not answering at this address. Is oceanmail-station running " +
    "and bound to loopback here?";
}

// Shown instead of calling the Station when this computer is not paired
// (project ADR-013): no unauthenticated or invented routes are used.
const NO_AUTH_MESSAGE =
  "Pair this computer with the Station above first. A Station admin must " +
  "also grant the permission this needs.";

// `notFound` is what a 404 means for this read: the evidence lookup's 404 is
// "no record for that Message-ID"; for the link read it means the Station
// does not offer the read at all (#90).
function errorText(err, notFound = "Station does not offer this read (404). It may need an update.") {
  switch (err && err.code) {
    case "unauthorized": return "Station refused the credential (401).";
    case "waiting_for_approval": return "This computer waits for a Station admin's approval.";
    case "forbidden": return "This credential lacks the required Station permission (403).";
    case "not_found": return notFound;
    case "rate_limited": return "Station is busy; try again shortly (429).";
    case "invalid_argument": return "Enter a Message-ID.";
    case "invalid_response": return "Station response failed validation; nothing shown.";
    case "connection_failed": return "Station not answering.";
    default: return "Station unavailable.";
  }
}

function mountLinkPanels(container, statusClientOrGetter, isLive) {
  const currentClient = () =>
    (typeof statusClientOrGetter === "function" ? statusClientOrGetter() : statusClientOrGetter) || null;
  const linkBtn = container.querySelector("#station-link-btn");
  const linkEl = container.querySelector("#station-link-result");
  const evidenceBtn = container.querySelector("#station-evidence-btn");
  const evidenceEl = container.querySelector("#station-evidence-result");
  const midInput = container.querySelector("#station-evidence-mid");
  let linkGeneration = 0;
  let evidenceGeneration = 0;

  linkBtn.addEventListener("click", whileLive(isLive, async () => {
    const statusClient = currentClient();
    if (!statusClient) { linkEl.textContent = NO_AUTH_MESSAGE; return; }
    const generation = ++linkGeneration;
    linkEl.textContent = "Checking...";
    // DT-17: an unreachable Station leaves the last link status read through
    // this pairing on screen, with its read time (lib/last-known.js).
    const result = await readWithLastKnown(statusClient, "link", () => statusClient.link());
    if (generation !== linkGeneration) return;
    try {
      if (result.live) {
        linkEl.textContent = formatLinkStatus(result.value);
      } else if (result.value != null) {
        linkEl.textContent = `${errorText(result.error)}\n${lastKnownNote(result.readAtUnix)}\n\n${formatLinkStatus(result.value)}`;
      } else {
        linkEl.textContent = errorText(result.error);
      }
    } catch (err) {
      linkEl.textContent = errorText(err);
    }
  }));

  evidenceBtn.addEventListener("click", whileLive(isLive, async () => {
    const statusClient = currentClient();
    if (!statusClient) { evidenceEl.textContent = NO_AUTH_MESSAGE; return; }
    const generation = ++evidenceGeneration;
    evidenceEl.textContent = "Checking...";
    try {
      const trail = await statusClient.messageEvidenceByMessageId(midInput.value.trim());
      if (generation === evidenceGeneration) evidenceEl.textContent = formatEvidenceTrail(trail);
    } catch (err) {
      if (generation === evidenceGeneration) evidenceEl.textContent = errorText(err, "Station has no record for that Message-ID.");
    }
  }));

  return () => {
    linkGeneration++;
    evidenceGeneration++;
    linkEl.textContent = "Not checked yet.";
    evidenceEl.textContent = "Not checked yet.";
  };
}
