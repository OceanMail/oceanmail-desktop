import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderDashboard, entryPoint, statusTile, meterRow, freshnessBucket, transferProgress, stationTile, gridTile } from "./dashboard-view.js";
import { buildDashboardModel, STATION_STATES } from "../models/dashboard-model.js";
import { DASHBOARD_PREVIEW } from "../fixtures/dashboard-preview-fixtures.js";
import { descendants, elementRefusingMarkup, installDocument } from "./test-support/fake-dom.js";

// Unit tests for the Dashboard's render helpers, which build DOM nodes
// (#114), in the shared fake DOM (test-support/fake-dom.js, #288). Writing
// innerHTML throws, and text is read from text nodes only, so a
// markup-bearing string can only ever appear as text.
const originalDocument = globalThis.document;
before(() => {
  installDocument(elementRefusingMarkup("the Dashboard must not write innerHTML (#114)"));
});
after(() => {
  globalThis.document = originalDocument;
});

function all(nodes) {
  return [nodes].flat().flatMap((node) => [node, ...descendants(node)]);
}

// Text a reader would get, in document order, with whitespace collapsed.
function text(nodes) {
  return all(nodes).filter((node) => node.nodeType === 3).map((node) => node.textContent).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function byClass(nodes, name) {
  return all(nodes).filter((node) => (node.className ?? "").split(" ").includes(name));
}

function one(nodes, name) {
  const found = byClass(nodes, name);
  assert.equal(found.length, 1, `exactly one .${name}`);
  return found[0];
}

function byAction(nodes, action) {
  return all(nodes).find((node) => node.attributes?.["data-action"] === action);
}

function baseModel(station = { state: "ok", link: { observed_at_unix: 1 } }, internetOnline = true) {
  return buildDashboardModel({ station, internetOnline });
}

test("freshnessBucket shows a dash when no count is given", () => {
  const node = freshnessBucket("fresh", "Fresh", "heard under 10 min ago");
  assert.equal(one(node, "freshness-dot").className, "freshness-dot is-fresh");
  const count = one(node, "freshness-count");
  assert.equal(count.className, "freshness-count");
  assert.equal(count.textContent, "—");
});

test("freshnessBucket shows a whole, non-negative count, including zero", () => {
  for (const n of [0, 8]) {
    const count = one(freshnessBucket("stale", "Stale", "h", n), "freshness-count");
    assert.equal(count.className, "freshness-count has-value");
    assert.equal(count.textContent, String(n));
  }
});

test("freshnessBucket rejects counts that are not whole non-negative numbers", () => {
  for (const bad of [-1, 2.5, NaN, "3", undefined, null]) {
    const count = one(freshnessBucket("aging", "Aging", "h", bad), "freshness-count");
    assert.equal(count.textContent, "—", `count ${String(bad)}`);
    assert.equal(count.className, "freshness-count", `count ${String(bad)}`);
  }
});

test("freshnessBucket keeps its label and hint as text, and an unknown kind falls back to none", () => {
  const node = freshnessBucket("x\" onclick=\"y", "<b>x</b>", "a<b");
  assert.equal(text(node), "<b>x</b> — a<b");
  assert.equal(all(node).filter((n) => n.tag === "b").length, 0);
  assert.equal(one(node, "freshness-dot").className, "freshness-dot is-none");
});

test("meterRow with no reading draws the hatched not-reported track", () => {
  const node = meterRow("Send");
  assert.equal(one(node, "progress-track").className, "progress-track is-empty");
  assert.equal(one(node, "meter-value").textContent, "—");
  assert.equal(byClass(node, "progress-fill").length, 0);
});

test("meterRow with used and limit draws a filled track and the ratio", () => {
  const node = meterRow("Send", { used: 63_000, limit: 100_000 });
  const track = one(node, "progress-track");
  assert.equal(track.className, "progress-track");
  assert.equal(track.attributes["aria-valuenow"], "63");
  assert.equal(track.attributes["aria-label"], "Send");
  assert.equal(one(node, "progress-fill").style.width, "63%");
  assert.equal(one(node, "meter-value").textContent, "63 KB / 100 KB");
});

test("meterRow caps the fill at 100% and flags high and warning usage", () => {
  assert.equal(one(meterRow("R", { used: 250, limit: 100 }), "progress-fill").style.width, "100%");
  assert.equal(one(meterRow("R", { used: 95, limit: 100 }), "progress-fill").className, "progress-fill is-high");
  assert.equal(one(meterRow("R", { used: 80, limit: 100 }), "progress-fill").className, "progress-fill is-warn");
  assert.equal(one(meterRow("R", { used: 10, limit: 100 }), "progress-fill").className, "progress-fill");
});

test("meterRow treats a zero or missing limit as not reported", () => {
  for (const reading of [{ used: 5, limit: 0 }, { used: 5, limit: null }, { used: -1, limit: 10 }]) {
    assert.equal(one(meterRow("R", reading), "progress-track").className, "progress-track is-empty");
  }
});

test("meterRow shows a remaining balance without a ratio", () => {
  const node = meterRow("Grid credits", { used: null, limit: null, remainingText: "840 KB" });
  assert.equal(one(node, "meter-value").textContent, "840 KB");
  assert.equal(byClass(node, "progress-track").length, 0);
});

test("statusTile keeps title, label and detail as text and keeps a known state", () => {
  const node = statusTile({ icon: "station", title: "<i>T</i>", state: "ok", label: "<b>L</b>", detail: "<img src=x>" });
  assert.equal(node.className, "status-tile is-ok");
  assert.equal(one(node, "status-tile-title").textContent, "<i>T</i>");
  assert.equal(text(one(node, "status-tile-state")), "<b>L</b>");
  assert.equal(one(node, "status-tile-detail").textContent, "<img src=x>");
  assert.deepEqual(all(node).filter((n) => ["i", "b", "img"].includes(n.tag)), []);
});

test("statusTile falls back to the none state for an unknown state", () => {
  const node = statusTile({ icon: "", title: "T", state: "bogus\" onclick=\"x", label: "L", detail: "d" });
  assert.equal(node.className, "status-tile is-none");
  assert.equal(one(node, "status-dot").className, "status-dot is-none");
});

test("statusTile draws a known icon as SVG and no icon for an unknown name", () => {
  const svg = one(statusTile({ icon: "station", title: "T", state: "ok", label: "L", detail: "d" }), "status-tile-icon").children[0];
  assert.equal(svg.tag, "svg");
  assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(svg.attributes.viewBox, "0 0 24 24");
  assert.ok(svg.children.length > 0);
  assert.ok(svg.children.every((child) => child.namespaceURI === "http://www.w3.org/2000/svg"));
  for (const icon of ["", "constructor", "<svg>"]) {
    assert.deepEqual(one(statusTile({ icon, title: "T", state: "ok", label: "L", detail: "d" }), "status-tile-icon").children, []);
  }
});

test("transferProgress shows percent, bytes, ETA and a demo badge", () => {
  const node = transferProgress(DASHBOARD_PREVIEW.transfer);
  assert.equal(one(node, "progress-track").attributes["aria-valuenow"], "47");
  assert.equal(one(node, "progress-fill").style.width, "47%");
  assert.match(text(node), /1\.5 KB \/ 3\.2 KB/);
  assert.match(text(node), /ETA/);
  assert.equal(one(node, "badge-fixture").textContent, "Demo data");
});

test("transferProgress copes with a zero total", () => {
  const node = transferProgress({ ...DASHBOARD_PREVIEW.transfer, totalBytes: 0 });
  assert.equal(one(node, "progress-track").attributes["aria-valuenow"], "0");
});

test("renderDashboard returns the page's top-level nodes in order", () => {
  const classes = (nodes) => nodes.map((node) => node.className);
  assert.deepEqual(classes(renderDashboard(baseModel())), [
    "card-title-row dashboard-heading",
    "page-lead",
    "status-tiles",
    "dashboard-grid",
    "card stations-in-range"
  ]);
  assert.deepEqual(classes(renderDashboard(baseModel({ state: "unreachable", link: null }), DASHBOARD_PREVIEW)), [
    "card-title-row dashboard-heading",
    "page-lead",
    "notice notice-fixture",
    "warning-list",
    "status-tiles",
    "dashboard-grid",
    "card stations-in-range"
  ]);
});

test("renderDashboard without a preview shows no demo data and no sample values", () => {
  const nodes = renderDashboard(baseModel());
  const shown = text(nodes);
  assert.ok(!shown.includes("Demo data"));
  assert.ok(!shown.includes("PACTOR"));
  assert.ok(!shown.includes("52°30.2"));
  const toggle = byAction(nodes, "toggle-preview");
  assert.equal(toggle.textContent, "Show sample preview");
  assert.equal(toggle.attributes["aria-pressed"], "false");
  assert.equal(byClass(nodes, "is-empty").length, 3);
});

test("renderDashboard with the preview marks sample sections as demo data and keeps real ones", () => {
  const nodes = renderDashboard(baseModel(), DASHBOARD_PREVIEW);
  const shown = text(nodes);
  assert.equal(byClass(nodes, "notice-fixture").length, 1);
  const toggle = byAction(nodes, "toggle-preview");
  assert.equal(toggle.textContent, "Hide sample preview");
  assert.equal(toggle.attributes["aria-pressed"], "true");
  // Radio, Grid, transfer, budgets, regions, position, grid visibility, stations in range.
  assert.ok(byClass(nodes, "badge-fixture").length >= 8);
  assert.match(shown, /Answering \(paired\)/, "the real Station tile still shows");
  assert.match(shown, /Last custody record 06:12Z/, "sample Grid uses the ruling's time form");
  assert.doesNotMatch(shown, /Healthy|last contact/i);
  assert.match(shown, /Not for navigation/);
  assert.equal(byClass(nodes, "is-empty").length, 0);
});

test("renderDashboard with the preview never claims the Station answered when it did not", () => {
  const shown = text(renderDashboard(baseModel({ state: "unreachable", link: null }), DASHBOARD_PREVIEW));
  assert.match(shown, /Not answering/);
  assert.doesNotMatch(shown, /Answering \(paired\)/);
  assert.match(shown, /⚠ The Station did not answer\. Communications state below is unavailable, not zero\./);
});

test("renderDashboard wires the preview button only when given a handler", () => {
  let clicks = 0;
  const toggle = byAction(renderDashboard(baseModel(), null, { onTogglePreview: () => clicks++ }), "toggle-preview");
  assert.equal(toggle.listeners.click.length, 1);
  toggle.listeners.click[0]();
  assert.equal(clicks, 1);
  assert.equal(byAction(renderDashboard(baseModel()), "toggle-preview").listeners.click, undefined);
});

// DT-25: no unauthenticated reads, so the queue and storage security are
// not reported, even when the paired Station answered.
test("renderDashboard reports the queue and storage security as not reported, never as values", () => {
  const shown = text(renderDashboard(baseModel()));
  assert.match(shown, /Messages waiting to leave: not reported \(the Station does not serve this to a paired computer yet\)/);
  assert.match(shown, /Encryption and key separation: not reported/);
  assert.doesNotMatch(shown, /Production storage ready|Observer mode|Last observed/);
});

test("stationTile: one label per state, and the last read time only for a recalled link", () => {
  const labels = {
    not_paired: "Not paired",
    ok: "Answering (paired)",
    unauthorized: "Not authorized",
    waiting_for_approval: "Waiting for approval",
    forbidden: "Not authorized",
    unreachable: "Not answering",
    error: "Station error",
    not_found: "Read not offered",
    rate_limited: "Busy, try again shortly",
    local: "Not read"
  };
  assert.deepEqual(Object.keys(labels), [...STATION_STATES]);
  for (const [state, label] of Object.entries(labels)) {
    const node = stationTile({ state, lastKnownReadAtUnix: null });
    assert.equal(text(one(node, "status-tile-state")), label, state);
    assert.doesNotMatch(text(node), /last values read/, state);
  }
  const recalled = text(stationTile(baseModel({ state: "unreachable", link: { observed_at_unix: 1 }, linkReadAtUnix: 1_000 }).stationConnectivity));
  assert.match(recalled, /Not answering/);
  assert.match(recalled, /Showing the last values read, as of/);
});

test("gridTile uses only the Grid ruling's two forms", () => {
  assert.equal(text(gridTile(null)), "Grid Not reported The Station does not report the Grid yet.");
  assert.equal(text(gridTile(null, DASHBOARD_PREVIEW.grid)), "Grid Last custody record 06:12Z A custody record is not proof of Grid contact. Demo data");
  // A real time, should the Station report one, wins over the sample and carries no demo badge.
  const real = gridTile(Date.UTC(2026, 11, 13, 23, 5) / 1000, DASHBOARD_PREVIEW.grid);
  assert.equal(text(real), "Grid Last custody record 23:05Z A custody record is not proof of Grid contact.");
  assert.equal(byClass(real, "badge-fixture").length, 0);
});

test("Dashboard wording follows the Grid ruling in every state, with and without the preview", () => {
  for (const state of STATION_STATES) {
    for (const preview of [null, DASHBOARD_PREVIEW]) {
      for (const online of [true, false]) {
        const shown = text(renderDashboard(baseModel({ state, link: null }, online), preview));
        assert.doesNotMatch(shown, /reachable|\bconnected\b|last contact|healthy/i, `${state} preview=${Boolean(preview)}`);
      }
    }
  }
});

test("entryPoint draws a disabled button described by a not-reported note", () => {
  const node = entryPoint("map-grid", "Open Map / Grid", "The Map / Grid view");
  const [button, note] = node.children;
  assert.equal(button.tag, "button");
  assert.equal(button.attributes["data-action"], "open-map-grid");
  assert.equal(button.attributes.disabled, "");
  assert.equal(button.attributes["aria-describedby"], "entry-note-map-grid");
  assert.equal(note.attributes.id, "entry-note-map-grid");
  assert.equal(note.textContent, "The Map / Grid view needs data not reported by the Station yet.");
});

test("renderDashboard shows both mockup entry points disabled, with and without preview", () => {
  for (const preview of [null, DASHBOARD_PREVIEW]) {
    const nodes = renderDashboard(baseModel(), preview);
    for (const [action, label] of [["open-full-dashboard", "View full dashboard"], ["open-map-grid", "Open Map / Grid"]]) {
      const button = byAction(nodes, action);
      assert.equal(button.attributes.disabled, "");
      assert.equal(button.textContent, label);
    }
  }
});

// DT-10: the active transfer names its direction with an arrow and a word,
// and still does with colour (every class and style) removed.
test("transferProgress shows the direction as arrow plus word, readable with colour removed", () => {
  const head = (node) => text(one(node, "transfer-progress-head").children[0]);
  assert.equal(head(transferProgress(DASHBOARD_PREVIEW.transfer)), "⇣ RECEIVING Charts Pacific region charts Demo data");
  for (const [direction, stage, shown] of [
    ["outgoing", "moving", "↑ OUTGOING"],
    ["incoming", "queued", "↓ INCOMING"],
    ["incoming", "offered", "↓ INCOMING"],
    ["incoming", "moving", "⇣ RECEIVING"]
  ]) {
    const node = transferProgress({ ...DASHBOARD_PREVIEW.transfer, direction, stage });
    assert.ok(head(node).startsWith(shown), `${direction} ${stage}`);
    assert.equal(one(node, "transfer-arrow").attributes["aria-hidden"], "true");
  }
  const unknown = transferProgress({ ...DASHBOARD_PREVIEW.transfer, direction: "<b>x" });
  assert.equal(head(unknown), "Charts Pacific region charts (direction not reported) Demo data");
  assert.equal(byClass(unknown, "transfer-arrow").length, 0);
});

// Q44 (#332): the kind is its own label beside the direction and item, and
// never changes the direction words.
test("transferProgress shows the kind as its own label; it never changes the direction words", () => {
  const head = (node) => text(one(node, "transfer-progress-head").children[0]);
  for (const [kind, label] of [["mail", "Mail"], ["charts", "Charts"], ["update", "Software update"], ["weather", "Kind not reported"], [undefined, "Kind not reported"]]) {
    const node = transferProgress({ ...DASHBOARD_PREVIEW.transfer, kind });
    assert.equal(one(node, "transfer-kind").textContent, label, String(kind));
    assert.ok(head(node).startsWith(`⇣ RECEIVING ${label} `), String(kind));
  }
  assert.equal(DASHBOARD_PREVIEW.transfer.kind, "charts");
});

test("transferProgress keeps the item name as text", () => {
  const node = transferProgress({ ...DASHBOARD_PREVIEW.transfer, item: "<img src=x>" });
  assert.equal(all(node).filter((n) => n.tag === "img").length, 0);
  assert.match(text(node), /<img src=x>/);
});

test("#114: the source writes no markup", async () => {
  const src = await readFile(new URL("./dashboard-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});
