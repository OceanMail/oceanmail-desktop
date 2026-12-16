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
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  focus() { globalThis.document.activeElement = this; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  // Only "#id" selectors, matched against ids set with setAttribute.
  querySelector(selector) {
    return descendants(this).find((node) => "#" + node.attributes?.id === selector);
  }
}
function descendants(element) {
  return (element.children ?? []).flatMap((child) => [child, ...descendants(child)]);
}
// Text a reader would get: every node's own text, in document order.
function allText(element) {
  return descendants(element).map((node) => node.textContent).join("\n");
}
function fakeDocument() {
  return {
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    activeElement: null
  };
}

test("holding a message disables its attachment picker and resume reenables it without selection", () => {
  globalThis.document = fakeDocument();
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
  globalThis.document = fakeDocument();
  const container = new Element("main");
  const view = mountAvailableView(container, { email, name });
  const tbody = () => container.querySelector("#available-tbody");
  const rowFor = (subject) => tbody().children.find((tr) =>
    descendants(tr).some((node) => node.attributes?.["aria-label"] === `Select "${subject}" for retrieval`));
  const checkbox = (subject) => descendants(rowFor(subject)).find((node) => node.type === "checkbox");
  const text = (id) => container.querySelector(id).textContent;
  return { container, ...view, tbody, rowFor, checkbox, text };
}

test("DT-03: each row shows only sender, subject, bytes and ≈ time as message metadata", () => {
  const { container, planner, tbody } = mount();
  const headers = descendants(container).filter((node) => node.tag === "th").map((th) => th.textContent).filter(Boolean);
  assert.deepEqual(headers, ["Transfer order", "Sender", "Subject", "Bytes", "Time", "Attachment", "Status / action"]);
  assert.doesNotMatch(allText(container), /Important|Freshness/);
  assert.ok(!headers.includes("Body"));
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
  assert.equal(text("#agg-announce"), '2 selected, 2.2 KB, ≈ 7 sec. "Arrival" is number 2 of 2 in the transfer order.');
  const announce = container.querySelector("#agg-announce");
  assert.equal(announce.attributes.role, "status");
  assert.equal(announce.attributes["aria-live"], "polite");

  checkbox("Clearance").listeners.change();
  assert.equal(text("#agg-count"), "1 of 4");
  assert.equal(text("#agg-selected-bytes"), "1.8 KB");
  assert.equal(text("#agg-time"), "≈ 5 sec");
  assert.equal(text("#agg-announce"), '1 selected, 1.8 KB, ≈ 5 sec. "Clearance" left the transfer order; the rest are renumbered 1 to 1.');
});

test("DT-03: no budget or credit figures are shown or enforced while the Station reports none (Q7)", () => {
  const { container, planner, rowFor, text } = mount();
  assert.doesNotMatch(allText(container), /budget remaining|Credit needed/i);
  const ids = descendants(container).map((node) => node.attributes?.id).filter(Boolean);
  assert.ok(!ids.some((id) => /agg-remaining|agg-credit|agg-approv/.test(id)));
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
    node.attributes["aria-label"] === `Move "Clearance" earlier in transfer order`);
  moveUp().focus();
  moveUp().listeners.click();
  // Clearance is now first, so Move up is disabled: focus falls back to its checkbox.
  assert.equal(moveUp().disabled, true);
  assert.equal(globalThis.document.activeElement, checkbox("Clearance"));
});

function orderBadges(tbody) {
  return tbody().children
    .map((tr) => descendants(tr).find((node) => node.className === "row-order-num"))
    .map((badge) => badge ? badge.textContent : null);
}

test("DT-04: each selected row shows its transfer-order number with a spoken label, in tick order", () => {
  const { checkbox, tbody, rowFor } = mount();
  assert.deepEqual(orderBadges(tbody), [null, null, null, null]);
  checkbox("Engine information").listeners.change();
  checkbox("Clearance").listeners.change();
  checkbox("Arrival").listeners.change();
  // Rows stay in list order; the numbers follow the order they were ticked.
  assert.deepEqual(orderBadges(tbody), ["2", "3", null, "1"]);
  const badge = descendants(rowFor("Arrival")).find((node) => node.className === "row-order-num");
  assert.equal(badge.attributes["aria-label"], "Number 3 of 3 in transfer order");
});

test("DT-04: clearing a selected row renumbers the rest and is announced", () => {
  const { checkbox, tbody, text } = mount();
  checkbox("Clearance").listeners.change();
  checkbox("Arrival").listeners.change();
  checkbox("Engine information").listeners.change();
  checkbox("Clearance").listeners.change(); // clear number 1
  assert.deepEqual(orderBadges(tbody), [null, "1", null, "2"]);
  assert.match(text("#agg-announce"), /"Clearance" left the transfer order; the rest are renumbered 1 to 2\./);
  checkbox("Clearance").listeners.change(); // reselecting joins the end
  assert.deepEqual(orderBadges(tbody), ["3", "1", null, "2"]);
});

