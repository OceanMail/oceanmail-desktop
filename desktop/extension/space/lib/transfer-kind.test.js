// Q44 (#310, #332): the kind of a transfer is its own label, separate from
// the stage words, and never guessed.
import test from "node:test";
import assert from "node:assert/strict";
import { TRANSFER_KINDS, transferKind, kindText, kindNode } from "./transfer-kind.js";
import { directionText } from "./transfer-direction.js";

test("three kinds, each a distinct label", () => {
  assert.deepEqual(Object.values(TRANSFER_KINDS).map((k) => [k.id, k.text]), [
    ["mail", "Mail"],
    ["charts", "Charts"],
    ["update", "Software update"]
  ]);
});

test("lookup is case-insensitive; anything else is 'Kind not reported', never guessed", () => {
  assert.equal(kindText("CHARTS"), "Charts");
  for (const bad of [undefined, null, "", "weather", "receiving", "incoming", "toString", "__proto__", 1]) {
    assert.equal(kindText(bad), "Kind not reported", String(bad));
    assert.equal(transferKind(bad).id, "unknown");
  }
});

test("the kind never changes the direction words: incoming and moving reads RECEIVING for every kind", () => {
  // The direction helpers take no kind at all; this pins that a kind passed
  // alongside cannot leak into the stage rule.
  for (const kind of [...Object.keys(TRANSFER_KINDS), "nope"]) {
    assert.equal(directionText("incoming", "moving", kind), "⇣ RECEIVING", kind);
    assert.equal(directionText("incoming", "offered", kind), "↓ INCOMING", kind);
  }
});

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.textContent = ""; this.className = ""; }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(key, value) { this.attributes[key] = value; }
}

test("DOM version: one span with the label as text", () => {
  const doc = { createElement: (tag) => new Node(tag) };
  const node = kindNode("update", doc);
  assert.equal(node.tag, "span");
  assert.equal(node.className, "transfer-kind is-update");
  assert.equal(node.attributes["data-kind"], "update");
  assert.equal(node.textContent, "Software update");
  assert.equal(node.children.length, 0);
  assert.equal(kindNode("<b>x</b>", doc).textContent, "Kind not reported");
});
