import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { renderDashboard, entryPoint, statusTile, meterRow, freshnessBucket, transferProgress } from "./dashboard-view.js";
import { DASHBOARD_PREVIEW } from "../fixtures/dashboard-preview-fixtures.js";

// Unit tests for the Dashboard's pure render helpers. escapeHtml in the view
// uses document.createElement; this stub escapes the five HTML specials so
// tests can check that untrusted text never lands as markup.
const originalDocument = globalThis.document;
before(() => {
  globalThis.document = {
    createElement: () => {
      let text = "";
      return {
        set textContent(v) {
          text = v;
        },
        get innerHTML() {
          return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        }
      };
    }
  };
});
after(() => {
  globalThis.document = originalDocument;
});

function baseModel(overrides = {}) {
  return {
    stationConnectivity: { reachable: true, stationId: "station-test", serviceVersion: "0.0.0" },
    internet: { online: true },
    warnings: [],
    queue: { entryCount: 2, freshness: "just now" },
    observer: null,
    security: null,
    ...overrides
  };
}

test("freshnessBucket shows a dash when no count is given", () => {
  const html = freshnessBucket("fresh", "Fresh", "heard under 10 min ago");
  assert.match(html, /freshness-dot is-fresh/);
  assert.match(html, /<span class="freshness-count">—<\/span>/);
});

