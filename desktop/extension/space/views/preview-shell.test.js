import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BUILT_IN_SCREENS,
  SAMPLE_ACCOUNT,
  SOURCES,
  loadStationPreviewScreens,
  mountPreviewShell,
  orderScreens,
  screenForHash
} from "./preview-shell.js";

// STATIC / UNIT: a minimal DOM double checks the shell's structure,
// accessibility attributes, navigation and the guarded Station import. No
// layout, no Thunderbird behaviour, no real Station.
const originalDocument = globalThis.document;
let focused = null;

class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.textContent = "";
    this.className = "";
    this.id = "";
  }
  appendChild(child) { this.children.push(child); return child; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return key in this.attributes ? this.attributes[key] : null; }
  hasAttribute(key) { return key in this.attributes; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  focus() { focused = this; }
  querySelector(selector) {
    const tags = selector.split(",").map((s) => s.trim());
    return all(this).slice(1).find((n) => tags.includes(n.tag)) || null;
  }
}

beforeEach(() => {
  focused = null;
  globalThis.document = { createElement: (tag) => new Node(tag) };
});
afterEach(() => { globalThis.document = originalDocument; });

function all(node) { return [node, ...node.children.flatMap(all)]; }
function text(node) { return all(node).map((n) => n.textContent).join("\n"); }
function links(root) { return all(root).filter((n) => n.tag === "a" && n.className === "preview-nav-link"); }
function link(root, title) { return links(root).find((n) => n.textContent === title); }
function current(root) { return links(root).filter((n) => n.attributes["aria-current"] === "page").map((n) => n.textContent); }
function content(root) { return all(root).find((n) => n.className === "preview-screen-content"); }
const click = (node) => node.listeners.click({ preventDefault() {} });
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeScreen(id, group = "G", extra = {}) {
  return {
    id,
    group,
    title: `Title ${id}`,
    source: "sample",
    mount: (container) => {
      const h = document.createElement("h1");
      h.textContent = `Screen ${id}`;
      container.replaceChildren(h);
    },
    ...extra
  };
}

test("nav is a labelled landmark with one grouped list per group", async () => {
  const root = new Node("div");
  const shell = mountPreviewShell(root, { screens: [fakeScreen("a", "Mail"), fakeScreen("b", "Mail"), fakeScreen("c", "Station")] });
  await shell.ready;
  const nav = all(root).find((n) => n.tag === "nav");
  assert.equal(nav.attributes["aria-label"], "Preview screens");
  const lists = all(nav).filter((n) => n.tag === "ul");
  assert.equal(lists.length, 2);
  for (const list of lists) {
    const heading = all(nav).find((n) => n.tag === "h2" && n.id === list.attributes["aria-labelledby"]);
    assert.ok(heading, "each list is labelled by its group heading");
  }
  assert.deepEqual(links(root).map((n) => n.attributes.href), ["#a", "#b", "#c"]);
});

test("first screen is shown when the hash names none; aria-current marks it", async () => {
  const root = new Node("div");
  const shell = mountPreviewShell(root, { screens: [fakeScreen("a"), fakeScreen("b")], hash: "#nope" });
  await shell.ready;
  assert.equal(shell.current(), "a");
  assert.deepEqual(current(root), ["Title a"]);
  assert.match(text(content(root)), /Screen a/);
});

test("hash picks the initial screen", async () => {
  const root = new Node("div");
  const shell = mountPreviewShell(root, { screens: [fakeScreen("a"), fakeScreen("b")], hash: "#b" });
  await shell.ready;
  assert.equal(shell.current(), "b");
  assert.deepEqual(current(root), ["Title b"]);
});

test("clicking a link shows the screen, reports it and moves focus to its heading", async () => {
  const root = new Node("div");
  const seen = [];
  const shell = mountPreviewShell(root, { screens: [fakeScreen("a"), fakeScreen("b")], onNavigate: (id) => seen.push(id) });
  await shell.ready;
  click(link(root, "Title b"));
  await settle();
  assert.deepEqual(seen, ["b"]);
  assert.deepEqual(current(root), ["Title b"]);
  assert.match(text(content(root)), /Screen b/);
  assert.equal(focused.tag, "h1");
  assert.equal(focused.textContent, "Screen b");
  assert.equal(focused.attributes.tabindex, "-1");
});

test("a screen with no h1 gets the screen title as its heading, and focus goes there", async () => {
  const root = new Node("div");
  const plain = fakeScreen("p", "G", {
    mount: (c) => { const h = document.createElement("h2"); h.textContent = "Section"; c.replaceChildren(h); }
  });
  const shell = mountPreviewShell(root, { screens: [fakeScreen("a"), plain] });
  await shell.ready;
  const title = all(root).find((n) => n.className === "preview-screen-title");
  assert.equal(title.hidden, true, "hidden while the view has its own h1");
  await shell.show("p", { focus: true });
  assert.equal(title.hidden, false);
  assert.equal(title.textContent, "Title p");
  assert.equal(focused, title);
  assert.equal(all(root).find((n) => n.id === "preview-screen").attributes["aria-label"], "Title p");
});