test("DT-04: reordering with Move up announces the new place but not unchanged totals (#147 N2)", () => {
  const { checkbox, rowFor, text, tbody } = mount();
  checkbox("Clearance").listeners.change();
  checkbox("Arrival").listeners.change();
  const moveUp = descendants(rowFor("Arrival")).find((node) =>
    node.attributes["aria-label"] === 'Move "Arrival" earlier in transfer order');
  moveUp.listeners.click();
  assert.deepEqual(orderBadges(tbody), ["2", "1", null, null]);
  assert.equal(text("#agg-announce"), '"Arrival" is number 1 of 2 in the transfer order.');
});

test("DT-04: no drag-and-drop reordering is offered", () => {
  const { container, tbody } = mount();
  for (const node of descendants(container)) {
    assert.equal(node.attributes?.draggable, undefined);
    assert.equal(node.listeners?.dragstart, undefined);
    assert.equal(node.listeners?.drop, undefined);
  }
});

test("#147 N1: an empty plan shows no time estimate and says nothing is selected", () => {
  const { checkbox, text } = mount();
  assert.equal(text("#agg-time"), "—");
  checkbox("Clearance").listeners.change();
  assert.equal(text("#agg-time"), "≈ 2 sec");
  checkbox("Clearance").listeners.change();
  assert.equal(text("#agg-time"), "—");
  assert.equal(text("#agg-selected-bytes"), "0 B");
  assert.equal(text("#agg-announce"), 'Nothing selected. "Clearance" left the transfer order.');
});

test("#112: the view writes no markup, and account text stays text", () => {
  const name = '<img src=x onerror="alert(1)">';
  const email = "ship@station.test";
  const { container, checkbox } = mount(email, name);
  checkbox("Clearance").listeners.change();
  for (const node of [container, ...descendants(container)]) {
    assert.equal(Object.getOwnPropertyDescriptor(node, "innerHTML"), undefined);
    assert.equal(node.html, undefined);
    assert.notEqual(node.tag, "img");
    assert.notEqual(node.tag, "script");
  }
  const heading = descendants(container).find((node) => node.tag === "h1");
  assert.equal(heading.textContent, `Available — ${name}`);
  const strong = descendants(container).find((node) => node.tag === "strong");
  assert.equal(strong.textContent, email);
});

