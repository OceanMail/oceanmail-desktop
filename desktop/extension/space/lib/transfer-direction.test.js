// DT-10: every transfer shows an arrow plus OUTGOING, INCOMING or RECEIVING,
// and the direction survives with colour removed. Q44 (#310): inbound words
// follow the stage, not the kind of traffic.
import test from "node:test";
import assert from "node:assert/strict";
import { TRANSFER_DIRECTIONS, TRANSFER_STAGES, transferDirection, directionText, directionNode } from "./transfer-direction.js";

test("three directions, each a distinct arrow and its word", () => {
  assert.deepEqual(
    Object.values(TRANSFER_DIRECTIONS).map((d) => [d.arrow, d.text]),
    [["↑", "OUTGOING"], ["↓", "INCOMING"], ["⇣", "RECEIVING"]]
  );
  const arrows = new Set(Object.values(TRANSFER_DIRECTIONS).map((d) => d.arrow));
  assert.equal(arrows.size, 3);
});

test("Q44: inbound work reads INCOMING while queued or offered, RECEIVING only while bytes move", () => {
  assert.deepEqual(TRANSFER_STAGES, ["queued", "offered", "moving"]);
  assert.equal(directionText("incoming", "queued"), "↓ INCOMING");
  assert.equal(directionText("incoming", "offered"), "↓ INCOMING");
  assert.equal(directionText("incoming", "moving"), "⇣ RECEIVING");
  assert.equal(directionText("Incoming", "MOVING"), "⇣ RECEIVING");
});

test("Q44: an offered-but-not-moving item never reads RECEIVING", () => {
  for (const stage of ["offered", "queued", undefined, null, "", "paused", "toString", 1]) {
    const d = transferDirection("incoming", stage);
    assert.equal(d.text, "INCOMING", String(stage));
    assert.notEqual(d.text, "RECEIVING", String(stage));
  }
});

test("Q44: outgoing reads OUTGOING at every stage", () => {
  for (const stage of [...TRANSFER_STAGES, undefined]) {
    assert.equal(directionText("outgoing", stage), "↑ OUTGOING", String(stage));
  }
});

test("lookup is case-insensitive; anything else is 'Direction not reported', never guessed", () => {
  assert.equal(directionText("OUTGOING"), "↑ OUTGOING");
  // The kind of traffic is not a direction: "receiving" is a label, not an input.
  for (const bad of [undefined, null, "", "sideways", "receiving", "toString", "__proto__", 1]) {
    assert.equal(directionText(bad, "moving"), "Direction not reported", String(bad));
  }
});

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.textContent = ""; this.className = ""; }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(key, value) { this.attributes[key] = value; }
}
const all = (n) => [n, ...n.children.flatMap(all)];

test("DOM version: arrow hidden from assistive technology, word visible", () => {
  const node = directionNode("incoming", "queued", { createElement: (tag) => new Node(tag) });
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
  assert.equal(plain(directionNode("outgoing", "moving", doc)), "↑ OUTGOING");
  assert.equal(plain(directionNode("incoming", "offered", doc)), "↓ INCOMING");
  assert.equal(plain(directionNode("incoming", "moving", doc)), "⇣ RECEIVING");
  assert.equal(directionNode("incoming", "moving", doc).attributes["data-direction"], "receiving");
  const unknown = directionNode("nope", "moving", doc);
  assert.equal(plain(unknown), "Direction not reported");
  assert.equal(unknown.children.length, 1, "no arrow for an unknown direction");
});
