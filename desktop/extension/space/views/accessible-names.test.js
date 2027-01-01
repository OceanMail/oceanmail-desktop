// Desktop #275 (from #14 "Verify icons, keyboard interaction and
// screen-reader behavior"): the part a unit test can cover. Every Space view
// is mounted in a small fake DOM, in its normal and its empty/error states,
// and every control must have an accessible name, every aria-labelledby /
// aria-describedby id must exist, and every table must have header cells.
// The live screen-reader and keyboard pass stays open on #14.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mountAvailableView } from "./available-view.js";
import { mountDashboardView } from "./dashboard-view.js";
import { mountNotificationSettingsView } from "./notification-settings-view.js";
import { mountPreviewShell } from "./preview-shell.js";
import { mountSentStatusView } from "./sent-status-view.js";
import { mountSentStationView } from "./sent-station-view.js";
import { mountAvailableStationView } from "./available-station-view.js";
import { mountStationPairing } from "./station-pairing-view.js";
import { mountStationPreview, STATION_PREVIEW_SCREENS } from "./station-preview-view.js";
import { mountStationView } from "./station-view.js";
import { mountWatchView } from "./watch-view.js";
import { mountWelcomeView } from "./welcome-view.js";
import { Element, elements, installDocument, parseHtml } from "./test-support/fake-dom.js";

const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// ------------------------------------------------------------- the checks

function isHiddenFromAT(el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentNode) {
    if (n.hasAttribute("hidden") || n.getAttribute("aria-hidden") === "true") return true;
  }
  return false;
}

// What a screen reader would announce as the name, in the order the
// accessible-name computation tries (simplified).
function accessibleName(el, root) {
  const byIds = (ids) => ids.split(/\s+/).map((id) => root.getElementById(id)?.textContent ?? "").join(" ").trim();
  if (el.getAttribute("aria-labelledby")) return byIds(el.getAttribute("aria-labelledby"));
  if (el.getAttribute("aria-label")?.trim()) return el.getAttribute("aria-label").trim();
  if (["input", "select", "textarea"].includes(el.tag)) {
    if (["button", "submit", "reset"].includes(el.type) && el.attributes.value?.trim()) return el.attributes.value.trim();
    const forLabel = el.id && root.querySelectorAll("label").find((l) => l.htmlFor === el.id);
    const wrapping = el.closest("label");
    const label = (forLabel || wrapping)?.textContent.trim();
    if (label) return label;
  } else {
    const text = el.textContent.replace(/\s+/g, " ").trim();
    if (text) return text;
  }
  return (el.title || el.placeholder || "").trim();
}

const CONTROLS = new Set(["button", "input", "select", "textarea", "a"]);

/** Problems in one mounted tree, as readable strings. */
function problems(root) {
  const out = [];
  const all = elements(root);
  const ids = new Set(all.map((n) => n.id).filter(Boolean));
  for (const el of all) {
    const role = el.getAttribute("role");
    const isControl = CONTROLS.has(el.tag) || ["button", "link", "checkbox", "tab", "switch", "menuitem"].includes(role);
    if (isControl && !isHiddenFromAT(el) && !(el.tag === "input" && el.type === "hidden") && !(el.tag === "a" && !el.hasAttribute("href") && !role)) {
      if (!accessibleName(el, root)) out.push(`<${el.tag}${el.id ? ` id="${el.id}"` : ""} class="${el.className}"> has no accessible name`);
    }
    for (const attr of ["aria-labelledby", "aria-describedby", "aria-controls"]) {
      for (const id of (el.getAttribute(attr) || "").split(/\s+/).filter(Boolean)) {
        if (!ids.has(id)) out.push(`<${el.tag} class="${el.className}"> ${attr}="${id}" names no element`);
      }
    }
    if (el.tag === "table" && !elements(el).some((n) => n.tag === "th")) {
      out.push(`<table class="${el.className}"> has no header cells`);
    }
  }
  return out;
}

// #282 (from #14, keyboard interaction): anything a mouse can click must be
// reachable and usable from the keyboard. Native controls are; anything else
// needs tabindex="0", a control role and a keydown handler for Enter/Space.
const KEYBOARD_NATIVE = new Set(["button", "input", "select", "textarea", "summary"]);