test("skip link targets the screen region", async () => {
  const root = new Node("div");
  const shell = mountPreviewShell(root, { screens: [fakeScreen("a")] });
  await shell.ready;
  const skip = all(root).find((n) => n.className === "preview-skip");
  assert.equal(skip.attributes.href, "#preview-screen");
  click(skip);
  assert.equal(focused.textContent, "Screen a");
});

test("every screen states its data source before the view", async () => {
  const root = new Node("div");
  const shell = mountPreviewShell(root, { screens: [fakeScreen("a")] });
  await shell.ready;
  const meta = all(root).find((n) => n.className === "preview-screen-meta");
  assert.match(text(meta), /Sample data/);
  assert.match(text(meta), /invented/);
});

test("a screen that throws shows an honest error, and other screens still work", async () => {
  const root = new Node("div");
  const broken = fakeScreen("x", "G", { mount: () => { throw new Error("boom"); } });
  const shell = mountPreviewShell(root, { screens: [broken, fakeScreen("a")] });
  await shell.ready;
  assert.match(text(content(root)), /could not be shown: boom/);
  await shell.show("a");
  assert.match(text(content(root)), /Screen a/);
});

test("a slow earlier mount cannot overwrite the screen shown after it", async () => {
  const root = new Node("div");
  let release;
  const slow = fakeScreen("slow", "G", {
    mount: async (c, { isCurrent }) => {
      await new Promise((r) => { release = r; });
      assert.equal(isCurrent(), false);
      const h = document.createElement("h1");
      h.textContent = "late";
      c.replaceChildren(h);
    }
  });
  const shell = mountPreviewShell(root, { screens: [slow, fakeScreen("a")] });
  await shell.show("a");
  release();
  await settle();
  assert.match(text(content(root)), /Screen a/);
  assert.doesNotMatch(text(root), /late/);
});

test("guarded import: a missing module yields one 'not in this build' screen", async () => {
  const result = await loadStationPreviewScreens(() => Promise.reject(new Error("Failed to fetch dynamically imported module")));
  assert.equal(result.status, "missing");
  assert.equal(result.screens.length, 1);
  assert.equal(result.screens[0].source, "missing");
  const root = new Node("div");
  result.screens[0].mount(root);
  assert.match(text(root), /not in this build yet/);
});

test("guarded import: a module without usable screens counts as missing", async () => {
  for (const mod of [{}, { STATION_PREVIEW_SCREENS: [] }, { STATION_PREVIEW_SCREENS: [{ id: "a" }] }]) {
    const result = await loadStationPreviewScreens(async () => mod);
    assert.equal(result.status, "missing");
  }
});

test("guarded import: exported screens are prefixed, grouped and given fresh sample data", async () => {
  const calls = [];
  let n = 0;
  const mod = {
    STATION_PREVIEW_SCREENS: [
      { id: "link", title: "Link and radio", mount: (c, opts) => calls.push(["link", opts]) },
      { id: "evidence", title: "Evidence trail", mount: (c, opts) => calls.push(["evidence", opts]) }
    ],
    sampleData: () => ({ copy: ++n })
  };
  const result = await loadStationPreviewScreens(async () => mod);
  assert.equal(result.status, "loaded");
  assert.deepEqual(result.screens.map((s) => [s.id, s.group, s.title, s.source]), [
    ["station-link", "Station", "Link and radio", "sample"],
    ["station-evidence", "Station", "Evidence trail", "sample"]
  ]);
  result.screens[0].mount(new Node("div"));
  result.screens[0].mount(new Node("div"));
  assert.deepEqual(calls.map(([, o]) => o.data.copy), [1, 2]);
});

test("orderScreens puts Station screens right after the Dashboard", () => {
  const ids = orderScreens(BUILT_IN_SCREENS, [{ id: "station-link" }, { id: "station-evidence" }]).map((s) => s.id);
  assert.deepEqual(ids, ["welcome", "dashboard", "station-link", "station-evidence", "available", "sent", "emergency", "settings"]);
});

test("screenForHash accepts ids with or without '#'", () => {
  const screens = [fakeScreen("a"), fakeScreen("b")];
  assert.equal(screenForHash(screens, "b").id, "b");
  assert.equal(screenForHash(screens, "#b").id, "b");
  assert.equal(screenForHash(screens, "").id, "a");
});

test("built-in screens: unique ids, known sources, sample account is not real", () => {
  const ids = BUILT_IN_SCREENS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of BUILT_IN_SCREENS) assert.ok(SOURCES[s.source], `${s.id} has a known source`);
  assert.match(SAMPLE_ACCOUNT.email, /@example\.test$/);
  assert.equal(BUILT_IN_SCREENS.find((s) => s.id === "available").source, "sample");
  assert.equal(BUILT_IN_SCREENS.find((s) => s.id === "sent").source, "sample");
  assert.equal(BUILT_IN_SCREENS.find((s) => s.id === "dashboard").source, "station");
});

test("the shell builds no markup from strings", () => {
  const src = readFileSync(new URL("./preview-shell.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
});
