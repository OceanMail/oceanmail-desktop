import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountAvailableView } from "./available-view.js";

const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

// Minimal DOM test double exercises the real view/event handlers. It verifies
// control state, not Thunderbird layout, focus, screenshots or live product QA.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.style = {};
    this.attributes = {};
    this.listeners = {};
    this.textContent = "";
    this.nodes = new Map();
    this.dataset = {};
  }
  appendChild(child) { this.children.push(child); }
  replaceChildren(...children) { this.children = children; }
  focus() { globalThis.document.activeElement = this; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  set innerHTML(value) {
    this.html = value;
    this.nodes = new Map([...value.matchAll(/id="([^"]+)"/g)].map((match) => ["#" + match[1], new Element("div")]));
  }
  get innerHTML() { return this.html ?? this.textContent; }
  querySelector(selector) { return this.nodes.get(selector); }
}
function descendants(element) {
  return element.children.flatMap((child) => [child, ...descendants(child)]);
}

test("holding a message disables its attachment picker and resume reenables it without selection", () => {
  globalThis.document = { createElement: (tag) => new Element(tag) };
  const container = new Element("main");
  const { planner } = mountAvailableView(container, { email: "ship@station.test", name: "Ship" });
  const item = planner.getRows().find((row) => row.attachment && row.eligible);
  assert.ok(item, "fixture requires eligible attachment work");
  const row = () => container.querySelector("#available-tbody").children.find((candidate) =>
    descendants(candidate).some((node) => node.tag === "select" &&
      node.attributes["aria-label"] === `Attachment representation for "${item.subject}"`));
  const picker = () => descendants(row()).find((node) => node.tag === "select");
  const holdButton = () => descendants(row()).find((node) => node.tag === "button" && ["Hold", "Resume"].includes(node.textContent));
  assert.equal(picker().disabled, false);
  holdButton().listeners.click();
  assert.equal(planner.getRowView(item.id).held, true);
  assert.equal(picker().disabled, true);
  assert.equal(picker().children[0].selected, true);
  holdButton().listeners.click();
  assert.equal(planner.getRowView(item.id).held, false);
  assert.equal(picker().disabled, false);
  assert.equal(planner.getRowView(item.id).attachmentRepresentationId, null);
});

function mount(email = "ship@station.test", name = "Ship") {
  globalThis.document = { createElement: (tag) => new Element(tag), activeElement: null };
  const container = new Element("main");
  const view = mountAvailableView(container, { email, name });
  const tbody = () => container.querySelector("#available-tbody");
  const rowFor = (subject) => tbody().children.find((tr) =>
    descendants(tr).some((node) => node.attributes["aria-label"] === `Select "${subject}" for retrieval`));
  const checkbox = (subject) => descendants(rowFor(subject)).find((node) => node.type === "checkbox");
  const text = (id) => container.querySelector(id).textContent;
  return { container, ...view, tbody, rowFor, checkbox, text };
}

test("DT-03: each row shows only sender, subject, bytes and ≈ time as message metadata", () => {
  const { container, planner, tbody } = mount();
  const headers = [...container.html.matchAll(/<th>([^<]*)<\/th>/g)].map((match) => match[1]);
  assert.deepEqual(headers, ["Order", "Sender", "Subject", "Bytes", "Time", "Attachment", "Status / action"]);
  assert.doesNotMatch(container.html, /Important|Freshness|<th>Body<\/th>/);
  const first = planner.getRows()[0];
  const cells = tbody().children[0].children;
  // select, order, sender, subject, bytes, time, attachment, status
  assert.equal(cells.length, 8);
  assert.equal(cells[2].textContent, first.sender);
  assert.ok(cells[3].textContent.startsWith(first.subject));
  assert.equal(cells[4].textContent, "420 B");
  assert.equal(cells[5].textContent, "≈ 2 sec");
});

test("DT-03: ticking and clearing rows recalculates selected count, bytes and ≈ time at once", () => {
  const { checkbox, text, container } = mount();
  assert.equal(text("#agg-count"), "0 of 4");
  assert.equal(text("#agg-selected-bytes"), "0 B");
  assert.equal(text("#agg-announce"), "", "nothing is announced on first render");

  checkbox("Clearance").listeners.change();
  assert.equal(text("#agg-count"), "1 of 4");
  assert.equal(text("#agg-selected-bytes"), "420 B");
  assert.equal(text("#agg-time"), "≈ 2 sec");

  checkbox("Arrival").listeners.change();
  assert.equal(text("#agg-count"), "2 of 4");
  assert.equal(text("#agg-selected-bytes"), "2.2 KB");
  assert.equal(text("#agg-time"), "≈ 7 sec");
  assert.equal(text("#agg-announce"), "2 selected, 2.2 KB, ≈ 7 sec");
  assert.match(container.html, /role="status" aria-live="polite" id="agg-announce"/);

  checkbox("Clearance").listeners.change();
  assert.equal(text("#agg-count"), "1 of 4");
  assert.equal(text("#agg-selected-bytes"), "1.8 KB");
  assert.equal(text("#agg-time"), "≈ 5 sec");
  assert.equal(text("#agg-announce"), "1 selected, 1.8 KB, ≈ 5 sec");
});

test("DT-03: no budget or credit figures are shown or enforced while the Station reports none (Q7)", () => {
  const { container, planner, rowFor, text } = mount();
  assert.doesNotMatch(container.html, /budget remaining|Credit needed|agg-remaining|agg-credit|agg-approv/i);
  assert.equal(planner.aggregate().budgetKnown, false);
  // 96 KB is far past the Ship fixture's old 42 KB + 20 KB credit; with no
  // budget source it is a plan, not a refusal against an unseen figure.
  const picker = descendants(rowFor("Engine information")).find((node) => node.tag === "select");
  picker.value = "full";
  picker.listeners.change();
  assert.equal(planner.getRowView("fx-avail-ship-4").attachmentRepresentationId, "full");
  assert.equal(text("#agg-selected-bytes"), "96 KB");
  assert.equal(text("#agg-time"), "≈ 4 min");
  const options = picker.children.map((option) => option.textContent);
  assert.ok(options.slice(1).every((label) => label.includes("≈ ")), "representation times carry ≈");
});

test("DT-03: rebuilding rows after a change keeps keyboard focus on the same control", () => {
  const { checkbox, rowFor } = mount();
  checkbox("Arrival").focus();
  checkbox("Arrival").listeners.change();
  assert.equal(globalThis.document.activeElement, checkbox("Arrival"), "focus is on the rebuilt checkbox");

  checkbox("Clearance").listeners.change(); // Arrival 1, Clearance 2
  const moveUp = () => descendants(rowFor("Clearance")).find((node) =>
    node.attributes["aria-label"] === `Move "Clearance" earlier in retrieval order`);
  moveUp().focus();
  moveUp().listeners.click();
  // Clearance is now first, so Move up is disabled: focus falls back to its checkbox.
  assert.equal(moveUp().disabled, true);
  assert.equal(globalThis.document.activeElement, checkbox("Clearance"));
});
