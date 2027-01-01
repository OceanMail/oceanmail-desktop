// Test-only (desktop #288): the one fake DOM the Space view tests share.
// It is not shipped: the packaging scripts and `npm run lint` skip
// test-support/ folders as they skip *.test.js files.
//
// Enough of the DOM for the Space views and their tests: elements with parent
// links, text nodes, attributes and the common reflected properties,
// classList, listeners, simple selectors (tag, #id, .class and [attr],
// combined, in lists) and a small HTML parser for the Space's own templates.
// It is not a browser: no layout, no focus order, no scripts.
//
// A test that needs a deliberate restriction says so with a subclass, for
// example an `innerHTML` setter that throws, and passes it to
// installDocument().

export class TextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
    this.parentNode = null;
  }
  get childNodes() { return []; }
  get children() { return []; }
}

// Replaces an element's children without going through replaceChildren(),
// so a subclass that counts replaceChildren() calls counts only the view's
// own calls, not textContent or innerHTML writes.
function setChildNodes(el, nodes) {
  for (const n of el.childNodes) n.parentNode = null;
  el.childNodes = [];
  for (const n of nodes) Element.prototype.appendChild.call(el, typeof n === "string" ? new TextNode(n) : n);
}

export class Element {
  constructor(tag, namespaceURI = null) {
    this.nodeType = 1;
    this.tag = String(tag).toLowerCase();
    this.tagName = this.tag.toUpperCase();
    this.namespaceURI = namespaceURI;
    this.attributes = {};
    this.childNodes = [];
    this.parentNode = null;
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.value = "";
    this.checked = false;
    const el = this;
    this.classList = {
      add: (...names) => { el.className = [...new Set([...el.classNames(), ...names])].join(" "); },
      remove: (...names) => { el.className = el.classNames().filter((n) => !names.includes(n)).join(" "); },
      contains: (name) => el.classNames().includes(name),
      toggle: (name, force) => {
        const on = force ?? !el.classNames().includes(name);
        if (on) el.classList.add(name); else el.classList.remove(name);
        return on;
      }
    };
  }
  classNames() { return String(this.attributes.class || "").split(/\s+/).filter(Boolean); }
  get className() { return this.attributes.class || ""; }
  set className(v) { this.attributes.class = String(v); }
  get id() { return this.attributes.id || ""; }
  set id(v) { this.attributes.id = String(v); }
  get title() { return this.attributes.title || ""; }
  set title(v) { this.attributes.title = String(v); }
  get hidden() { return "hidden" in this.attributes; }
  set hidden(v) { if (v) this.attributes.hidden = ""; else delete this.attributes.hidden; }
  get disabled() { return "disabled" in this.attributes; }
  set disabled(v) { if (v) this.attributes.disabled = ""; else delete this.attributes.disabled; }
  get type() { return this.attributes.type || ""; }
  set type(v) { this.attributes.type = String(v); }
  get htmlFor() { return this.attributes.for || ""; }
  set htmlFor(v) { this.attributes.for = String(v); }
  get href() { return this.attributes.href || ""; }
  set href(v) { this.attributes.href = String(v); }
  get placeholder() { return this.attributes.placeholder || ""; }
  set placeholder(v) { this.attributes.placeholder = String(v); }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get parentElement() { return this.parentNode; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(v) { setChildNodes(this, v === "" || v === null || v === undefined ? [] : [new TextNode(v)]); }
  set innerHTML(html) { setChildNodes(this, parseHtml(html)); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === "string" ? new TextNode(n) : n); }
  prepend(...nodes) { const rest = this.childNodes.splice(0); this.append(...nodes); for (const n of rest) this.appendChild(n); }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, child);
    return child;
  }
  removeChild(child) { this.childNodes = this.childNodes.filter((n) => n !== child); child.parentNode = null; return child; }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...nodes) { setChildNodes(this, nodes); }
  replaceWith(node) { const p = this.parentNode; if (p) { p.insertBefore(node, this); p.removeChild(this); } }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  hasAttribute(k) { return k in this.attributes; }
  removeAttribute(k) { delete this.attributes[k]; }
  toggleAttribute(k, force) { const on = force ?? !(k in this.attributes); if (on) this.attributes[k] = ""; else delete this.attributes[k]; return on; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  removeEventListener(name, fn) { this.listeners[name] = (this.listeners[name] || []).filter((f) => f !== fn); }
  dispatchEvent(event) { for (const fn of this.listeners[event.type] || []) fn(event); return true; }
  // Runs this element's own listeners for `type`, as a user action would,
  // and returns a promise of what they return, so a test can await an async
  // handler.
  fire(type, extra = {}) {
    const event = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...extra };
    return Promise.all((this.listeners[type] || []).map((fn) => fn(event)));
  }
  click() { this.dispatchEvent({ type: "click", target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
  // The document of the tree this element is in, as a browser adopts a node
  // on insertion; for a loose element, the global one.
  get ownerDocument() {
    let root = this;
    while (root.parentNode) root = root.parentNode;
    return root.homeDocument ?? globalThis.document ?? null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  blur() {}
  select() {}
  scrollIntoView() {}
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (n.nodeType === 1 && matches(n, selector)) return n; return null; }
  matches(selector) { return matches(this, selector); }
  querySelectorAll(selector) { return elements(this).filter((n) => n !== this && matches(n, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getElementById(id) { return elements(this).find((n) => n.id === id) ?? null; }
}

// An Element class whose innerHTML setter throws `message`, for a view that
// must build its nodes without markup (#68, #105, #113, #114, #284).
export function elementRefusingMarkup(message) {
  return class extends Element {
    set innerHTML(_value) { throw new Error(message); }
  };
}

// Simple selectors only: tag, #id, .class and [attr], combined, in lists.
export function matches(el, selector) {
  return String(selector).split(",").some((part) => {
    const s = part.trim();
    const m = s.match(/^([a-z0-9-]*)((?:[#.][\w-]+|\[[^\]]+\])*)$/i);
    if (!m) return false;
    if (m[1] && el.tag !== m[1].toLowerCase()) return false;
    for (const [, kind, name] of m[2].matchAll(/([#.])([\w-]+)|\[([^\]]+)\]/g)) {
      if (kind === "#" && el.id !== name) return false;
      if (kind === "." && !el.classNames().includes(name)) return false;
    }
    for (const [, attr] of m[2].matchAll(/\[([^\]=]+)(?:=[^\]]*)?\]/g)) if (!(attr in el.attributes)) return false;
    return true;
  });
}

// Every element below `root`, in document order.
export function elements(root) {
  return root.childNodes.filter((n) => n.nodeType === 1).flatMap((n) => [n, ...elements(n)]);
}

// Every node below `root`, text nodes included, in document order.
export function descendants(root) {
  return (root.childNodes ?? []).flatMap((n) => [n, ...descendants(n)]);
}

// The text nodes below `root`, in document order: what a reader would get.
export function textParts(root) {
  return descendants(root).filter((n) => n.nodeType === 3).map((n) => n.textContent);
}

const VOID = new Set(["input", "br", "hr", "img", "meta", "link", "source", "col", "area", "base", "wbr"]);

// Enough of HTML for the Space's own templates (index.html): tags, quoted
// attributes, text, comments. No scripts are run.
export function parseHtml(html) {
  const root = new Element("#root");
  let current = root;
  const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/gi;
  for (const m of String(html).matchAll(re)) {
    if (m[1]) {
      for (let n = current; n && n !== root; n = n.parentNode) {
        if (n.tag === m[1].toLowerCase()) { current = n.parentNode; break; }
      }
    } else if (m[2]) {
      const el = new Element(m[2]);
      for (const a of (m[3] || "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        el.attributes[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
      }
      if (el.tag === "input" && "value" in el.attributes) el.value = el.attributes.value;
      current.appendChild(el);
      if (!m[4] && !VOID.has(el.tag)) current = el;
    } else if (m[5] && m[5].trim()) {
      current.appendChild(new TextNode(m[5].replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")));
    }
  }
  return root.childNodes.slice();
}

// Sets globalThis.document to a fake document whose createElement makes
// `ElementClass` nodes, and returns its <body>. Each test file restores the
// original document itself (afterEach), as before.
export function installDocument(ElementClass = Element) {
  globalThis.document = makeDocument(ElementClass);
  return globalThis.document.body;
}

// A fake document that is not the global one: a popup or a frame.
export function makeDocument(ElementClass = Element) {
  const body = new ElementClass("body");
  body.homeDocument = {
    body,
    activeElement: null,
    createElement: (tag) => new ElementClass(tag),
    createElementNS: (ns, tag) => new ElementClass(tag, ns),
    createTextNode: (text) => new TextNode(text),
    createDocumentFragment: () => new ElementClass("#fragment"),
    getElementById: (id) => body.getElementById(id),
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {}
  };
  return body.homeDocument;
}
