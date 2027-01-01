// Desktop #297 (the unit-test part of #9, "Verify view remount/navigation and
// listener/state cleanup without leakage or stale handlers"). space.js mounts
// a Space view into the same container again when the user comes back to it.
// For every view that accessible-names.test.js mounts, this file mounts it,
// keeps the first mount's controls that have listeners, mounts it again into
// the same container, and then fires every kept listener. The first mount's
// nodes must be gone from the container, and its handlers must change nothing
// in the new mount and start no browser, Station or storage call. No view may
// put a listener on document, window or the container itself.
//
// STATIC / UNIT only, in the shared fake DOM (test-support/fake-dom.js,
// #288). The live navigation check stays on #9.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountAvailableView } from "./available-view.js";
import { mountDashboardView } from "./dashboard-view.js";
import { mountNotificationSettingsView } from "./notification-settings-view.js";
import { mountPreviewShell } from "./preview-shell.js";
import { mountSentStationView } from "./sent-station-view.js";
import { mountAvailableStationView } from "./available-station-view.js";
import { mountStationPairing } from "./station-pairing-view.js";
import { mountStationPreview, STATION_PREVIEW_SCREENS } from "./station-preview-view.js";
import { mountStationView } from "./station-view.js";
import { mountWatchView } from "./watch-view.js";
import { mountWelcomeView } from "./welcome-view.js";
import { Element, elements, descendants, installDocument } from "./test-support/fake-dom.js";

