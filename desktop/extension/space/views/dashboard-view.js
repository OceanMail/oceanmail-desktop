// Dashboard view: opened from the persistent status pill. Renders
// models/dashboard-model.js's view-model, built from what the paired Station
// answered plus this device's own navigator.onLine signal. Never fabricates
// observations; see dashboard-model.js for the exact real/gap boundary.
//
// DT-25: no unauthenticated loopback reads. Station data comes only through
// the paired device client; without a pairing the Dashboard reads nothing.

import { buildDashboardModel } from "../models/dashboard-model.js";
import { formatBytes, formatDuration } from "../lib/freshness.js";
import { directionNode, transferDirection } from "../lib/transfer-direction.js";
import { kindNode } from "../lib/transfer-kind.js";
import { readWithLastKnown, lastKnownNote } from "../lib/last-known.js";
import { gridValue } from "../lib/grid-wording.js";
import { errorKind } from "./watch-view.js";
import { liveSessionNodes } from "./live-session-view.js";
import { DASHBOARD_PREVIEW } from "../fixtures/dashboard-preview-fixtures.js";
import { focusedElement, replaceKeepingHeadingFocus } from "../lib/status-bar-nav.js";

/**
 * @param {HTMLElement} container
 * @param {() => boolean} [isCurrent] - Checked both before this call writes
 *   anything and again after the async Station read resolves, right before
 *   the final render write. Defaults to always-current for direct callers.
 *   A caller that can re-trigger this mount before a prior call's own
 *   preceding async work (e.g. loading preferences) or Station read
 *   resolves (a toggle a user can click repeatedly) must pass a real check:
 *   the entry check stops an already-superseded call from ever replacing an
 *   up-to-date render with its own "Loading…" placeholder — a call stale
 *   only *after* the read still needs the second check, since it already
 *   passed the entry check and wrote that placeholder itself — see
 *   space.js's `renderStationDashboardSection`.
 * @param {object} [options]
 * @param {object|(() => object|null)|null} [options.statusClient] - the
 *   paired device client (exposing link()), a function returning the
 *   current one, or null. Null means not paired: no Station read is made.
 * @param {boolean} [options.fromToggle] - set by the sample-preview button:
 *   the current page stays up during the read (no loading state), and if
 *   the button still has focus when the page is redrawn, focus goes to the
 *   new button (#377).
 * @param {() => boolean} [options.pageIsCurrent] - set by the button too: the
 *   isCurrent of the render that is not a press, which every press checks.
 */
export async function mountDashboardView(container, isCurrent = () => true, { statusClient = null, fromToggle = false, pageIsCurrent = isCurrent } = {}) {
  if (!isCurrent()) {
    // Already superseded before doing anything: leave whatever the current
    // render put in the container alone, including its own loading state.
    return;
  }
  const client = (typeof statusClient === "function" ? statusClient() : statusClient) || null;
  const mount = {};
  currentMount.set(container, mount);

  let station;
  if (!client) {
    station = { state: "not_paired", link: null, linkReadAtUnix: null };
  } else {
    if (!fromToggle) {
      replaceKeepingHeadingFocus(container, [el("h1", "", "Dashboard"), el("p", "placeholder-copy", "Loading Station state…")]);
    }
    station = await readDashboardStation(client);
    if (!isCurrent()) {
      // A newer render (e.g. a fast second toggle click) has already started
      // or finished; applying this now-stale response would overwrite it.
      return;
    }
  }

  const model = buildDashboardModel({
    station,
    internetOnline: typeof navigator !== "undefined" ? navigator.onLine : true
  });

  // #377: the button that started this render is about to be replaced.
  const oldToggle = fromToggle ? findToggle(container) : null;
  const toggleHadFocus = Boolean(oldToggle) && focusedElement(container) === oldToggle;

  // #369: focus on the loading heading (the status bar's target) moves to
  // the finished Dashboard's heading instead of being lost.
  replaceKeepingHeadingFocus(container,
    renderDashboard(model, previewOn ? DASHBOARD_PREVIEW : null, {
      onTogglePreview: () => {
        previewOn = !previewOn;
        // The page stays up during the read, so the button can be pressed
        // again before it ends: only the newest press may draw.
        // Each press checks the page's own isCurrent, not the previous
        // press's check, which the press itself makes stale.
        const mine = ++toggleGeneration;
        mountDashboardView(container, () => mine === toggleGeneration && pageIsCurrent(), {
          statusClient, fromToggle: true, pageIsCurrent
        });
      }
    })
  );
  if (toggleHadFocus) findToggle(container)?.focus();
  if (station.state === "ok" && !previewOn) {
    followLiveSession(container, client, () => isCurrent() && currentMount.get(container) === mount);
  }
}

