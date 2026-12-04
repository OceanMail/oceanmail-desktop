import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountEmergencyView } from "./emergency-view.js";

// Minimal DOM test double (same approach as available-view.test.js) exercises
// the real view and its event handlers. It verifies control state and the
// truthful-semantics guarantees this view was explicitly corrected to make in
// PR #7 review — NOT Thunderbird layout, focus, screenshots or live product QA.
//
// These are regression guards on a safety-critical invariant: the Emergency
// screen must never open a send-capable compose window under the Emergency
// label, and its ordinary fallback must present itself as ordinary SMTP, never
// as real Emergency OMail. See emergency-view.js's header comment.
const originalDocument = globalThis.document;
const originalBrowser = globalThis.browser;
afterEach(() => {
  globalThis.document = originalDocument;
  globalThis.browser = originalBrowser;
});

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.style = {};
    this.attributes = {};
    this.listeners = {};
    this.textContent = "";
    this.nodes = new Map();
  }
  appendChild(child) {
    this.children.push(child);
  }
  setAttribute(key, value) {
    this.attributes[key] = value;
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  select() {}
  set innerHTML(value) {
    this.html = value;
    this.nodes = new Map(
      [...value.matchAll(/id="([^"]+)"/g)].map((match) => ["#" + match[1], new Element("div")])
    );
  }
  get innerHTML() {
    return this.html ?? this.textContent;
  }
  querySelector(selector) {
    return this.nodes.get(selector);
  }
}

// Spy on browser.compose.beginNew so a test can prove whether — and with what
// subject/body — the view ever asks Thunderbird to open a compose window.
function installComposeSpy() {
  const calls = [];
  globalThis.document = { createElement: (tag) => new Element(tag) };
  globalThis.browser = {
    compose: {
      beginNew: async (_tabId, details) => {
        calls.push(details);
        return { id: 99, type: "messageCompose" };
      }
    }
  };
  return calls;
}

function mount() {
  const calls = installComposeSpy();
  const container = new Element("main");
  mountEmergencyView(container);
  return { container, calls };
}

test("mounting the Emergency view never opens a compose window on its own", () => {
  const { container, calls } = mount();
  assert.equal(
    calls.length,
    0,
    "rendering the Emergency screen must not transmit or open compose by itself"
  );
  // The disclaimer that this surface does not transmit must be present...
  assert.match(container.innerHTML, /non-transmitting/i);
  // ...as must the safety banner that it does not replace regulated distress
  // equipment (truthful about what Emergency OMail is NOT).
  assert.match(container.innerHTML, /DSC, GMDSS,\s*\n?\s*EPIRB|DSC, GMDSS/i);
});

test("selecting a situation builds a local draft that is labelled NOT SENT and does not open compose", () => {
  const { container, calls } = mount();

  const templates = container.querySelector("#emergency-templates");
  assert.ok(templates.children.length >= 3, "expected the situation buttons to render");
  // Click the first situation button via its real click handler.
  templates.children[0].listeners.click();

  const draft = container.querySelector("#emergency-draft-text");
  assert.ok(draft.value, "a draft preview should be populated after selecting a situation");
  assert.match(draft.value, /LOCAL DRAFT\b.*NOT SENT|NOT SENT/i);
  assert.match(draft.value, /EMERGENCY OMAIL/i);
  // Evidence truthfulness: position/time are stated as unavailable, never
  // fabricated — Desktop has no Station position/trusted-time source.
  assert.match(draft.value, /POSITION:\s*unavailable/i);
  assert.match(draft.value, /TIME:\s*trusted time unavailable/i);
  // Still nothing transmitted: building a draft is local only.
  assert.equal(calls.length, 0, "building a local draft must not open a compose window");
});

test("the ordinary fallback opens compose but labels itself ordinary mail, never Emergency OMail", async () => {
  const { container, calls } = mount();

  // The fallback is disabled until a situation is chosen, so a user cannot
  // fire off an unlabelled message with no context. The initial disabled state
  // is authored into the markup (the stub does not reflect HTML attributes
  // onto element properties, so assert it on the rendered markup).
  assert.match(
    container.innerHTML,
    /id="emergency-ordinary-btn"[^>]*\bdisabled\b/,
    "fallback must be disabled before a situation is chosen"
  );

  container.querySelector("#emergency-templates").children[0].listeners.click();

  const enabledBtn = container.querySelector("#emergency-ordinary-btn");
  assert.equal(enabledBtn.disabled, false, "fallback enables once a situation is chosen");

  await enabledBtn.listeners.click();

  assert.equal(calls.length, 1, "ordinary fallback should open exactly one compose window");
  const details = calls[0];
  // The subject AND body must mark this as ordinary mail, not Emergency OMail.
  assert.match(details.subject, /ordinary mail\b.*not Emergency OMail/i);
  assert.match(details.plainTextBody, /THIS IS ORDINARY EMAIL/i);
  assert.match(details.plainTextBody, /NOT OceanMail Emergency OMail/i);
  // And it must not masquerade as carrying real Emergency guarantees.
  assert.doesNotMatch(
    details.subject,
    /^EMERGENCY OMAIL/i,
    "the ordinary fallback subject must never present as Emergency OMail"
  );
});
