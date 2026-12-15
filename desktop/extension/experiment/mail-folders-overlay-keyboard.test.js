import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Desktop #16: the Available / Sent-details overlay by keyboard. Runs the
// real ensureOverlay/showOverlay/hideOverlay from mail-folders.js against a
// small DOM model, without loading the rest of the privileged Experiment.
// Live keyboard confirmation on the pinned build stays a lab item.
const source = readFileSync(new URL("./mail-folders.js", import.meta.url), "utf8");
function extract(name) {
  const fn = source.match(new RegExp(`function ${name}\\([^)]*\\)\\s*{[\\s\\S]*?\\n}`))?.[0];
  assert.ok(fn, `${name} function not found`);
  return fn;
}
const constants = source.match(/const PSEUDO_STYLE_ID[\s\S]*?const SENT_BANNER_ID = "[^"]+";/)[0];

class FakeElement {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = tag;
    this.children = [];
    this.parent = null;
    this.hidden = false;
    this.attrs = {};
    this.listeners = {};
    this.textContent = "";
    this._id = "";
  }
  get id() { return this._id; }
  set id(v) { this._id = v; this.ownerDocument.ids.set(v, this); }
  get isConnected() {
    let n = this;
    while (n) { if (n === this.ownerDocument.body) return true; n = n.parent; }
    return false;
  }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  after(c) { c.parent = this.parent; this.parent.children.push(c); }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this);
    this.parent = null;
    if (this.ownerDocument.ids.get(this._id) === this) this.ownerDocument.ids.delete(this._id);
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  focus() { this.ownerDocument.activeElement = this; }
  // Events bubble from the target up through its parents.
  dispatch(type, init = {}) {
    const event = { type, defaultPrevented: false, propagationStopped: false, ...init };
    event.preventDefault = () => { event.defaultPrevented = true; };
    event.stopPropagation = () => { event.propagationStopped = true; };
    for (let n = this; n && !event.propagationStopped; n = n.parent) {
      for (const fn of n.listeners[type] || []) fn(event);
    }
    return event;
  }
  click() { return this.dispatch("click"); }
}

function makeDoc() {
  const doc = { ids: new Map(), activeElement: null };
  doc.body = new FakeElement(doc, "body");
  const classes = new Set();
  doc.body.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) };
  doc.createElement = (tag) => new FakeElement(doc, tag);
  doc.createXULElement = (tag) => new FakeElement(doc, tag);
  doc.getElementById = (id) => doc.ids.get(id) || null;
  const folderTree = doc.body.appendChild(doc.createElement("ul"));
  folderTree.id = "folderTree";
  const sentButton = doc.body.appendChild(doc.createElement("button"));
  sentButton.id = "oceanmailSentBanner-button";
  const otherPane = doc.body.appendChild(doc.createElement("div"));
  otherPane.id = "threadPane";
  return { doc, folderTree, sentButton, otherPane };
}

const context = {};
runInNewContext(
  `${constants}\n${["ensureOverlay", "showOverlay", "hideOverlay"].map(extract).join("\n")}\n` +
    "this.ensureOverlay = ensureOverlay; this.showOverlay = showOverlay; this.hideOverlay = hideOverlay;" +
    "this.ids = { overlay: PSEUDO_OVERLAY_ID, close: PSEUDO_CLOSE_BUTTON_ID, browser: PSEUDO_BROWSER_ID };",
  context
);
const { showOverlay, hideOverlay, ids } = context;
const MailE10SUtils = { loadURI() {} };
const URL_SENT = "moz-extension://x/space/index.html?page=sent";

test("an explicit open moves focus to the overlay's Close button", () => {
  const { doc, sentButton } = makeDoc();
  sentButton.focus();
  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  assert.equal(doc.getElementById(ids.overlay).hidden, false);
  assert.equal(doc.activeElement, doc.getElementById(ids.close));
});

test("selecting the Available row leaves focus in the folder tree", () => {
  const { doc, folderTree } = makeDoc();
  folderTree.focus();
  showOverlay(doc, "moz-extension://x/space/index.html?page=available", MailE10SUtils);
  assert.equal(doc.getElementById(ids.overlay).hidden, false);
  assert.equal(doc.activeElement, folderTree);
});

test("Escape inside the overlay closes it and returns focus to the opener", () => {
  const { doc, sentButton } = makeDoc();
  sentButton.focus();
  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  const event = doc.getElementById(ids.browser).dispatch("keydown", { key: "Escape" });
  assert.equal(doc.getElementById(ids.overlay).hidden, true);
  assert.equal(doc.body.classList.contains("oceanmail-pseudo-folder"), false);
  assert.equal(doc.activeElement, sentButton);
  assert.equal(event.defaultPrevented, true);
});

test("Close returns focus to the opener; with the opener gone, to the folder tree", () => {
  const { doc, sentButton, folderTree } = makeDoc();
  sentButton.focus();
  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  doc.getElementById(ids.close).click();
  assert.equal(doc.getElementById(ids.overlay).hidden, true);
  assert.equal(doc.activeElement, sentButton);

  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  sentButton.remove();
  doc.getElementById(ids.close).click();
  assert.equal(doc.activeElement, folderTree);
});

test("Escape outside the overlay, other keys, and a hidden overlay do nothing", () => {
  const { doc, sentButton, otherPane } = makeDoc();
  sentButton.focus();
  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  const outside = otherPane.dispatch("keydown", { key: "Escape" });
  assert.equal(outside.defaultPrevented, false);
  const enter = doc.getElementById(ids.close).dispatch("keydown", { key: "Enter" });
  assert.equal(enter.defaultPrevented, false);
  assert.equal(doc.getElementById(ids.overlay).hidden, false);

  hideOverlay(doc);
  const again = doc.getElementById(ids.close).dispatch("keydown", { key: "Escape" });
  assert.equal(again.defaultPrevented, false, "a hidden overlay does not swallow Escape");
});

test("an open from the tree after Sent details returns focus to the tree, not the hidden banner button", () => {
  const { doc, sentButton, folderTree } = makeDoc();
  sentButton.focus();
  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  // The user selects the Available row: onSelect hides the Sent banner and
  // opens the overlay without focus, never calling hideOverlay.
  folderTree.focus();
  sentButton.hidden = true;
  showOverlay(doc, "moz-extension://x/space/index.html?page=available", MailE10SUtils);
  doc.getElementById(ids.close).dispatch("keydown", { key: "Escape" });
  assert.equal(doc.activeElement, folderTree);

  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  showOverlay(doc, "moz-extension://x/space/index.html?page=available", MailE10SUtils);
  doc.getElementById(ids.close).click();
  assert.equal(doc.activeElement, folderTree);
});

test("a plain hide (another folder selected) does not move focus", () => {
  const { doc, sentButton, folderTree } = makeDoc();
  sentButton.focus();
  showOverlay(doc, URL_SENT, MailE10SUtils, { focus: true });
  folderTree.focus();
  hideOverlay(doc);
  assert.equal(doc.activeElement, folderTree);
});

test("the Sent details button opens the overlay with focus; the folder-row select does not", () => {
  assert.match(source, /showOverlay\(doc, url, MailE10SUtils, \{ focus: true \}\);/);
  assert.match(source, /showOverlay\(doc, row\.dataset\.oceanmailUrl, MailE10SUtils\);/);
  // The key listener is on the overlay element, never on the window or document.
  assert.match(source, /overlay\.addEventListener\("keydown"/);
  assert.doesNotMatch(source, /(window|doc|document)\.addEventListener\("keydown"/);
});