test("#112: the frame is in order and the source has no markup sinks", async () => {
  const { container } = mount();
  assert.deepEqual(container.children.map((node) => node.tag), ["h1", "p", "div", "div", "table"]);
  assert.equal(container.querySelector("#available-tbody").tag, "tbody");
  assert.equal(container.querySelector("#order-note").className, "gap-note");
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./available-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

// --- #9: two-account isolation and remount ----------------------------------
// Each mount builds its own planner from that account's own fixture rows and
// writes only into its own frame. These tests pin, in the DOM double, what a
// live run checks by hand: switching accounts in one container, two accounts
// side by side, a stale handler from a replaced view, and a remount. They do
// not replace live Thunderbird evidence (see docs/AVAILABLE_PLANNER_HARDENING.md).
const SHIP_A = { email: "ship@station.test", name: "Ship" };
const BOB_A = { email: "bob@station.test", name: "Bob" };
const subjectsIn = (container) => container.querySelector("#available-tbody").children
  .map((tr) => descendants(tr).find((node) => node.type === "checkbox")?.attributes["aria-label"])
  .filter(Boolean)
  .map((label) => label.replace(/^Select "/, "").replace(/" for retrieval$/, ""));
const checkboxIn = (container, subject) => descendants(container).find((node) =>
  node.type === "checkbox" && node.attributes["aria-label"] === `Select "${subject}" for retrieval`);
const shipSubjects = ["Clearance", "Arrival", "Photos from the anchorage", "Engine information"];

test("#9: switching one container from Ship to Bob shows only Bob's rows and an empty plan", () => {
  globalThis.document = fakeDocument();
  const container = new Element("main");
  mountAvailableView(container, SHIP_A);
  assert.deepEqual(subjectsIn(container), shipSubjects);
  checkboxIn(container, "Clearance").listeners.change();
  assert.equal(container.querySelector("#agg-count").textContent, "1 of 4");

  const bob = mountAvailableView(container, BOB_A);
  // Exactly Bob's selectable rows (each one has a checkbox), in Bob's order:
  // a missing, extra or reordered row fails.
  const bobSubjects = bob.planner.getRows().filter((row) => row.eligible && !row.held).map((row) => row.subject);
  assert.ok(bobSubjects.length > 0, "Bob's fixture has selectable rows");
  assert.deepEqual(subjectsIn(container), bobSubjects);
  for (const subject of shipSubjects) {
    assert.doesNotMatch(allText(container), new RegExp(subject), `Ship's "${subject}" is gone`);
  }
  assert.match(allText(container), /bob@station\.test/);
  assert.doesNotMatch(allText(container), /ship@station\.test/);
  assert.equal(bob.planner.getOrderedSelection().length, 0, "Bob starts with nothing selected");
  assert.match(container.querySelector("#agg-count").textContent, /^0 of /);
  assert.equal(descendants(container).filter((node) => node.tag === "table").length, 1);
});

test("#9: two accounts side by side never share a selection", () => {
  globalThis.document = fakeDocument();
  const shipBox = new Element("main");
  const bobBox = new Element("main");
  const ship = mountAvailableView(shipBox, SHIP_A);
  const bob = mountAvailableView(bobBox, BOB_A);
  assert.notEqual(ship.planner, bob.planner);
  checkboxIn(shipBox, "Clearance").listeners.change();
  checkboxIn(shipBox, "Arrival").listeners.change();
  assert.deepEqual(bob.planner.getOrderedSelection(), []);
  assert.match(bobBox.querySelector("#agg-count").textContent, /^0 of /);
  const bobFirst = bob.planner.getRows().find((row) => row.eligible);
  checkboxIn(bobBox, bobFirst.subject).listeners.change();
  assert.equal(ship.planner.getOrderedSelection().length, 2);
  assert.equal(shipBox.querySelector("#agg-count").textContent, "2 of 4");
});

test("#9: a handler left on the replaced view changes nothing on the new one", () => {
  globalThis.document = fakeDocument();
  const container = new Element("main");
  const ship = mountAvailableView(container, SHIP_A);
  const staleCheckbox = checkboxIn(container, "Clearance");
  const staleHold = descendants(container).find((node) => node.tag === "button" && node.textContent === "Hold");
  const bob = mountAvailableView(container, BOB_A);
  const before = allText(container);

  const clearance = ship.planner.getRows().find((row) => row.subject === "Clearance");
  const shipHeld = () => ship.planner.getRows().filter((row) => ship.planner.getRowView(row.id).held).length;
  const assertNewViewUntouched = (what) => {
    assert.equal(allText(container), before, `${what}: the new view's text is unchanged`);
    assert.deepEqual(bob.planner.getOrderedSelection(), [], `${what}: Bob's plan is still empty`);
    assert.match(container.querySelector("#agg-count").textContent, /^0 of /, what);
    assert.equal(container.querySelector("#agg-announce").textContent, "", what);
  };

  // The stale checkbox reaches only Ship's own, replaced planner.
  assert.deepEqual(ship.planner.getOrderedSelection(), []);
  staleCheckbox.listeners.change();
  assert.deepEqual(ship.planner.getOrderedSelection(), [clearance.id], "the stale checkbox selected Clearance in Ship's planner");
  assertNewViewUntouched("stale checkbox");

  // The stale Hold button reaches only Ship's own, replaced planner.
  assert.equal(shipHeld(), 0);
  staleHold.listeners.click();
  assert.equal(shipHeld(), 1, "the stale Hold held one row in Ship's planner");
  assertNewViewUntouched("stale Hold");
});

test("#9: remounting an account starts a fresh in-memory plan; nothing carries over", () => {
  globalThis.document = fakeDocument();
  const container = new Element("main");
  mountAvailableView(container, SHIP_A);
  checkboxIn(container, "Clearance").listeners.change();
  mountAvailableView(container, BOB_A);
  const again = mountAvailableView(container, SHIP_A);
  assert.deepEqual(again.planner.getOrderedSelection(), []);
  assert.equal(container.querySelector("#agg-count").textContent, "0 of 4");
  assert.equal(checkboxIn(container, "Clearance").checked, false);
});

test("#9: an account with no fixture set of its own gets neither Ship's nor Bob's rows", () => {
  globalThis.document = fakeDocument();
  const container = new Element("main");
  const other = mountAvailableView(container, { email: "crew@vessel.test", name: "Crew" });
  const bobRows = mountAvailableView(new Element("main"), BOB_A).planner.getRows().map((row) => row.subject);
  for (const subject of [...shipSubjects, ...bobRows]) {
    assert.equal(other.planner.getRows().some((row) => row.subject === subject), false, subject);
  }
});

test("#9: the view adds listeners only to the controls it creates", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./available-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\b(document|window|globalThis|container)\s*\.\s*addEventListener/);
  assert.doesNotMatch(src, /\bcontainer\s*\.\s*querySelector/, "renders through its own frame, not by looking up the container");
  assert.doesNotMatch(src, /setInterval|setTimeout/);
});