test("freshnessBucket shows a whole, non-negative count, including zero", () => {
  assert.match(freshnessBucket("stale", "Stale", "h", 0), /freshness-count has-value">0</);
  assert.match(freshnessBucket("stale", "Stale", "h", 8), /freshness-count has-value">8</);
});

test("freshnessBucket rejects counts that are not whole non-negative numbers", () => {
  for (const bad of [-1, 2.5, NaN, "3", undefined, null]) {
    assert.match(freshnessBucket("aging", "Aging", "h", bad), /freshness-count">—</, `count ${String(bad)}`);
  }
});

test("freshnessBucket escapes its label and hint", () => {
  const html = freshnessBucket("none", "<b>x</b>", "a<b");
  assert.ok(!html.includes("<b>x</b>"));
  assert.ok(html.includes("&lt;b&gt;x&lt;/b&gt;"));
  assert.ok(html.includes("a&lt;b"));
});

test("meterRow with no reading draws the hatched not-reported track", () => {
  const html = meterRow("Send");
  assert.match(html, /progress-track is-empty/);
  assert.match(html, /meter-value">—</);
  assert.ok(!html.includes("progress-fill"));
});

test("meterRow with used and limit draws a filled track and the ratio", () => {
  const html = meterRow("Send", { used: 63_000, limit: 100_000 });
  assert.match(html, /aria-valuenow="63"/);
  assert.match(html, /width:63%/);
  assert.match(html, /63 KB \/ 100 KB/);
  assert.ok(!html.includes("is-empty"));
});

test("meterRow caps the fill at 100% and flags high and warning usage", () => {
  assert.match(meterRow("R", { used: 250, limit: 100 }), /width:100%/);
  assert.match(meterRow("R", { used: 95, limit: 100 }), /progress-fill is-high/);
  assert.match(meterRow("R", { used: 80, limit: 100 }), /progress-fill is-warn/);
  assert.match(meterRow("R", { used: 10, limit: 100 }), /class="progress-fill" /);
});

test("meterRow treats a zero or missing limit as not reported", () => {
  assert.match(meterRow("R", { used: 5, limit: 0 }), /is-empty/);
  assert.match(meterRow("R", { used: 5, limit: null }), /is-empty/);
  assert.match(meterRow("R", { used: -1, limit: 10 }), /is-empty/);
});

test("meterRow shows a remaining balance without a ratio", () => {
  const html = meterRow("Grid credits", { used: null, limit: null, remainingText: "840 KB" });
  assert.match(html, /meter-value">840 KB</);
  assert.ok(!html.includes("progress-track"));
});

test("statusTile escapes title and label and keeps a known state", () => {
  const html = statusTile({ icon: "", title: "<i>T</i>", state: "ok", label: "<b>L</b>", detail: "d" });
  assert.match(html, /status-tile is-ok/);
  assert.ok(html.includes("&lt;i&gt;T&lt;/i&gt;"));
  assert.ok(html.includes("&lt;b&gt;L&lt;/b&gt;"));
});

test("statusTile falls back to the none state for an unknown state", () => {
  const html = statusTile({ icon: "", title: "T", state: "bogus\" onclick=\"x", label: "L", detail: "d" });
  assert.match(html, /status-tile is-none/);
  assert.ok(!html.includes("onclick"));
});

test("transferProgress shows percent, bytes, ETA and a demo badge", () => {
  const html = transferProgress(DASHBOARD_PREVIEW.transfer);
  assert.match(html, /aria-valuenow="47"/);
  assert.match(html, /1\.5 KB \/ 3\.2 KB/);
  assert.match(html, /ETA/);
  assert.match(html, /Demo data/);
});

test("transferProgress copes with a zero total", () => {
  assert.match(transferProgress({ ...DASHBOARD_PREVIEW.transfer, totalBytes: 0 }), /aria-valuenow="0"/);
});

test("renderDashboard without a preview shows no demo data and no sample values", () => {
  const html = renderDashboard(baseModel());
  assert.ok(!html.includes("Demo data"));
  assert.ok(!html.includes("PACTOR"));
  assert.ok(!html.includes("52°30.2"));
  assert.match(html, /Show sample preview/);
  assert.match(html, /aria-pressed="false"/);
  assert.equal((html.match(/progress-track is-empty/g) || []).length, 3);
});

test("renderDashboard with the preview marks sample sections as demo data and keeps real ones", () => {
  const html = renderDashboard(baseModel(), DASHBOARD_PREVIEW);
  assert.match(html, /notice notice-fixture/);
  assert.match(html, /Hide sample preview/);
  assert.match(html, /aria-pressed="true"/);
  // Radio, Grid, transfer, budgets, regions, position, grid visibility, stations in range.
  assert.ok((html.match(/badge-fixture/g) || []).length >= 8);
  assert.match(html, /station-test/, "real Station connectivity still shows");
  assert.match(html, /Messages waiting to leave/, "real queue still shows");
  assert.match(html, /Not for navigation/);
  assert.ok(!html.includes("progress-track is-empty"));
});

test("renderDashboard with the preview never claims the Station is reachable when it is not", () => {
  const html = renderDashboard(baseModel({ stationConnectivity: { reachable: false }, queue: null }), DASHBOARD_PREVIEW);
  assert.match(html, /Unreachable/);
  assert.match(html, /Not available: Station unreachable/);
});

test("entryPoint draws a disabled button described by a not-reported note", () => {
  const html = entryPoint("map-grid", "Open Map / Grid", "The Map / Grid view");
  assert.match(html, /<button[^>]*data-action="open-map-grid"[^>]*disabled/);
  assert.match(html, /aria-describedby="entry-note-map-grid"/);
  assert.match(html, /id="entry-note-map-grid">The Map \/ Grid view needs data not reported by the Station yet\./);
});

test("renderDashboard shows both mockup entry points disabled, with and without preview", () => {
  for (const preview of [null, DASHBOARD_PREVIEW]) {
    const html = renderDashboard(baseModel(), preview);
    assert.match(html, /data-action="open-full-dashboard" disabled/);
    assert.match(html, /data-action="open-map-grid" disabled/);
    assert.ok(html.includes("View full dashboard"));
    assert.ok(html.includes("Open Map / Grid"));
  }
});

// DT-10: the active transfer names its direction with an arrow and a word,
// and still does with colour (every tag, class and style) removed.
test("transferProgress shows the direction as arrow plus word, readable with colour removed", () => {
  const plain = (html) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const head = (html) => html.match(/<div class="transfer-progress-head">([\s\S]*?)<\/div>/)[1];
  assert.match(plain(head(transferProgress(DASHBOARD_PREVIEW.transfer))), /^⇣ RECEIVING Charts update Demo data/);
  for (const [direction, shown] of [["outgoing", "↑ OUTGOING"], ["incoming", "↓ INCOMING"], ["receiving", "⇣ RECEIVING"]]) {
    const html = transferProgress({ ...DASHBOARD_PREVIEW.transfer, direction });
    assert.ok(plain(head(html)).startsWith(shown), direction);
    assert.match(html, /<span class="transfer-arrow" aria-hidden="true">/);
  }
  const unknown = transferProgress({ ...DASHBOARD_PREVIEW.transfer, direction: "<b>x" });
  assert.match(plain(head(unknown)), /^Charts update \(direction not reported\) Demo data/);
  assert.doesNotMatch(unknown, /transfer-arrow|<b>/);
});

test("transferProgress escapes the item name", () => {
  const html = transferProgress({ ...DASHBOARD_PREVIEW.transfer, item: "<img src=x>" });
  assert.ok(!html.includes("<img"));
  assert.match(html, /&lt;img src=x&gt;/);
});