// Bumped by every sample-preview press (#377).
let toggleGeneration = 0;

function findToggle(container) {
  return [...container.querySelectorAll("button")].find((b) => b.getAttribute("data-action") === "toggle-preview") ?? null;
}

// The mount that last drew in a container: the preview switch draws again
// within one `isCurrent` generation, and must end the old mount's follow-up.
const currentMount = new WeakMap();

/** Time between two reads for the Active transfer card. */
export const FOLLOW_MS = 15_000;

/**
 * Keeps the Active transfer card up to date while its page is shown (#229).
 * It rewrites that card's body in place and nothing else, so it never moves
 * focus (DT-13). A hidden page makes no reads. It ends when the Dashboard is
 * drawn again, and when the Station answers with anything but the figures (a
 * refusal, for example); a Station that does not answer is asked again.
 * @param {HTMLElement} container
 * @param {object} client - the paired client this Dashboard was read through
 * @param {() => boolean} isShown - false once another render took over
 */
function followLiveSession(container, client, isShown) {
  const body = container.querySelector?.("[data-live-session]");
  if (!body) return;
  const again = () => {
    const timer = setTimeout(tick, FOLLOW_MS);
    // Node (tests) must not be kept alive by it; a browser's is a number.
    timer?.unref?.();
  };
  async function tick() {
    if (!isShown()) return;
    if (document.visibilityState !== "hidden") {
      const station = await readDashboardStation(client);
      if (!isShown()) return;
      const live = buildDashboardModel({ station, internetOnline: true }).liveSession;
      body.setAttribute("data-live-session", live.state);
      body.replaceChildren(...liveSessionNodes(live));
      if (station.state !== "ok" && station.state !== "unreachable") return;
    }
    again();
  }
  again();
}

/**
 * One authenticated /api/v1/link read through the paired client. When the
 * Station does not answer, the link summary last read through this pairing
 * comes back with its read time (DT-17); a refusal or error does not.
 * @param {object} client - paired device client
 * @returns {Promise<{state: string, link: object|null, linkReadAtUnix: number|null}>}
 */
export async function readDashboardStation(client) {
  const result = await readWithLastKnown(client, "link", () => client.link());
  if (result.error) {
    const error = result.error;
    // Device-client errors carry only a code (no URLs or headers).
    console.warn(`[OceanMail] Dashboard: link failed: ${error?.code ?? error?.name ?? "unknown"}`);
  }
  return {
    state: result.error ? errorKind(result.error) : "ok",
    link: result.value ?? null,
    linkReadAtUnix: result.value != null && !result.live ? result.readAtUnix : null
  };
}

// Sample-data preview switch. Kept in memory for this page only, so a
// restart always comes back to the real-data view.
let previewOn = false;

/** Test hook: reset or set the preview switch. */
export function setDashboardPreview(on) {
  previewOn = Boolean(on);
}

// Layout follows the OceanMail dashboard mockup: a row of status tiles,
// then transfer and budget cards, then data and position cards, then the
// stations-in-range freshness strip. A tile the Station cannot fill yet is
// drawn in its "not reported" state, never with sample numbers, unless the
// user switches on the sample-data preview. Then every previewed value
// carries a "Demo data" badge and the page shows a demo-data notice.
const NOT_REPORTED = "Not reported by the Station yet";
const NOT_REPORTED_LC = "not reported by the Station yet";
// DT-25: values the Station served only over unauthenticated loopback.
const NOT_REPORTED_PAIRED = "not reported (the Station does not serve this to a paired computer yet)";

function demoBadge() {
  return el("span", "badge badge-fixture", "Demo data");
}

