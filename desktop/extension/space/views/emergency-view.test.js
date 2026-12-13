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

// #68: the view builds nodes with createElement, createTextNode, textContent,
// properties, setAttribute, append and replaceChildren only. Nothing here
// parses markup, and writing innerHTML throws, so a view that went back to
// markup would fail every test.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.id = "";
    this.className = "";
    this.children = [];
    this.style = {};
    this.attributes = {};
    this.listeners = {};
    this.textContent = "";
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  setAttribute(key, value) {
    this.attributes[key] = String(value);
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  select() {}
  set innerHTML(_value) {
    throw new Error("the Emergency view must not write innerHTML (#68)");
  }
  // Only "#id" lookups, which is all these tests use.
  querySelector(selector) {
    return descendants(this).find((node) => "#" + node.id === selector);
  }
}

function descendants(node) {
  return (node.children ?? []).flatMap((child) => [child, ...descendants(child)]);
}

// The page text a reader would get, in document order: an element with
// children reads as its children, a leaf reads as its own text.
function pageText(node) {
  if (node.children && node.children.length > 0) {
    return node.children.map(pageText).join("");
  }
  return node.textContent ?? "";
}

// Spy on browser.compose.beginNew so a test can prove whether — and with what
// subject/body — the view ever asks Thunderbird to open a compose window.
function installComposeSpy() {
  const calls = [];
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) })
  };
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
  assert.match(pageText(container), /non-transmitting/i);
  // ...as must the safety banner that it does not replace regulated distress
  // equipment (truthful about what Emergency OMail is NOT).
  assert.match(pageText(container), /does not replace DSC, GMDSS, EPIRB/i);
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
  // fire off an unlabelled message with no context.
  assert.equal(
    container.querySelector("#emergency-ordinary-btn").disabled,
    true,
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
  const banner = container.children.find((node) => node.className === "emergency-banner");
  assert.ok(banner, "the safety banner must render");
  assert.equal(banner.attributes.role, "note");
  assert.ok(banner.children.includes(disclaimer), "the disclaimer must be in the banner");
  const order = descendants(container);
  assert.ok(
    order.indexOf(disclaimer) < order.indexOf(container.querySelector("#emergency-templates")),
    "the disclaimer must be above the situation buttons"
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

// #68: the page reads the same as the markup it replaced.
test("the Emergency view renders its page from nodes, with the same headings and states", () => {
  const { container } = mount();
  assert.deepEqual(
    container.children.filter((node) => /^h[12]$/.test(node.tag)).map((node) => node.textContent),
    [
      "Emergency",
      "1. Choose a situation",
      "2. Local draft preview",
      "3. Ordinary email fallback (not Emergency OMail)"
    ]
  );
  const text = pageText(container);
  assert.match(text, /Emergency OMail does not replace DSC, GMDSS, EPIRB, VHF\/MF\/HF distress procedures/);
  assert.match(text, /Does not transmitThis is a non-transmitting preview\./);
  assert.equal(container.querySelector("#emergency-templates").children.length, 11);
  assert.equal(container.querySelector("#emergency-draft-text").hidden, true);
  assert.equal(container.querySelector("#emergency-draft-text").readOnly, true);
  assert.equal(container.querySelector("#emergency-select-btn").hidden, true);
  assert.equal(container.querySelector("#emergency-ordinary-result").textContent, "Not opened yet.");
  assert.equal(
    container.querySelector("#emergency-draft-hint").textContent,
    "Choose a situation above to see a local draft preview."
  );

  selectSituation(container, 0);
  assert.equal(container.querySelector("#emergency-draft-text").hidden, false);
  assert.equal(container.querySelector("#emergency-select-btn").hidden, false);
});

test("#68: the source writes no markup", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./emergency-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

// #100 (covers #13 item 1): Station has no Emergency submission path, so no
// Emergency situation may lead to a send-capable compose window. These tests
// record every call the view makes on `browser`, at any depth, so a compose
// opened by another API (compose.beginNew, compose.beginReply, windows.create,
// tabs.create, ...) is caught as well as beginNew.
function installBrowserRecorder() {
  const calls = [];
  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) })
  };
  const node = (path) =>
    new Proxy(function () {}, {
      get: (_target, key) => (typeof key === "symbol" ? undefined : node([...path, key])),
      apply: (_target, _this, args) => {
        calls.push({ api: path.join("."), args });
        return Promise.resolve({ id: 99, type: "messageCompose" });
      }
    });
  globalThis.browser = node(["browser"]);
  return calls;
}

function mountWithRecorder() {
  const calls = installBrowserRecorder();
  const container = new Element("main");
  mountEmergencyView(container);
  return { container, calls };
}

