import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountWelcomeView } from "./welcome-view.js";

// STATIC / UNIT: a minimal DOM double checks what the first-run page says
// and that its button closes the page. Not layout or Thunderbird behaviour.
const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.textContent = ""; this.className = ""; }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
}

function all(node) { return [node, ...node.children.flatMap(all)]; }
function text(node) { return all(node).map((n) => n.textContent).join("\n"); }

function mount(options) {
  globalThis.document = { createElement: (tag) => new Node(tag) };
  const root = new Node("div");
  mountWelcomeView(root, options);
  return root;
}

test("welcome page names the three places and the safety limit", () => {
  const root = mount();
  const headings = all(root).filter((n) => n.tag === "h2").map((n) => n.textContent);
  assert.deepEqual(headings, ["Mail", "Station", "Emergency"]);
  assert.match(text(root), /Welcome to OceanMail/);
  assert.match(text(root), /not distress equipment/);
});

test("welcome page says this is a preview with lab accounts and sample data", () => {
  const root = mount();
  const badge = all(root).find((n) => n.className === "badge badge-fixture");
  assert.equal(badge.textContent, "Development preview");
  assert.match(text(root), /ship@station\.test/);
  assert.match(text(root), /sample data/);
  assert.match(text(root), /Thunderbird you already use on this computer is not changed/);
});

test("the start button closes the welcome page", () => {
  let closed = 0;
  const root = mount({ closePage: () => { closed++; } });
  const button = all(root).find((n) => n.tag === "button");
  assert.equal(button.textContent, "Start using OceanMail");
  button.listeners.click();
  assert.equal(closed, 1);
});

test("nothing is rendered as markup", () => {
  const root = mount();
  assert.equal(all(root).some((n) => "innerHTML" in n), false);
});