/**
 * The Dashboard page as a list of top-level DOM nodes, in order. Every node
 * is made with createElement and every string is set with textContent
 * (#114), so nothing from the Station or the preview is parsed as HTML.
 * @param {object} model - buildDashboardModel() output (real data only)
 * @param {object|null} [preview] - DASHBOARD_PREVIEW, or null for the
 *   normal view. Only fills sections the Station does not report; never
 *   replaces a real value.
 * @param {object} [options]
 * @param {() => void} [options.onTogglePreview] - called when the sample
 *   preview button is clicked
 * @returns {Node[]}
 */
export function renderDashboard(model, preview = null, { onTogglePreview } = {}) {
  const station = model.stationConnectivity;
  const internetOnline = model.internet.online;
  const p = preview;
  const nodes = [];

  const heading = el("div", "card-title-row dashboard-heading");
  heading.appendChild(el("h1", "", "Dashboard"));
  heading.appendChild(entryPoint("full-dashboard", "View full dashboard", "The full dashboard"));
  const toggle = el("button", "btn btn-sm", p ? "Hide sample preview" : "Show sample preview");
  toggle.setAttribute("type", "button");
  toggle.setAttribute("data-action", "toggle-preview");
  toggle.setAttribute("aria-pressed", p ? "true" : "false");
  if (typeof onTogglePreview === "function") {
    toggle.addEventListener("click", onTogglePreview);
  }
  heading.appendChild(toggle);
  nodes.push(heading);

  nodes.push(
    el(
      "p",
      "page-lead",
      "A summary of what the Station reports. Anything the Station does not report is shown as not reported, never as a made-up value. Detailed diagnostics stay on the Station itself."
    )
  );

  if (p) {
    const notice = el("div", "notice notice-fixture");
    notice.setAttribute("role", "note");
    notice.appendChild(demoBadge());
    notice.appendChild(
      el(
        "span",
        "",
        "Sample preview. Sections marked Demo data are filled with sample values to show the planned layout. They are not from your Station. The Station tile is still real."
      )
    );
    nodes.push(notice);
  }

  if (model.warnings.length > 0) {
    const list = el("ul", "warning-list");
    list.style.marginBottom = "16px";
    for (const w of model.warnings) {
      const item = el("li", `warning-item is-${w.severity === "warning" ? "warning" : "info"}`);
      const icon = el("span", "", w.severity === "warning" ? "⚠" : "ℹ");
      icon.setAttribute("aria-hidden", "true");
      item.appendChild(icon);
      item.appendChild(document.createTextNode(` ${w.message}`));
      list.appendChild(item);
    }
    nodes.push(list);
  }

  const tiles = el("div", "status-tiles");
  tiles.setAttribute("role", "list");
  tiles.appendChild(stationTile(station));
  tiles.appendChild(previewTile("radio", "Radio", p?.radio));
  tiles.appendChild(gridTile(model.gridLastCustodyRecordUnix, p?.grid));
  tiles.appendChild(
    statusTile({
      icon: "internet",
      title: "Internet (this computer)",
      state: internetOnline ? "warn" : "none",
      label: internetOnline ? "Network up, unverified" : "Offline",
      detail: internetOnline
        ? "This computer has a network. That does not prove Internet access works."
        : "This computer reports no network."
    })
  );
  nodes.push(tiles);

  const grid = el("div", "dashboard-grid");

  // DT-25: the queue was an unauthenticated loopback read. The paired
  // connection does not serve it yet, so it is not reported.
  grid.appendChild(
    card("Active transfer", false, [
      el("p", "gap-note", `Messages waiting to leave: ${NOT_REPORTED_PAIRED}.`),
      p?.transfer
        ? transferProgress(p.transfer)
        : liveSessionBody(model.liveSession)
    ])
  );

  grid.appendChild(
    card(
      "Today's budgets",
      Boolean(p),
      p?.budgets
        ? p.budgets.map((b) => meterRow(b.label, b))
        : [
            meterRow("Send"),
            meterRow("Receive"),
            meterRow("Grid credits"),
            spaced(el("p", "gap-note", `${NOT_REPORTED}. Available shows a preview with sample data.`), "10px")
          ]
    )
  );

  grid.appendChild(
    card(
      "Regional data",
      Boolean(p?.regions),
      p?.regions ? regionalData(p.regions) : [el("p", "gap-note", `Region revisions and last update: ${NOT_REPORTED_LC}.`)]
    )
  );

  grid.appendChild(
    card(
      "Position",
      Boolean(p?.position),
      p?.position
        ? positionFields(p.position)
        : [el("p", "gap-note", `GPS position, course, speed and fix age: ${NOT_REPORTED_LC}.`)]
    )
  );

  grid.appendChild(
    card(
      "Grid visibility",
      Boolean(p?.gridVisibility),
      p?.gridVisibility
        ? [gridVisibility(p.gridVisibility)]
        : [el("p", "gap-note", `Relays, known contacts and hop count: ${NOT_REPORTED_LC}.`)]
    )
  );

  grid.appendChild(
    card("Storage security", false, [el("p", "gap-note", `Encryption and key separation: ${NOT_REPORTED_PAIRED}.`)])
  );
  nodes.push(grid);

  const range = el("div", "card stations-in-range");
  const rangeTitle = el("div", "card-title-row");
  rangeTitle.appendChild(el("h2", "", "Stations in range"));
  if (p?.stationsInRange) {
    rangeTitle.appendChild(demoBadge());
  }
  rangeTitle.appendChild(entryPoint("map-grid", "Open Map / Grid", "The Map / Grid view"));
  range.appendChild(rangeTitle);
  const strip = el("div", "freshness-strip");
  strip.appendChild(freshnessBucket("fresh", "Fresh", "heard under 10 min ago", p?.stationsInRange?.fresh));
  strip.appendChild(freshnessBucket("aging", "Aging", "10 to 60 min", p?.stationsInRange?.aging));
  strip.appendChild(freshnessBucket("stale", "Stale", "over 60 min", p?.stationsInRange?.stale));
  strip.appendChild(freshnessBucket("none", "No confidence", "not heard", p?.stationsInRange?.none));
  range.appendChild(strip);
  if (!p?.stationsInRange) {
    range.appendChild(spaced(el("p", "gap-note", `Which stations were heard, and when: ${NOT_REPORTED_LC}.`), "10px"));
  }
  nodes.push(range);

  return nodes;
}