// Every control on the page except the ordinary-email fallback.
function clickableNonFallback(container) {
  return descendants(container).filter(
    (node) => node.listeners?.click && node.id !== "emergency-ordinary-btn"
  );
}

test("#100: every Emergency situation shows a NOT SENT local draft and makes no browser call", async () => {
  const { container, calls } = mountWithRecorder();
  assert.deepEqual(calls, [], "mounting must make no browser call");

  const count = container.querySelector("#emergency-templates").children.length;
  assert.equal(count, 11, "every situation is covered");
  for (let index = 0; index < count; index += 1) {
    const label = selectSituation(container, index);
    await new Promise((resolve) => setImmediate(resolve));

    const draft = container.querySelector("#emergency-draft-text");
    assert.equal(draft.hidden, false, `${label}: the draft is shown`);
    assert.equal(draft.readOnly, true, `${label}: the draft cannot be edited into a message`);
    assert.match(draft.value, /^EMERGENCY OMAIL \(LOCAL DRAFT — NOT SENT\) — /, `${label}: NOT SENT`);
    assert.ok(draft.value.includes(label.toUpperCase()), `${label}: the draft names the situation`);
    assert.match(
      container.querySelector("#emergency-draft-hint").textContent,
      /local only — nothing is sent/,
      `${label}: the hint says nothing is sent`
    );
    assert.equal(
      container.querySelector("#emergency-ordinary-result").textContent,
      "Not opened yet.",
      `${label}: nothing reports a compose window`
    );
    assert.deepEqual(calls, [], `${label}: choosing a situation makes no browser call`);
  }
});

test("#100: no control but the ordinary fallback opens anything, for any situation", async () => {
  const { container, calls } = mountWithRecorder();
  const count = container.querySelector("#emergency-templates").children.length;

  // Before a situation is chosen, then after each one.
  for (let index = -1; index < count; index += 1) {
    if (index >= 0) selectSituation(container, index);
    // Click every control except the fallback once. A situation button
    // re-renders the page, so the list is read again before each click.
    const total = clickableNonFallback(container).length;
    for (let n = 0; n < total; n += 1) {
      await clickableNonFallback(container)[n].listeners.click();
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      calls,
      [],
      `situation ${index}: only the ordinary fallback may call the browser`
    );
  }
});

test("#100: for every situation the fallback opens one compose, only as ordinary mail", async () => {
  const count = mountWithRecorder().container.querySelector("#emergency-templates").children.length;
  for (let index = 0; index < count; index += 1) {
    const { container, calls } = mountWithRecorder();
    const label = selectSituation(container, index);
    await container.querySelector("#emergency-ordinary-btn").listeners.click();

    assert.equal(calls.length, 1, `${label}: exactly one browser call`);
    const [{ api, args }] = calls;
    assert.equal(api, "browser.compose.beginNew", `${label}: a plain new compose`);
    const [tabId, details] = args;
    assert.equal(tabId, undefined, `${label}: no reply/forward source`);
    // Only a subject and a plain-text body: no recipients, no identity, no
    // priority and no custom headers that could carry Emergency handling.
    assert.deepEqual(
      Object.keys(details).sort(),
      ["plainTextBody", "subject"],
      `${label}: the fallback sets only subject and body`
    );
    assert.equal(
      details.subject,
      `(Ordinary mail — not Emergency OMail) ${label}`,
      `${label}: subject says ordinary mail`
    );
    assert.match(
      details.plainTextBody,
      /^THIS IS ORDINARY EMAIL\. It is NOT OceanMail Emergency OMail/,
      `${label}: body opens by saying ordinary mail`
    );
    assert.ok(
      details.plainTextBody.includes(`Situation: ${label}\n`),
      `${label}: body names the chosen situation`
    );
    assert.doesNotMatch(
      details.plainTextBody,
      /LOCAL DRAFT|NOT SENT/,
      `${label}: the Emergency draft is not what is sent`
    );
    for (const text of [details.subject, details.plainTextBody]) {
      const mentions = text.match(/Emergency OMail/gi) ?? [];
      const denials = text.match(/not (OceanMail )?Emergency OMail/gi) ?? [];
      assert.equal(mentions.length, denials.length, `${label}: Emergency OMail only negated`);
    }
  }
});

test("#100: the view's only compose call is the ordinary fallback's beginNew", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("./emergency-view.js", import.meta.url), "utf8");
  // One browser call in the whole view, and it is the fallback's beginNew.
  assert.deepEqual(src.match(/\bbrowser\.[\w.]+/g), ["browser.compose.beginNew"]);
  assert.doesNotMatch(src, /\b(messenger|chrome)\.|window\.open\(/);
});