function keyboardOperable(el) {
  if (KEYBOARD_NATIVE.has(el.tag)) return true;
  if (el.tag === "a" && el.hasAttribute("href")) return true;
  return el.getAttribute("tabindex") === "0" && Boolean(el.getAttribute("role")) &&
    (el.listeners.keydown || []).length > 0;
}

function keyboardProblems(root) {
  return elements(root)
    .filter((el) => (el.listeners.click || []).length > 0 && !keyboardOperable(el))
    .map((el) => `<${el.tag}${el.id ? ` id="${el.id}"` : ""} class="${el.className}"> has a click handler but no keyboard access`);
}

const checked = { controls: 0, clickable: 0 };
function assertAccessible(root, label) {
  assert.ok(elements(root).length > 0, `${label}: nothing was rendered`);
  checked.controls += elements(root).filter((n) => CONTROLS.has(n.tag)).length;
  checked.clickable += elements(root).filter((n) => (n.listeners.click || []).length > 0).length;
  assert.deepEqual(problems(root), [], label);
  assert.deepEqual(keyboardProblems(root), [], `${label} (keyboard)`);
}

// ------------------------------------------------------------- the views

const SHIP = Object.freeze({ email: "ship@station.test", name: "Ship", login: "ship" });
const refused = (code) => Object.assign(new Error(code), { code });

test("index.html: the Space page's own controls are named and its references resolve", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const root = new Element("#document");
  root.replaceChildren(...parseHtml(html));
  assertAccessible(root, "index.html");
});

test("Welcome", () => {
  const body = installDocument();
  mountWelcomeView(body, { closePage() {} });
  assertAccessible(body, "Welcome");
});

test("Available, with rows and for an account with none", () => {
  for (const account of [SHIP, { email: "nobody@vessel.test", name: "Nobody" }]) {
    const body = installDocument();
    mountAvailableView(body, account);
    assertAccessible(body, `Available (${account.email})`);
  }
});

test("Sent status: demo, Station rows, empty, and a refused read", async () => {
  const message = { observation_id: "o1", message_id: "<a@ship.test>", strongest_recorded_step: "left_postfix_queue", currently_present_in_postfix: false };
  const account = { ...SHIP, login: "ship" };
  const answer = (messages) => async () => ({ accountSent: async (id) => ({ account_id: id, binding_source: "b", messages, note: "n" }) });
  const cases = {
    demo: undefined,
    station: answer([message]),
    empty: answer([]),
    refused: async () => ({ accountGrants: async () => [], accountSent: async () => { throw refused("forbidden"); } })
  };
  for (const [name, getClient] of Object.entries(cases)) {
    const body = installDocument();
    if (getClient) await mountSentStationView(body, account, { getClient });
    else await mountSentStatusView(body, account);
    await settle();
    assertAccessible(body, `Sent status (${name})`);
  }
});

test("Available from the Station: waiting mail, none, and the sign-in form", async () => {
  const item = { fingerprint: "1".repeat(32), sender: "joe@example.test", message_bytes: 10, attachment_bytes: [], state: "notice_received",
    rule: null, waiting: null, bytes_received: null, total_bytes: null };
  const answer = (items) => ({ accountApprovals: async (id) => ({ account_id: id, items }) });
  for (const [name, client] of Object.entries({ rows: answer([item]), empty: answer([]),
    refused: { accountGrants: async () => [], accountApprovals: async () => { throw refused("forbidden"); } } })) {
    const body = installDocument();
    await mountAvailableStationView(body, { ...SHIP, login: "ship" }, { getClient: async () => client, later: () => null });
    assertAccessible(body, `Available from the Station (${name})`);
  }
});

test("Dashboard: preview, no Station client, and a Station that does not answer", async () => {
  const unreachable = () => ({ link: async () => { throw refused("connection_failed"); } });
  for (const [name, statusClient] of [["no client", () => null], ["unreachable", unreachable]]) {
    const body = installDocument();
    await mountDashboardView(body, () => true, { statusClient });
    await settle();
    assertAccessible(body, `Dashboard (${name})`);
  }
});

