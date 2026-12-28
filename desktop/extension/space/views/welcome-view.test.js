import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountWelcomeView } from "./welcome-view.js";
import { elementRefusingMarkup, elements, installDocument, textParts } from "./test-support/fake-dom.js";

// STATIC / UNIT: the shared fake DOM (test-support/fake-dom.js, #288)
// checks what the first-run page says and that its button closes the page.
// Not layout or Thunderbird behaviour. Writing innerHTML throws in this fake,
// so a page that went back to markup would fail every test.
const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

const Element = elementRefusingMarkup("the welcome page must not write innerHTML");

function all(node) { return [node, ...elements(node)]; }
function text(node) { return textParts(node).join("\n"); }

function mount(options) {
  installDocument(Element);
  const root = new Element("div");
  mountWelcomeView(root, options);
  return root;
}

test("welcome page names the three places and the safety limit", () => {
  const root = mount();
  const headings = all(root).filter((n) => n.tag === "h2").map((n) => n.textContent);
  assert.deepEqual(headings, ["Mail", "Station", "Safety"]);
  assert.doesNotMatch(text(root), /Emergency/, "no Emergency button to point at (#340)");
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

test("the start button closes the welcome page", async () => {
  let closed = 0;
  const root = mount({ closePage: () => { closed++; } });
  const button = all(root).find((n) => n.tag === "button");
  assert.equal(button.textContent, "Start using OceanMail");
  await button.fire("click");
  assert.equal(closed, 1);
});

test("nothing is rendered as markup", () => {
  // mount() uses a fake whose innerHTML setter throws; check that it does,
  // so this test cannot pass on a fake that quietly accepts markup.
  installDocument(Element);
  assert.throws(() => { new Element("div").innerHTML = "<b>x</b>"; }, /must not write innerHTML/);
  const root = mount();
  assert.ok(elements(root).length > 0);
});