// The part of the Active transfer card that followLiveSession rewrites.
function liveSessionBody(live) {
  const body = el("div", "live-session");
  body.setAttribute("data-live-session", live.state);
  body.replaceChildren(...liveSessionNodes(live));
  return body;
}

// A dashboard card: a title row (with a Demo data badge when `demo`), then
// the body nodes in order.
function card(title, demo, body) {
  const node = el("div", "card");
  const titleRow = el("div", "card-title-row");
  titleRow.appendChild(el("h2", "", title));
  if (demo) {
    titleRow.appendChild(demoBadge());
  }
  node.appendChild(titleRow);
  for (const child of body) {
    node.appendChild(child);
  }
  return node;
}

function spaced(node, marginTop) {
  node.style.marginTop = marginTop;
  return node;
}

/**
 * A planned navigation entry point from the mockup, drawn disabled until the
 * Station reports the data behind it. The note is tied to the button with
 * aria-describedby so screen readers say why it is unavailable.
 * @param {string} id short id, used for data-action and the note id
 * @param {string} label button text
 * @param {string} what subject of the not-reported note
 * @returns {HTMLElement}
 */
export function entryPoint(id, label, what) {
  const noteId = `entry-note-${id}`;
  const wrap = el("span", "entry-point");
  const button = el("button", "btn btn-sm", label);
  button.setAttribute("type", "button");
  button.setAttribute("data-action", `open-${id}`);
  button.setAttribute("disabled", "");
  button.setAttribute("aria-describedby", noteId);
  wrap.appendChild(button);
  const note = el("span", "gap-note", `${what} needs data ${NOT_REPORTED_LC}.`);
  note.setAttribute("id", noteId);
  wrap.appendChild(note);
  return wrap;
}

