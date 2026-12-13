import test from "node:test";
import assert from "node:assert/strict";
import { applyLinkStatusBar } from "./link-status-bar-view.js";
import { buildLinkStatusBar } from "../models/link-status-bar-model.js";
import { FIXTURE_NOW_UNIX as NOW, healthyLinkFixture } from "../fixtures/link-status-bar-fixtures.js";

function fakeDoc() {
  const els = new Map();
  return {
    els,
    getElementById(id) {
      if (!els.has(id)) {
        const attrs = {};
        els.set(id, { className: "", textContent: "", attrs, setAttribute: (k, v) => { attrs[k] = v; } });
      }
      return els.get(id);
    }
  };
}

test("writes each field's text and tone, and an accessible summary", () => {
  const doc = fakeDoc();
  const bar = buildLinkStatusBar({ nowUnix: NOW, online: true, link: healthyLinkFixture(), stationState: "ok" });
  applyLinkStatusBar(doc, bar);
  assert.equal(doc.els.get("status-label-station").textContent, "Station: answering");
  assert.equal(doc.els.get("status-dot-station").className, "status-dot is-ok");
  assert.equal(doc.els.get("status-label-internet").textContent, "Internet: unverified");
  assert.equal(doc.els.get("status-label-radio").textContent, "Radio: rig answering, read just now");
  assert.equal(doc.els.get("status-label-grid").textContent, "Grid: not reported");
  assert.equal(doc.els.get("status-label-queue").textContent, "Queued: not reported");
  assert.equal(doc.els.get("status-dot-radio").className, "status-dot is-ok");
  assert.match(doc.els.get("status-pill").attrs["aria-label"], /^Link status: Station: answering, Internet: unverified, Radio: .*, Grid: not reported, Queued: not reported\. Open Dashboard\.$/);
});

test("Station text cannot become markup", () => {
  const doc = fakeDoc();
  const bar = { summary: "x", fields: [{ id: "grid", tone: "none", text: "<img src=x onerror=alert(1)>" }] };
  applyLinkStatusBar(doc, bar);
  assert.equal(doc.els.get("status-label-grid").textContent, "<img src=x onerror=alert(1)>");
  assert.equal(doc.els.get("status-label-grid").innerHTML, undefined);
});