test("Watch: no Station client and a Station that does not answer", async () => {
  const unreachable = () => ({ link: async () => { throw refused("connection_failed"); }, linkAttempts: async () => { throw refused("connection_failed"); } });
  for (const [name, statusClient] of [["no client", () => null], ["unreachable", unreachable]]) {
    const body = installDocument();
    await mountWatchView(body, () => true, { statusClient });
    await settle();
    assertAccessible(body, `Watch (${name})`);
  }
});

test("Station page", async () => {
  const body = installDocument();
  mountStationView(body, { statusClient: () => null });
  await settle();
  assertAccessible(body, "Station page");
});

test("Station preview: every screen", () => {
  for (const screen of STATION_PREVIEW_SCREENS) {
    const body = installDocument();
    mountStationPreview(body, { screen: screen.id ?? screen });
    assertAccessible(body, `Station preview (${screen.id ?? screen})`);
  }
});

test("Station pairing: not paired, and paired", async () => {
  const base = {
    prepare: () => ({}),
    requestHostPermission: async () => true,
    pair: async () => null,
    forget: async () => {}
  };
  const record = { stationId: "station-lab-1", origin: "https://192.168.4.1:8443", label: "Chart table laptop",
    deviceId: "dev-42", caSha256: "ab".repeat(32), pairedAtUnix: 1765000000 };
  const paired = async () => ({ record, client: {}, problem: null });
  for (const [name, restore] of [["not paired", async () => null], ["paired", paired]]) {
    const body = installDocument();
    await mountStationPairing(body, { service: { ...base, restore }, onClient() {} });
    await settle();
    assertAccessible(body, `Station pairing (${name})`);
  }
});

test("Notification settings", async () => {
  const body = installDocument();
  await mountNotificationSettingsView(body, { load: async () => ({}), set: async () => {} });
  await settle();
  assertAccessible(body, "Notification settings");
});

test("Preview shell", () => {
  const body = installDocument();
  const screens = [
    { id: "a", title: "Screen A", mount: (c) => { c.textContent = "A"; } },
    { id: "b", title: "Screen B", mount: (c) => { c.textContent = "B"; } }
  ];
  mountPreviewShell(body, { screens, hash: "#a" });
  assertAccessible(body, "Preview shell");
});

test("the checker itself catches an unnamed button, a dangling aria reference and a headerless table", () => {
  const root = new Element("main");
  const button = new Element("button");
  const icon = new Element("button");
  icon.setAttribute("aria-label", "Close");
  const ref = new Element("div");
  ref.setAttribute("aria-describedby", "missing");
  const table = new Element("table");
  table.appendChild(new Element("tr")).appendChild(new Element("td")).textContent = "x";
  const label = new Element("label");
  label.textContent = "Name ";
  const wrapped = label.appendChild(new Element("input"));
  root.append(button, icon, ref, table, label);
  assert.equal(accessibleName(wrapped, root), "Name");
  assert.equal(problems(root).length, 3, problems(root).join("\n"));
});

test("the views above put real controls through the check", () => {
  // Welcome, Available, pairing, the Station page and the preview shell all
  // have buttons, inputs or links: a count of zero would mean the fake DOM
  // lost them and the checks above proved nothing.
  assert.ok(checked.controls >= 20, `only ${checked.controls} controls were checked`);
});

test("#282: the keyboard check catches a clickable div and accepts a focusable control-role element with keys", () => {
  const root = new Element("main");
  const div = root.appendChild(new Element("div"));
  div.addEventListener("click", () => {});
  const tile = root.appendChild(new Element("div"));
  tile.setAttribute("role", "button");
  tile.setAttribute("tabindex", "0");
  tile.addEventListener("click", () => {});
  tile.addEventListener("keydown", () => {});
  const noKeys = root.appendChild(new Element("span"));
  noKeys.setAttribute("role", "button");
  noKeys.setAttribute("tabindex", "0");
  noKeys.addEventListener("click", () => {});
  const link = root.appendChild(new Element("a"));
  link.href = "#x";
  link.addEventListener("click", () => {});
  assert.equal(keyboardProblems(root).length, 2, keyboardProblems(root).join("\n"));
});

test("#282: the views above put real click handlers through the keyboard check", () => {
  assert.ok(checked.clickable >= 15, `only ${checked.clickable} clickable elements were checked`);
});