// The Station tile. Wording follows the Grid ruling and the Watch view: the
// Station answered this computer's read or it did not; never "Connected"
// or "Reachable".
const STATION_TILE = Object.freeze({
  not_paired: {
    state: "none",
    label: "Not paired",
    detail: "Pair this computer with the Station on this page. Until then the Dashboard reads nothing from the Station."
  },
  ok: { state: "ok", label: "Answering (paired)", detail: "Read through this computer's pairing." },
  unauthorized: {
    state: "down",
    label: "Not authorized",
    detail: "The Station refused this computer's credential (401). It may have been revoked; pair this computer again."
  },
  waiting_for_approval: {
    state: "none",
    label: "Waiting for approval",
    detail: "This computer is paired. A Station admin must approve it before it can read anything."
  },
  forbidden: {
    state: "down",
    label: "Not authorized",
    detail: "This computer's credential lacks a Station permission (403). A Station admin must grant station_status_read."
  },
  unreachable: { state: "down", label: "Not answering", detail: "Paired, but the Station did not answer." },
  error: {
    state: "down",
    label: "Station error",
    detail: "The Station answered with an error or a response that failed validation."
  },
  not_found: {
    state: "down",
    label: "Read not offered",
    detail: "The Station answered that it does not offer this read (404). It may need an update."
  },
  rate_limited: {
    state: "none",
    label: "Busy, try again shortly",
    detail: "The Station asked this computer to wait before reading again (429)."
  },
  local: {
    state: "none",
    label: "Not read",
    detail: "This computer could not make the request (a local error); the Station was not reached."
  }
});

export function stationTile(station) {
  const t = STATION_TILE[station.state] || STATION_TILE.error;
  const recalled = station.lastKnownReadAtUnix != null ? ` ${lastKnownNote(station.lastKnownReadAtUnix)}` : "";
  return statusTile({
    icon: "station",
    title: "Station",
    state: t.state,
    label: t.label,
    detail: `${t.detail}${recalled}`
  });
}

/**
 * The Grid tile, in the Grid ruling's two forms only: "Grid: not reported"
 * or "Grid: last custody record HH:MMZ" (lib/grid-wording.js). The Station
 * reports no Grid time yet, so the real tile always reads not reported; the
 * sample preview shows the time form, marked as demo data.
 * @param {number|null} lastCustodyRecordUnix - real value from the model
 * @param {{lastCustodyRecordUnix: number}|null} [sample] - preview fixture
 */
export function gridTile(lastCustodyRecordUnix, sample = null) {
  const real = gridValue(lastCustodyRecordUnix);
  if (real !== "not reported" || !sample) {
    return statusTile({
      icon: "grid",
      title: "Grid",
      state: "none",
      label: capitalize(real),
      detail:
        real === "not reported"
          ? "The Station does not report the Grid yet."
          : "A custody record is not proof of Grid contact."
    });
  }
  return statusTile({
    icon: "grid",
    title: "Grid",
    state: "none",
    label: capitalize(gridValue(sample.lastCustodyRecordUnix)),
    detail: "A custody record is not proof of Grid contact.",
    demo: true
  });
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function previewTile(icon, title, sample) {
  if (!sample) {
    return statusTile({ icon, title, state: "none", label: "Not reported", detail: NOT_REPORTED });
  }
  return statusTile({ icon, title, state: sample.state, label: sample.label, detail: sample.detail, demo: true });
}

/**
 * One status tile. Every string is set as text. `icon` names one of the
 * fixed icons (station, radio, grid, internet); anything else draws no
 * icon. `state` is one of ok, warn, down or none; anything else falls back
 * to none. `demo` adds a Demo data badge after the detail.
 */
export function statusTile({ icon, title, state, label, detail, demo = false }) {
  const safeState = TILE_STATES.has(state) ? state : "none";
  const tile = el("div", `status-tile is-${safeState}`);
  tile.setAttribute("role", "listitem");

  const iconWrap = el("span", "status-tile-icon");
  iconWrap.setAttribute("aria-hidden", "true");
  const svg = iconNode(icon);
  if (svg) {
    iconWrap.appendChild(svg);
  }
  tile.appendChild(iconWrap);

  const body = el("div", "status-tile-body");
  body.appendChild(el("span", "status-tile-title", title));
  const stateNode = el("span", "status-tile-state");
  stateNode.appendChild(el("span", `status-dot is-${safeState}`));
  stateNode.appendChild(document.createTextNode(String(label)));
  body.appendChild(stateNode);
  const detailNode = el("span", "status-tile-detail", detail);
  if (demo) {
    detailNode.appendChild(document.createTextNode(" "));
    detailNode.appendChild(demoBadge());
  }
  body.appendChild(detailNode);
  tile.appendChild(body);
  return tile;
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
    const row = el("div", "meter-row has-value");
    row.appendChild(el("span", "meter-label", label));
    const track = el("span", "progress-track");
    track.setAttribute("role", "meter");
    track.setAttribute("aria-label", String(label));
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(pct));
    const fill = el("span", `progress-fill${level}`);
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el("span", "meter-value", `${formatBytes(reading.used)} / ${formatBytes(reading.limit)}`));
    return row;
  }
  if (reading && typeof reading.remainingText === "string" && reading.remainingText) {
    const row = el("div", "meter-row has-value");
    row.appendChild(el("span", "meter-label", label));
    row.appendChild(el("span", "meter-value", reading.remainingText));
    return row;
  }
  const row = el("div", "meter-row");
  row.appendChild(el("span", "meter-label", label));
  const track = el("span", "progress-track is-empty");
  track.setAttribute("aria-hidden", "true");
  row.appendChild(track);
  row.appendChild(el("span", "meter-value", "—"));
  return row;
}

