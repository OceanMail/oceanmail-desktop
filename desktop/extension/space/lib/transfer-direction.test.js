// DT-10: every active transfer shows an arrow plus OUTGOING, INCOMING or
// RECEIVING, and the direction survives with colour removed.
import test from "node:test";
import assert from "node:assert/strict";
import { TRANSFER_DIRECTIONS, transferDirection, directionText, directionNode } from "./transfer-direction.js";

test("three directions, each a distinct arrow and its word", () => {
  assert.deepEqual(
    Object.values(TRANSFER_DIRECTIONS).map((d) => [d.arrow, d.text]),
    [["↑", "OUTGOING"], ["↓", "INCOMING"], ["⇣", "RECEIVING"]]
  );
  const arrows = new Set(Object.values(TRANSFER_DIRECTIONS).map((d) => d.arrow));
  assert.equal(arrows.size, 3);
});

test("lookup is case-insensitive; anything else is 'Direction not reported', never guessed", () => {
  assert.equal(transferDirection("Receiving").text, "RECEIVING");
  assert.equal(directionText("OUTGOING"), "↑ OUTGOING");
  for (const bad of [undefined, null, "", "sideways", "toString", "__proto__", 1]) {
    assert.equal(directionText(bad), "Direction not reported", String(bad));
  }
});

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.textContent = ""; this.className = ""; }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(key, value) { this.attributes[key] = value; }
}
const all = (n) => [n, ...n.children.flatMap(all)];

test("DOM version: arrow hidden from assistive technology, word visible", () => {
  const node = directionNode("incoming", { createElement: (tag) => new Node(tag) });
  const [arrow, word] = node.children;
  assert.equal(node.attributes["data-direction"], "incoming");
  assert.equal(arrow.textContent, "↓");
  assert.equal(arrow.attributes["aria-hidden"], "true");
  assert.equal(word.textContent, "INCOMING");
  assert.equal(all(node).some((n) => "style" in n.attributes), false);
});

// With every class and style ignored, a reader still gets arrow plus word.
test("DOM version: with colour removed it still reads arrow plus word", () => {
  const doc = { createElement: (tag) => new Node(tag) };
  const plain = (node) => all(node).map((n) => n.textContent).filter(Boolean).join(" ");
  assert.equal(plain(directionNode("outgoing", doc)), "↑ OUTGOING");
  assert.equal(plain(directionNode("incoming", doc)), "↓ INCOMING");
  assert.equal(plain(directionNode("receiving", doc)), "⇣ RECEIVING");
  const unknown = directionNode("nope", doc);
  assert.equal(plain(unknown), "Direction not reported");
  assert.equal(unknown.children.length, 1, "no arrow for an unknown direction");
});