const originalDocument = globalThis.document;
const originalBrowser = globalThis.browser;
const originalWindow = globalThis.window;
afterEach(() => {
  globalThis.document = originalDocument;
  globalThis.browser = originalBrowser;
  globalThis.window = originalWindow;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const refused = (code) => Object.assign(new Error(code), { code });

// A stand-in that records every call made through it, at any depth
// (`browser.compose.beginNew(...)` is logged as "browser.compose.beginNew").
// Calls resolve to `answer(path)`. It is not thenable, so awaiting it is safe.
function recorder(name, log, answer = () => Promise.resolve(undefined)) {
  const make = (path) => new Proxy(function () {}, {
    get: (_t, prop) => (prop === "then" || typeof prop === "symbol" ? undefined : make(`${path}.${String(prop)}`)),
    apply: (_t, _this, args) => { log.push(path); return answer(path, args); }
  });
  return make(name);
}

// Everything a reader or a later handler could see in the container: each
// node's tag, attributes, value, checked state and text, in document order.
function snapshot(root) {
  return JSON.stringify(descendants(root).map((n) => (n.nodeType === 3
    ? n.textContent
    : [n.tag, n.attributes, n.value, n.checked])));
}

// Controls of a mounted tree that have at least one listener.
function withListeners(root) {
  return elements(root).filter((el) => Object.values(el.listeners).some((fns) => fns.length > 0));
}

// The global listener spies: document and window record addEventListener.
function installGlobals(log) {
  const body = installDocument();
  globalThis.document.addEventListener = (type) => log.push(`document.addEventListener(${type})`);
  globalThis.window = {
    location: { hash: "" },
    addEventListener: (type) => log.push(`window.addEventListener(${type})`),
    alert: () => log.push("window.alert")
  };
  return body;
}

/**
 * Mounts `mount` twice into one container and fires every listener of the
 * first mount afterwards. `mount(container, log)` mounts the view once;
 * every browser, client, service or store it is given must log into `log`.
 */
async function assertRemountClean(label, mount) {
  const log = [];
  const body = installGlobals(log);
  globalThis.browser = recorder("browser", log);

  await mount(body, log);
  await settle();
  const first = withListeners(body);
  const firstNodes = elements(body);
  assert.ok(firstNodes.length > 0, `${label}: nothing was rendered`);

  await mount(body, log);
  await settle();
  for (const node of firstNodes) assert.equal(body.contains(node), false, `${label}: a first-mount <${node.tag}> is still in the container`);
  assert.deepEqual(Object.values(body.listeners).flat(), [], `${label}: a listener was added to the container`);
  assert.deepEqual(log.filter((c) => /addEventListener/.test(c)), [], `${label}: a listener was added to document or window`);

  const before = snapshot(body);
  const active = globalThis.document.activeElement;
  log.length = 0;
  for (const el of first) {
    for (const type of Object.keys(el.listeners)) {
      // A user action on a stale control: a click, Enter, or a changed box.
      if (type === "change" && "checked" in el) el.checked = !el.checked;
      await el.fire(type, { key: "Enter" });
    }
  }
  await settle();
  assert.equal(snapshot(body), before, `${label}: a stale handler changed the new mount`);
  assert.equal(globalThis.document.activeElement, active, `${label}: a stale handler moved focus`);
  assert.deepEqual(log, [], `${label}: a stale handler made a call`);
  return first.length;
}

// ------------------------------------------------------------- the views

const SHIP = Object.freeze({ email: "ship@station.test", name: "Ship", login: "ship" });

// A Station client whose every read is refused, as an unreachable Station.
const unreachableClient = (log) => recorder("client", log, () => Promise.reject(refused("connection_failed")));

// Mirrors space.js renderStationDashboardSection: each mount gets its own
// isCurrent(), which turns false once a newer mount has started.
function generations() {
  let current = 0;
  return () => { const mine = ++current; return () => mine === current; };
}

let kept = 0;

test("Welcome", async () => {
  kept += await assertRemountClean("Welcome", (c, log) => mountWelcomeView(c, { closePage: () => log.push("closePage") }));
});

test("Available", async () => {
  kept += await assertRemountClean("Available", (c) => mountAvailableView(c, SHIP));
});

test("Sent status, with Station rows", async () => {
  const message = { observation_id: "o1", message_id: "<a@ship.test>", strongest_recorded_step: "left_postfix_queue", currently_present_in_postfix: false };
  kept += await assertRemountClean("Sent status", (c, log) => mountSentStationView(c, { ...SHIP, login: "ship" }, {
    getClient: async () => recorder("client", log, async (_path, [id]) => ({ account_id: id, binding_source: "b", messages: [message], note: "n" }))
  }));
});

test("Available, with the Station's waiting mail", async () => {
  const item = { fingerprint: "1".repeat(32), sender: "joe@example.test", message_bytes: 10, attachment_bytes: [], state: "notice_received",
    rule: null, waiting: null, bytes_received: null, total_bytes: null };
  kept += await assertRemountClean("Available (Station)", (c, log) => mountAvailableStationView(c, { ...SHIP, login: "ship" }, {
    later: () => null,
    getClient: async () => recorder("client", log, async (_path, [id]) => ({ account_id: id, items: [item] }))
  }));
});

test("Dashboard, Station not answering", async () => {
  const next = generations();
  kept += await assertRemountClean("Dashboard", (c, log) => mountDashboardView(c, next(), { statusClient: () => unreachableClient(log) }));
});

test("Watch, Station not answering", async () => {
  const next = generations();
  kept += await assertRemountClean("Watch", (c, log) => mountWatchView(c, next(), { statusClient: () => unreachableClient(log) }));
});

test("Station page, Station not answering", async () => {
  kept += await assertRemountClean("Station page", (c, log) => mountStationView(c, { statusClient: () => unreachableClient(log) }));
});

test("Station preview, every screen", async () => {
  for (const screen of STATION_PREVIEW_SCREENS) {
    const id = screen.id ?? screen;
    kept += await assertRemountClean(`Station preview (${id})`, (c, log) => mountStationPreview(c, { screen: id, onScreenChange: () => log.push("onScreenChange") }));
  }
});

test("Station pairing, not paired and paired", async () => {
  const record = { stationId: "station-lab-1", origin: "https://192.168.4.1:8443", label: "Chart table laptop",
    deviceId: "dev-42", caSha256: "ab".repeat(32), pairedAtUnix: 1765000000 };
  for (const [name, restored] of [["not paired", null], ["paired", { record, problem: null }]]) {
    kept += await assertRemountClean(`Station pairing (${name})`, (c, log) => {
      const service = recorder("service", log, async (path) => {
        if (path === "service.restore") return restored && { ...restored, client: unreachableClient(log) };
        if (path === "service.prepare") return {};
        return null;
      });
      return mountStationPairing(c, { service, onClient: () => log.push("onClient") });
    });
  }
});

test("Notification settings", async () => {
  kept += await assertRemountClean("Notification settings", (c, log) => mountNotificationSettingsView(c, recorder("store", log, async () => ({}))));
});

test("Notification settings: a slow first load adds nothing once the page is mounted again", async () => {
  installGlobals([]);
  const container = new Element("div");
  let release;
  const slow = { load: () => new Promise((resolve) => { release = () => resolve({}); }), set: async () => {} };
  const first = mountNotificationSettingsView(container, slow);
  await mountNotificationSettingsView(container, { load: async () => ({}), set: async () => {} });
  release();
  await first;
  assert.equal(elements(container).filter((n) => n.tag === "fieldset").length, 1);
});

test("Preview shell", async () => {
  kept += await assertRemountClean("Preview shell", (c, log) => mountPreviewShell(c, {
    screens: [
      { id: "a", title: "Screen A", source: "sample", mount: (s) => { s.textContent = "A"; } },
      { id: "b", title: "Screen B", source: "sample", mount: (s) => { s.textContent = "B"; } }
    ],
    hash: "#a",
    onNavigate: () => log.push("onNavigate")
  }).ready);
});

test("the remount checks fired real handlers", () => {
  // Guards against a fake that no longer records listeners: then every
  // check above would pass with nothing fired.
  assert.ok(kept >= 20, `only ${kept} stale controls were fired`);
});