const FRESHNESS_KINDS = new Set(["fresh", "aging", "stale", "none"]);

/**
 * One bucket of the stations-in-range strip. `count` is shown when it is a
 * non-negative whole number; otherwise the bucket shows a dash. `kind` is
 * one of fresh, aging, stale or none; anything else falls back to none.
 */
export function freshnessBucket(kind, label, hint, count = null) {
  const hasCount = Number.isInteger(count) && count >= 0;
  const bucket = el("div", "freshness-bucket");
  const labelNode = el("span", "freshness-label");
  const dot = el("span", `freshness-dot is-${FRESHNESS_KINDS.has(kind) ? kind : "none"}`);
  dot.setAttribute("aria-hidden", "true");
  labelNode.appendChild(dot);
  labelNode.appendChild(document.createTextNode(String(label)));
  bucket.appendChild(labelNode);
  bucket.appendChild(el("span", `freshness-count${hasCount ? " has-value" : ""}`, hasCount ? count : "—"));
  bucket.appendChild(el("span", "freshness-hint", hint));
  return bucket;
}

// DT-10: "⇣ RECEIVING Charts Pacific region charts" (the words follow
// direction and stage, Q44; the kind is its own label, #332); with no known
// direction the item comes first and the gap is said after it, so the two
// never run together.
function transferHead(t) {
  const head = el("span");
  if (transferDirection(t.direction, t.stage).arrow) {
    head.appendChild(directionNode(t.direction, t.stage, document));
    head.appendChild(document.createTextNode(" "));
    head.appendChild(kindNode(t.kind, document));
    head.appendChild(document.createTextNode(` ${t.item}`));
  } else {
    head.appendChild(kindNode(t.kind, document));
    head.appendChild(document.createTextNode(` ${t.item} (direction not reported)`));
  }
  head.appendChild(document.createTextNode(" "));
  head.appendChild(demoBadge());
  return head;
}

export function transferProgress(t) {
  const pct = t.totalBytes > 0 ? Math.min(100, Math.round((t.doneBytes / t.totalBytes) * 100)) : 0;
  const wrap = el("div", "transfer-progress");

  const head = el("div", "transfer-progress-head");
  head.appendChild(transferHead(t));
  head.appendChild(el("span", "meter-value has-value", `${pct}%`));
  wrap.appendChild(head);

  const track = el("span", "progress-track");
  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", "100");
  track.setAttribute("aria-valuenow", String(pct));
  const fill = el("span", "progress-fill");
  fill.style.width = `${pct}%`;
  track.appendChild(fill);
  wrap.appendChild(track);

  const meta = el("div", "transfer-progress-meta");
  for (const text of [
    `${formatBytes(t.doneBytes)} / ${formatBytes(t.totalBytes)}`,
    `ETA ${formatDuration(t.etaSeconds)}`,
    `Rate ${t.rateBytesPerSecond} B/s`,
    t.mode
  ]) {
    meta.appendChild(el("span", "", text));
  }
  wrap.appendChild(meta);
  return wrap;
}

