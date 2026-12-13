import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { EMERGENCY_DISCLAIMER, mountEmergencyView } from "./emergency-view.js";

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

// The view builds its markup with DOM APIs (no innerHTML assignment), so this
// double keeps a real child tree. `querySelector` finds a node by id and the
// read-only `innerHTML` getter serializes the tree (tag, id, class, type,
// attributes, the boolean disabled/hidden/readOnly properties, then text), so
// the assertions below read the rendered output exactly as they did before.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.childNodes = [];
    this.style = {};
    this.attributes = {};
    this.listeners = {};
    this.textContent = "";
  }
  appendChild(child) {
    this.append(child);
    return child;
  }
  append(...nodes) {
    for (const node of nodes) {
      this.childNodes.push(node);
      if (node instanceof Element) this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.childNodes = [];
    this.textContent = "";
    this.append(...nodes);
  }
  setAttribute(key, value) {
    this.attributes[key] = value;
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  select() {}
  get outerHTML() {
    const attrs = [
      this.id ? ` id="${this.id}"` : "",
      this.className ? ` class="${this.className}"` : "",
      this.type ? ` type="${this.type}"` : "",
      ...Object.entries(this.attributes).map(([key, value]) => ` ${key}="${value}"`),
      this.readOnly ? " readonly" : "",
      this.disabled ? " disabled" : "",
      this.hidden ? " hidden" : ""
    ].join("");
    return `<${this.tag}${attrs}>${this.innerHTML}</${this.tag}>`;
  }
  get innerHTML() {
    return (
      this.textContent +
      this.childNodes.map((node) => (node instanceof Element ? node.outerHTML : node)).join("")
    );
  }
  querySelector(selector) {
    for (const child of this.children) {
      if ("#" + child.id === selector) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return undefined;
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

// Selecting a situation re-renders the whole view, so every lookup below goes
// back to the container rather than holding on to a node from an earlier render.
function selectSituation(container, index) {
  const button = container.querySelector("#emergency-templates").children[index];
  button.listeners.click();
  return button.textContent;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("reselecting a situation replaces the local draft with the second one and still opens no compose window", () => {
  const { container, calls } = mount();

  const first = selectSituation(container, 0);
  const second = selectSituation(container, 2);
  assert.notEqual(first, second, "the two synthetic selections must differ");

  const draft = container.querySelector("#emergency-draft-text");
  assert.equal(draft.hidden, false, "the draft preview stays visible after reselecting");
  assert.ok(
    draft.value.includes(second.toUpperCase()),
    "the preview must name the second situation"
  );
  assert.ok(
    !draft.value.includes(first.toUpperCase()),
    "the preview must not keep the first situation"
  );
  // The local / NOT SENT labelling survives the reselection.
  assert.match(draft.value, /LOCAL DRAFT\b.*NOT SENT/i);

  const hint = container.querySelector("#emergency-draft-hint").textContent;
  assert.ok(hint.includes(second), "the hint must name the second situation");
  assert.ok(!hint.includes(first), "the hint must not keep the first situation");
  assert.match(hint, /local only/i);

  // Exactly the second situation is marked as chosen.
  const buttons = container.querySelector("#emergency-templates").children;
  const pressed = buttons.filter((button) => button.attributes["aria-pressed"] === "true");
  assert.deepEqual(
    pressed.map((button) => button.textContent),
    [second]
  );

  assert.equal(calls.length, 0, "changing situation must not open a compose window");
});

test("the ordinary fallback after a reselection makes one compose call for the second situation as ordinary mail", async () => {
  const { container, calls } = mount();

  const first = selectSituation(container, 0);
  const second = selectSituation(container, 2);
  assert.equal(calls.length, 0, "no compose call before the fallback is clicked");

  await container.querySelector("#emergency-ordinary-btn").listeners.click();

  assert.equal(calls.length, 1, "the fallback must make exactly one compose call");
  const { subject, plainTextBody } = calls[0];

  // Subject and body both name the second situation, never the first.
  assert.ok(subject.includes(second), "the subject must name the second situation");
  assert.ok(!subject.includes(first), "the subject must not name the first situation");
  assert.match(plainTextBody, new RegExp(`Situation: ${escapeRegExp(second)}\\n`));
  assert.ok(!plainTextBody.includes(first), "the body must not name the first situation");

  // Both present the message as ordinary mail, never as Emergency OMail.
  assert.match(subject, /ordinary mail\b.*not Emergency OMail/i);
  assert.doesNotMatch(subject, /^\s*EMERGENCY/i);
  assert.match(plainTextBody, /^THIS IS ORDINARY EMAIL\. It is NOT OceanMail Emergency OMail/);
  assert.doesNotMatch(plainTextBody, /EMERGENCY OMAIL \(LOCAL DRAFT/i);
  // Every mention of Emergency OMail in the fallback is a denial of it.
  for (const text of [subject, plainTextBody]) {
    const mentions = text.match(/Emergency OMail/gi) ?? [];
    const denials = text.match(/not (OceanMail )?Emergency OMail/gi) ?? [];
    assert.equal(mentions.length, denials.length, "Emergency OMail may only appear negated");
  }
});

test("a rejected compose call shows a visible failure and is not retried", async () => {
  const { container, calls } = mount();

  // Same spy as installComposeSpy, but Thunderbird refuses to open compose.
  globalThis.browser.compose.beginNew = async (_tabId, details) => {
    calls.push(details);
    throw new Error("synthetic compose rejection");
  };

  selectSituation(container, 0);
  const second = selectSituation(container, 2);

  // The click handler must settle on its own: the rejection may not escape it.
  await container.querySelector("#emergency-ordinary-btn").listeners.click();
  // Let any queued follow-up work run before counting compose attempts.
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls.length, 1, "a rejected compose call must not be retried");
  assert.ok(calls[0].subject.includes(second), "the one attempt was for the second situation");

  const result = container.querySelector("#emergency-ordinary-result").textContent;
  assert.match(result, /^Failed: synthetic compose rejection$/);
  assert.doesNotMatch(result, /Opened native compose/i, "a failure must not read as opened");
  assert.doesNotMatch(result, /Opening native compose/i, "the in-progress text must not linger");
});

// DT-21 (AUD-02, QS-06): every Emergency surface says OceanMail is not a
// replacement for official distress systems, in those words.
const DISCLAIMER_WORDS = /not a replacement for official distress systems/;

test("the disclaimer wording is the DT-21 sentence", () => {
  assert.equal(
    EMERGENCY_DISCLAIMER,
    "OceanMail is not a replacement for official distress systems."
  );
});

test("the Emergency view shows the disclaimer in its safety banner before anything is chosen", () => {
  const { container, calls } = mount();
  const disclaimer = container.querySelector("#emergency-disclaimer");
  assert.ok(disclaimer, "the banner must hold the disclaimer element");
  assert.match(disclaimer.textContent, DISCLAIMER_WORDS);
  // It sits inside the banner, which comes before the situation buttons.
  const html = container.innerHTML;
  const banner = html.indexOf('class="emergency-banner"');
  assert.ok(banner >= 0, "the safety banner must render");
  assert.ok(
    banner < html.indexOf('id="emergency-disclaimer"') &&
      html.indexOf('id="emergency-disclaimer"') < html.indexOf('id="emergency-templates"'),
    "the disclaimer must be in the banner, above the situation buttons"
  );
  assert.equal(calls.length, 0);
});

test("the disclaimer survives a re-render after choosing a situation", () => {
  const { container } = mount();
  selectSituation(container, 1);
  assert.match(container.querySelector("#emergency-disclaimer").textContent, DISCLAIMER_WORDS);
});

test("every Emergency draft carries the disclaimer", () => {
  const { container } = mount();
  const count = container.querySelector("#emergency-templates").children.length;
  for (let index = 0; index < count; index += 1) {
    const label = selectSituation(container, index);
    const draft = container.querySelector("#emergency-draft-text").value;
    assert.match(draft, DISCLAIMER_WORDS, `the ${label} draft must carry the disclaimer`);
  }
});

test("the ordinary-email fallback compose body carries the disclaimer", async () => {
  const { container, calls } = mount();
  selectSituation(container, 0);
  await container.querySelector("#emergency-ordinary-btn").listeners.click();
  assert.equal(calls.length, 1);
  assert.match(calls[0].plainTextBody, DISCLAIMER_WORDS);
  // The fallback still opens as ordinary mail first.
  assert.match(calls[0].plainTextBody, /^THIS IS ORDINARY EMAIL\. It is NOT OceanMail Emergency OMail/);
});
