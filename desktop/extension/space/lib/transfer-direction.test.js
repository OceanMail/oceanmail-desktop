// DT-10: every active transfer shows an arrow plus OUTGOING, INCOMING or
// RECEIVING, and the direction survives with colour removed.
import test from "node:test";
import assert from "node:assert/strict";
import { TRANSFER_DIRECTIONS, transferDirection, directionText, directionHtml, directionNode } from "./transfer-direction.js";

// Strips every tag and attribute (and so every class and style): what is
// left is what a reader gets with colour and styling removed.
const plain = (html) => html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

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

test("with colour removed the markup still reads arrow plus word", () => {
  assert.equal(plain(directionHtml("outgoing")), "↑ OUTGOING");
  assert.equal(plain(directionHtml("incoming")), "↓ INCOMING");
  assert.equal(plain(directionHtml("receiving")), "⇣ RECEIVING");
  assert.equal(plain(directionHtml("nope")), "Direction not reported");
  // No inline colour, and the arrow is hidden from screen readers so the
  // word is what is read.
  for (const id of Object.keys(TRANSFER_DIRECTIONS)) {
    const html = directionHtml(id);
    assert.doesNotMatch(html, /style=|color/i);
    assert.match(html, /<span class="transfer-arrow" aria-hidden="true">/);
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