function regionalData(regions) {
  const table = el("table", "compact-table");
  const thead = el("thead");
  const headRow = el("tr");
  const nameHead = el("th", "", "Region");
  nameHead.setAttribute("scope", "col");
  const revisionHead = el("th", "num", "Revision");
  revisionHead.setAttribute("scope", "col");
  headRow.appendChild(nameHead);
  headRow.appendChild(revisionHead);
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = el("tbody");
  for (const r of regions.rows) {
    const row = el("tr");
    row.appendChild(el("td", "", r.name));
    row.appendChild(el("td", "num", r.revision));
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  return [table, spaced(el("p", "gap-note", `Updated ${regions.updatedText}`), "8px")];
}

function positionFields(pos) {
  const grid = el("div", "field-grid");
  for (const [label, value, mono] of [
    ["Position", `${pos.latitudeText} ${pos.longitudeText}`, true],
    ["Speed and course", `${pos.speedKnots} kn · ${pos.courseDegrees}°`, false],
    ["GPS fix age", `${pos.fixAgeSeconds} s`, false]
  ]) {
    const field = el("div", "field");
    field.appendChild(el("span", "field-label", label));
    field.appendChild(el("span", mono ? "field-value is-mono" : "field-value", value));
    grid.appendChild(field);
  }
  return [grid, spaced(el("p", "gap-note", "Communications only. Not for navigation."), "8px")];
}

function gridVisibility(g) {
  const table = el("table", "compact-table");
  const tbody = el("tbody");
  for (const [k, v] of [
    ["Eager relays", g.eagerRelays],
    ["Known contacts", g.knownContacts],
    ["Reluctant relays", g.reluctantRelays],
    ["Hop count", g.hopCount]
  ]) {
    const row = el("tr");
    const head = el("th", "", k);
    head.setAttribute("scope", "row");
    row.appendChild(head);
    row.appendChild(el("td", "num", v));
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  return table;
}

// Status tile icons as SVG element lists: [tag, attributes] per shape.
const SVG_NS = "http://www.w3.org/2000/svg";
const ICONS = Object.freeze({
  station: [
    ["rect", { x: "4", y: "13", width: "16", height: "7", rx: "1.5" }],
    ["path", { d: "M8 13V9a4 4 0 0 1 8 0v4" }],
    ["circle", { cx: "12", cy: "16.5", r: "1" }]
  ],
  radio: [
    ["path", { d: "M12 13v8" }],
    ["path", { d: "M8.5 9.5a5 5 0 0 1 7 0" }],
    ["path", { d: "M5.5 6.5a9 9 0 0 1 13 0" }],
    ["circle", { cx: "12", cy: "12", r: "1.3" }]
  ],
  grid: [
    ["circle", { cx: "5", cy: "12", r: "2" }],
    ["circle", { cx: "19", cy: "6", r: "2" }],
    ["circle", { cx: "19", cy: "18", r: "2" }],
    ["circle", { cx: "12", cy: "12", r: "2" }],
    ["path", { d: "M7 12h3M13.7 11l3.6-3.8M13.7 13l3.6 3.8" }]
  ],
  internet: [
    ["circle", { cx: "12", cy: "12", r: "9" }],
    ["path", { d: "M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" }]
  ]
});
const SVG_ATTRIBUTES = Object.freeze({
  viewBox: "0 0 24 24",
  width: "22",
  height: "22",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "1.8",
  "stroke-linecap": "round",
  "stroke-linejoin": "round"
});

function iconNode(name) {
  const shapes = Object.hasOwn(ICONS, name) ? ICONS[name] : null;
  if (!shapes) {
    return null;
  }
  const svg = svgEl("svg", SVG_ATTRIBUTES);
  for (const [tag, attributes] of shapes) {
    svg.appendChild(svgEl(tag, attributes));
  }
  return svg;
}

function svgEl(tag, attributes) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    node.setAttribute(key, value);
  }
  return node;
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}
