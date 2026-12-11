import test from "node:test";
import assert from "node:assert/strict";
import { focusDashboard, openDashboard, listenForOpenDashboard, OPEN_DASHBOARD } from "./status-bar-nav.js";

function fakeElement(tag) {
  const attrs = {};
  return {
    tag, attrs, focused: false, scrolled: false,
    hasAttribute: (k) => k in attrs,
    setAttribute: (k, v) => { attrs[k] = v; },
    scrollIntoView() { this.scrolled = true; },
    focus() { this.focused = true; }
  };
}

function fakeDoc({ section = true, heading = true } = {}) {
  const h1 = fakeElement("h1");
  const sec = fakeElement("div");
  sec.querySelector = () => (heading ? h1 : null);
  return { h1, sec, getElementById: (id) => (section && id === "station-dashboard-section" ? sec : null) };
}

test("focusDashboard moves focus to the Dashboard heading without stealing tab order", () => {
  const doc = fakeDoc();
  assert.equal(focusDashboard(doc), true);
  assert.equal(doc.h1.focused, true);
  assert.equal(doc.h1.scrolled, true);
  assert.equal(doc.h1.attrs.tabindex, "-1");
});

test("focusDashboard falls back to the section, and reports a missing section", () => {
  const noHeading = fakeDoc({ heading: false });
  assert.equal(focusDashboard(noHeading), true);
  assert.equal(noHeading.sec.focused, true);
  assert.equal(focusDashboard(fakeDoc({ section: false })), false);
});

test("on the Station page the bar focuses the Dashboard and opens nothing", async () => {
  const doc = fakeDoc();
  let opened = 0;
  const posted = [];
  await openDashboard({ page: "station", doc, openStationSpace: async () => { opened++; }, channel: { postMessage: (m) => posted.push(m) } });
  assert.equal(doc.h1.focused, true);
  assert.equal(opened, 0);
  assert.deepEqual(posted, []);
});

test("on other pages the bar opens the Station space, then asks it for the Dashboard", async () => {
  const order = [];
  await openDashboard({
    page: "available", doc: fakeDoc(),
    openStationSpace: async () => { order.push("open"); },
    channel: { postMessage: (m) => order.push(m) }
  });
  assert.deepEqual(order, ["open", { type: OPEN_DASHBOARD }]);
});

test("without a channel the bar still opens the Station space", async () => {
  let opened = 0;
  await openDashboard({ page: "sent", doc: fakeDoc(), openStationSpace: async () => { opened++; }, channel: null });
  assert.equal(opened, 1);
});

test("the Station page focuses the Dashboard only for an open-dashboard request", () => {
  const doc = fakeDoc();
  let handler;
  listenForOpenDashboard({ addEventListener: (type, fn) => { assert.equal(type, "message"); handler = fn; } }, doc);
  handler({ data: { type: "something-else" } });
  handler({ data: null });
  assert.equal(doc.h1.focused, false);
  handler({ data: { type: OPEN_DASHBOARD } });
  assert.equal(doc.h1.focused, true);
});
