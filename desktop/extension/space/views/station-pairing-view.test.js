import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountStationPairing, pairingErrorText } from "./station-pairing-view.js";
import { elementRefusingMarkup, elements, installDocument, textParts } from "./test-support/fake-dom.js";

// STATIC / UNIT: the shared fake DOM (test-support/fake-dom.js, #288) and a
// fake pairing service check the card's wording and its calls into the
// service. No network, no real pairing, no Thunderbird behaviour and no
// layout. Writing innerHTML throws in this fake, so a card that went back to
// markup would fail every test.
const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

const Element = elementRefusingMarkup("the Station pairing card must not write innerHTML");

function all(node) { return [node, ...elements(node)]; }
function text(node) { return textParts(node).join("\n"); }
// Everything a reader of the page could be shown: text, attributes, input values.
function rendered(node) {
  return [...textParts(node), ...all(node).flatMap((n) => [n.value ?? "", ...Object.values(n.attributes)])].join("\n");
}
function button(root, label) { return all(root).find((n) => n.tag === "button" && n.textContent === label); }
function value(root, label) {
  return all(root).find((n) => n.className === "field" && n.childNodes[0].textContent === label)?.childNodes[1].textContent;
}
function status(root) { return all(root).find((n) => n.className === "gap-note pairing-status"); }
function badge(root) { return all(root).find((n) => n.className.startsWith("badge ")); }
function inputs(root) {
  const byLabel = {};
  for (const label of all(root).filter((n) => n.tag === "label")) {
    byLabel[label.childNodes[0].textContent] = label.childNodes[1];
  }
  return byLabel;
}
// Lets the click handler's promise chain and the awaits behind it settle.
const settle = () => new Promise((resolve) => setImmediate(resolve));

function codeError(code, extra = {}) { return Object.assign(new Error(code), { code }, extra); }

const CA_SHA256 = "0123456789abcdef".repeat(4);
const RECORD = {
  stationId: "station-lab-1",
  origin: "https://192.168.4.1:8443",
  label: "Chart table laptop",
  deviceId: "dev-42",
  caSha256: CA_SHA256,
  pairedAtUnix: 1765000000
};

// Approved unless `extra` says otherwise (accessRequest answers null).
function fakeClient(context = async () => ({ permissions: [] }), extra = {}) {
  const client = { contextCalls: 0, context: async () => { client.contextCalls++; return context(); },
    accessRequest: async () => null, ...extra };
  return client;
}

// Records every call. Each method can be replaced per test.
function fakeService(overrides = {}) {
  const calls = [];
  const impl = {
    restore: async () => null,
    prepare: (input) => ({ prepared: true, ...input }),
    requestHostPermission: async () => true,
    pair: async () => ({ record: RECORD, client: fakeClient() }),
    forget: async () => {},
    noteWaiting: async () => {},
    ...overrides
  };
  const service = { calls };
  for (const name of Object.keys(impl)) {
    service[name] = (...args) => { calls.push([name, ...args]); return impl[name](...args); };
  }
  service.count = (name) => calls.filter(([n]) => n === name).length;
  return service;
}

async function mount(service, options = {}) {
  installDocument(Element);
  const root = new Element("div");
  const clients = [];
  await mountStationPairing(root, { service, onClient: (client) => clients.push(client), ...options });
  return { root, clients };
}

function fill(root, { address = "192.168.4.1:8443", code = "ABCDE-12345", fingerprint = CA_SHA256, label } = {}) {
  const form = inputs(root);
  form["Station address"].value = address;
  form["Pairing code"].value = code;
  form["CA fingerprint"].value = fingerprint;
  if (label !== undefined) form["Name for this computer"].value = label;
}

// --- pairingErrorText -------------------------------------------------------

const DOCUMENTED_ERROR_TEXT = {
  invalid_address: "Enter the Station address with its port, for example 192.168.4.1:8443.",
  invalid_code: "The pairing code is 10 letters and digits, shown as XXXXX-XXXXX.",
  invalid_fingerprint: "The fingerprint is 64 hexadecimal characters, as the Station shows it.",
  invalid_label: "Enter a name for this computer (up to 64 characters).",
  permission_denied: "OceanMail needs your permission to connect to that Station address.",
  connection_failed: "Could not reach a Station TLS listener at that address.",
  ca_mismatch: "The Station presented a different certificate authority than the fingerprint you entered. Nothing was trusted. Check the address and fingerprint.",
  verification_failed: "The Station's certificate does not match this address. Use the name or IP address the Station was configured with.",
  already_paired: "This profile was paired with a Station in another window. Reload this page to see it.",
  pairing_rejected: "The Station refused the code. Codes are single use and expire after 5 minutes; ask for a new one.",
  invalid_request: "The Station refused the request as invalid.",
  too_many_waiting: "The Station has too many computers waiting for approval. Ask a Station admin to approve or refuse them, then try the same code again.",
  waiting_for_approval: "This computer is paired and waits for a Station admin's approval.",
  rate_limited: "Too many attempts. Wait a few minutes and ask for a new code.",
  unauthorized: "The Station did not accept this computer's key. It may have been revoked; pair again.",
  forbidden: "This computer is paired but has no permission for that yet. An admin grants permissions on the Station.",
  invalid_response: "The Station's answer failed validation; nothing was shown.",
  invalid_context: "The Station's answer failed validation; nothing was shown.",
  unavailable: "The Station is unavailable."
};

for (const [code, expected] of Object.entries(DOCUMENTED_ERROR_TEXT)) {
  test(`pairingErrorText maps ${code} to its documented text`, () => {
    assert.equal(pairingErrorText({ code }), expected);
  });
}

test("pairingErrorText gives a generic text for an unknown code and never echoes the error itself", () => {
  const err = codeError("totally_new_code");
  err.message = "token=SECRET-TOKEN at https://192.168.4.1:8443/pair";
  err.stack = "Error: SECRET-STACK";
  const shown = pairingErrorText(err);
  assert.equal(shown, "Pairing failed.");
  assert.doesNotMatch(shown, /SECRET|totally_new_code|192\.168/);
});

test("pairingErrorText gives the generic text when there is no usable error", () => {
  for (const err of [undefined, null, {}, new Error("boom SECRET"), "invalid_code"]) {
    assert.equal(pairingErrorText(err), "Pairing failed.");
  }
});

test("pairingErrorText appends a detail in brackets to known and unknown errors", () => {
  assert.equal(pairingErrorText({ code: "rate_limited", detail: "retry in 120 s" }),
    "Too many attempts. Wait a few minutes and ask for a new code. (retry in 120 s)");
  assert.equal(pairingErrorText({ code: "nope", detail: "HTTP 418" }), "Pairing failed. (HTTP 418)");
  assert.equal(pairingErrorText({ code: "unavailable", detail: "" }), "The Station is unavailable.");
});

// --- unpaired: the form -----------------------------------------------------

test("with nothing restored the card shows the pairing form and reports no client", async () => {
  const service = fakeService();
  const { root, clients } = await mount(service);
  assert.equal(service.count("restore"), 1);
  assert.equal(all(root).find((n) => n.tag === "h2").textContent, "Pair with your Station");
  assert.equal(badge(root).textContent, "Not paired");
  assert.deepEqual(Object.keys(inputs(root)),
    ["Station address", "Pairing code", "CA fingerprint", "Name for this computer"]);
  assert.equal(inputs(root)["Name for this computer"].value, "OceanMail Desktop");
  assert.equal(inputs(root)["Name for this computer"].attributes.maxlength, "64");
  assert.ok(button(root, "Pair"));
  assert.equal(status(root).textContent, "");
  assert.match(text(root), /can read nothing until a Station admin approves it/);
  assert.deepEqual(clients, []);
  assert.deepEqual(service.calls.map(([name]) => name), ["restore"]);
});

test("a failing restore falls back to the form", async () => {
  const service = fakeService({ restore: async () => { throw new Error("storage broken"); } });
  const { root } = await mount(service);
  assert.equal(badge(root).textContent, "Not paired");
  assert.ok(button(root, "Pair"));
  assert.doesNotMatch(text(root), /storage broken/);
});

test("the default computer name can be supplied by the caller", async () => {
  const { root } = await mount(fakeService(), { defaultLabel: "Nav station PC" });
  assert.equal(inputs(root)["Name for this computer"].value, "Nav station PC");
});

test("submitting calls the service once with the entered code and label, then shows the paired state", async () => {
  const client = fakeClient();
  const service = fakeService({ pair: async () => ({ record: RECORD, client }) });
  const { root, clients } = await mount(service);
  fill(root, { label: "Chart table laptop" });
  button(root, "Pair").fire("click");
  // Synchronous part of the click: validated, permission requested, button locked.
  assert.equal(button(root, "Pair").disabled, true);
  assert.equal(status(root).textContent, "Connecting to the Station…");
  assert.equal(service.count("requestHostPermission"), 1);
  await settle();

  assert.equal(service.count("prepare"), 1);
  assert.deepEqual(service.calls.find(([name]) => name === "prepare")[1], {
    address: "192.168.4.1:8443", code: "ABCDE-12345", fingerprint: CA_SHA256, label: "Chart table laptop"
  });
  assert.equal(service.count("pair"), 1);
  const prepared = service.calls.find(([name]) => name === "pair")[1];
  assert.equal(prepared.code, "ABCDE-12345");
  assert.equal(prepared.label, "Chart table laptop");
  assert.equal(service.calls.find(([name]) => name === "requestHostPermission")[1], prepared);
  assert.deepEqual(service.calls.map(([name]) => name), ["restore", "prepare", "requestHostPermission", "pair"]);

  assert.equal(badge(root).textContent, "Paired");
  assert.equal(button(root, "Pair"), undefined);
  assert.deepEqual(clients, [client]);
  assert.equal(client.contextCalls, 1);
});

test("a validation error from prepare shows the mapped text and contacts nothing", async () => {
  const service = fakeService({ prepare: () => { throw codeError("invalid_code"); } });
  const { root, clients } = await mount(service);
  fill(root, { code: "nope" });
  button(root, "Pair").fire("click");
  await settle();
  assert.equal(status(root).textContent, DOCUMENTED_ERROR_TEXT.invalid_code);
  assert.equal(service.count("requestHostPermission"), 0);
  assert.equal(service.count("pair"), 0);
  assert.notEqual(button(root, "Pair").disabled, true);
  assert.deepEqual(clients, []);
});

test("a refused host permission shows the permission text and does not pair", async () => {
  const service = fakeService({ requestHostPermission: async () => false });
  const { root, clients } = await mount(service);
  fill(root);
  button(root, "Pair").fire("click");
  await settle();
  assert.equal(status(root).textContent, DOCUMENTED_ERROR_TEXT.permission_denied);
  assert.equal(service.count("pair"), 0);
  assert.equal(button(root, "Pair").disabled, false);
  assert.equal(badge(root).textContent, "Not paired");
  assert.deepEqual(clients, []);
});

test("a service error shows the mapped text and leaves the form usable for another try", async () => {
  let attempt = 0;
  const client = fakeClient();
  const service = fakeService({
    pair: async () => {
      if (attempt++ === 0) throw codeError("pairing_rejected");
      return { record: RECORD, client };
    }
  });
  const { root, clients } = await mount(service);
  fill(root, { code: "AAAAA-11111" });
  const pairBtn = button(root, "Pair");
  pairBtn.fire("click");
  await settle();

  assert.equal(status(root).textContent, DOCUMENTED_ERROR_TEXT.pairing_rejected);
  assert.equal(badge(root).textContent, "Not paired");
  assert.equal(pairBtn.disabled, false);
  assert.equal(button(root, "Pair"), pairBtn);
  // What the user typed is still there to correct.
  assert.equal(inputs(root)["Pairing code"].value, "AAAAA-11111");
  assert.equal(inputs(root)["Station address"].value, "192.168.4.1:8443");
  assert.equal(service.count("pair"), 1);
  assert.deepEqual(clients, []);

  inputs(root)["Pairing code"].value = "BBBBB-22222";
  pairBtn.fire("click");
  await settle();
  assert.equal(service.count("pair"), 2);
  assert.equal(service.calls.filter(([name]) => name === "pair")[1][1].code, "BBBBB-22222");
  assert.equal(badge(root).textContent, "Paired");
  assert.deepEqual(clients, [client]);
});

test("an unknown service error shows only the generic text", async () => {
  const err = codeError("mystery");
  err.message = "private key d=SECRET-D leaked in message";
  const service = fakeService({ pair: async () => { throw err; } });
  const { root } = await mount(service);
  fill(root);
  button(root, "Pair").fire("click");
  await settle();
  assert.equal(status(root).textContent, "Pairing failed.");
  assert.doesNotMatch(rendered(root), /SECRET-D|mystery/);
});

// --- paired -----------------------------------------------------------------

test("a restored pairing shows the Station, this computer's label and a shortened CA fingerprint", async () => {
  const client = fakeClient();
  const service = fakeService({ restore: async () => ({ record: RECORD, client, problem: null }) });
  const { root, clients } = await mount(service);
  assert.equal(all(root).find((n) => n.tag === "h2").textContent, "Station pairing");
  assert.equal(badge(root).textContent, "Paired");
  assert.equal(badge(root).className, "badge badge-success");

  const fields = Object.fromEntries(all(root).filter((n) => n.className === "field")
    .map((n) => [n.children[0].textContent, n.children[1].textContent]));
  assert.equal(fields.Station, "station-lab-1");
  assert.equal(fields.Address, "https://192.168.4.1:8443");
  assert.equal(fields["This computer"], "Chart table laptop");
  assert.equal(fields["Device id"], "dev-42");
  assert.equal(fields["CA fingerprint"], "01:23:45:67:89:ab:cd:ef…");
  assert.equal(fields.Paired, new Date(RECORD.pairedAtUnix * 1000).toLocaleString());
  // Shortened: the full fingerprint is nowhere on the page.
  assert.doesNotMatch(rendered(root), new RegExp(CA_SHA256));

  assert.deepEqual(clients, [client]);
  assert.equal(service.count("pair"), 0);
  assert.equal(button(root, "Pair"), undefined);
});

test("#366 the card shows this computer's key fingerprint, and while waiting says who sees the same", async () => {
  const keyFingerprint = Array(16).fill("ab12").join(" ");
  const SAME = /The admin sees the same key fingerprint/;
  const waiting = fakeClient(undefined, { accessRequest: async () => ({ requested: [], removedAtUnix: 1765600000 }) });
  const asks = await mount(fakeService({ restore: async () => ({ record: RECORD, client: waiting, problem: null, keyFingerprint }) }),
    { later: () => null });
  assert.equal(value(asks.root, "Key fingerprint"), keyFingerprint);
  assert.match(rendered(asks.root), SAME);

  const approved = await mount(fakeService({ restore: async () => ({ record: RECORD, client: fakeClient(), problem: null, keyFingerprint }) }));
  assert.equal(value(approved.root, "Key fingerprint"), keyFingerprint);
  assert.doesNotMatch(rendered(approved.root), SAME);

  // The key store was cleared: nothing to compare.
  const none = await mount(fakeService({ restore: async () => ({ record: RECORD, client: null, problem: "missing_device_key" }) }));
  assert.equal(value(none.root, "Key fingerprint"), "Not available");
});

test("the paired state never renders a token or private key material", async () => {
  const secrets = {
    token: "TOKEN-aaaa-SECRET",
    sessionToken: "SESSION-bbbb-SECRET",
    privateKey: "-----BEGIN PRIVATE KEY-----MIISECRET",
    privateKeyJwk: { kty: "EC", d: "JWK-D-SECRET" },
    pairingCode: "CODE-SECRET"
  };
  const client = Object.assign(fakeClient(async () => ({ permissions: ["mail.read"], token: "CTX-TOKEN-SECRET" })),
    { token: "CLIENT-TOKEN-SECRET", privateKey: { d: "CLIENT-D-SECRET" } });
  const state = { record: { ...RECORD, ...secrets }, client, problem: null, ...secrets };
  const { root } = await mount(fakeService({ restore: async () => state }));
  assert.equal(badge(root).textContent, "Paired");
  const page = rendered(root);
  assert.doesNotMatch(page, /SECRET/);
  assert.doesNotMatch(page, /PRIVATE KEY/);
  assert.doesNotMatch(page, /\[object Object\]/);
  // No markup either: mount() uses a fake whose innerHTML setter throws.
});

test("pairing through the form does not render the code or secrets the service returns", async () => {
  const client = Object.assign(fakeClient(), { token: "CLIENT-TOKEN-SECRET" });
  const service = fakeService({
    pair: async () => ({ record: { ...RECORD, privateKey: "KEY-SECRET" }, client, token: "PAIR-TOKEN-SECRET" })
  });
  const { root } = await mount(service);
  fill(root, { code: "ZZZZZ-99999" });
  button(root, "Pair").fire("click");
  await settle();
  assert.equal(badge(root).textContent, "Paired");
  assert.doesNotMatch(rendered(root), /SECRET|ZZZZZ-99999/);
});

test("the paired state reports no permissions honestly, and lists granted ones", async () => {
  const none = await mount(fakeService({ restore: async () => ({ record: RECORD, client: fakeClient(), problem: null }) }));
  assert.equal(status(none.root).textContent,
    "Paired. This computer has no permissions yet; a Station admin grants them.");

  const client = fakeClient(async () => ({ permissions: ["mail.read", "status.read"] }));
  const some = await mount(fakeService({ restore: async () => ({ record: RECORD, client, problem: null }) }));
  assert.equal(status(some.root).textContent,
    "Paired. Permissions granted by the Station: mail.read, status.read.");
});

test("a failed permission check shows the mapped text and can be retried", async () => {
  let fail = true;
  const client = fakeClient(async () => {
    if (fail) throw codeError("unavailable");
    return { permissions: [] };
  });
  const { root } = await mount(fakeService({ restore: async () => ({ record: RECORD, client, problem: null }) }));
  assert.equal(status(root).textContent, DOCUMENTED_ERROR_TEXT.unavailable);
  assert.equal(badge(root).textContent, "Paired");
  fail = false;
  await button(root, "Check permissions").fire("click");
  assert.equal(client.contextCalls, 2);
  assert.match(status(root).textContent, /^Paired\. This computer has no permissions yet/);
});

const REFUSED = "The Station did not accept this computer's key. It may have been revoked. Forget this Station, then pair again with a new code.";

test("#359 a computer revoked after its approval stops saying Paired, and the page reads the Station again", async () => {
  let revoked = false;
  const client = fakeClient(async () => ({ permissions: ["station_status_read"] }),
    { accessRequest: async () => { if (revoked) throw codeError("unauthorized"); return null; } });
  const { root, clients } = await mount(fakeService({ restore: async () => ({ record: RECORD, client, problem: null }) }));
  assert.equal(badge(root).textContent, "Paired");
  assert.deepEqual(clients, [client]);

  revoked = true;
  await button(root, "Check permissions").fire("click");
  assert.equal(badge(root).textContent, "Needs attention");
  assert.equal(badge(root).className, "badge badge-warning");
  assert.equal(status(root).textContent, REFUSED);
  assert.deepEqual(clients, [client, null, client]);

  // Asking once more is no news, so nothing else is read again.
  await button(root, "Check permissions").fire("click");
  assert.equal(status(root).textContent, REFUSED);
  assert.equal(clients.length, 3);

  // A Station that takes the key again (its database was restored) is.
  revoked = false;
  await button(root, "Check permissions").fire("click");
  assert.equal(badge(root).textContent, "Paired");
  assert.deepEqual(clients.slice(3), [null, client]);
});

test("#359 revoked between the two questions of a check, or before the page opened: not shown as Paired", async () => {
  const client = fakeClient(async () => { throw codeError("unauthorized"); });
  const { root } = await mount(fakeService({ restore: async () => ({ record: RECORD, client, problem: null }) }));
  assert.equal(badge(root).textContent, "Needs attention");
  assert.equal(status(root).textContent, REFUSED);

  const gone = fakeClient(undefined, { accessRequest: async () => { throw codeError("unauthorized"); } });
  const opened = await mount(fakeService({ restore: async () => ({ record: RECORD, client: gone, problem: null }) }));
  assert.equal(badge(opened.root).textContent, "Needs attention");
  assert.equal(status(opened.root).textContent, REFUSED);
  assert.deepEqual(opened.clients, [gone]);
});

test("a pairing with a problem needs attention, explains it and cannot be checked", async () => {
  for (const [problem, expected] of [
    ["missing_device_key", /device key is missing.*Forget this Station and pair again/],
    ["ca_not_trusted", /certificate authority is no longer trusted.*Forget this Station and pair again/],
    ["something_else", /^This pairing cannot be used\.$/]
  ]) {
    const { root, clients } = await mount(fakeService({
      restore: async () => ({ record: RECORD, client: null, problem })
    }));
    assert.equal(badge(root).textContent, "Needs attention");
    assert.equal(badge(root).className, "badge badge-warning");
    assert.match(status(root).textContent, expected);
    assert.equal(button(root, "Check permissions").disabled, true);
    assert.notEqual(button(root, "Forget this Station").disabled, true);
    assert.deepEqual(clients, [null]);
  }
});

// --- forgetting -------------------------------------------------------------

test("forgetting calls the service once for this pairing, clears the client and returns to the form", async () => {
  const client = fakeClient();
  const service = fakeService({ restore: async () => ({ record: RECORD, client, problem: null }) });
  const { root, clients } = await mount(service);
  await button(root, "Forget this Station").fire("click");
  assert.deepEqual(service.calls.filter(([name]) => name === "forget"),
    [["forget", { origin: RECORD.origin, deviceId: RECORD.deviceId }]]);
  assert.deepEqual(clients, [client, null]);
  assert.equal(badge(root).textContent, "Not paired");
  assert.ok(button(root, "Pair"));
  assert.doesNotMatch(rendered(root), /station-lab-1|dev-42/);
});

test("a failed forget keeps the pairing and the client and lets the user try again", async () => {
  const client = fakeClient();
  const service = fakeService({
    restore: async () => ({ record: RECORD, client, problem: null }),
    forget: async () => { throw new Error("cert removal failed SECRET"); }
  });
  const { root, clients } = await mount(service);
  const forgetBtn = button(root, "Forget this Station");
  await forgetBtn.fire("click");
  assert.match(status(root).textContent, /Nothing was forgotten; try again\./);
  assert.doesNotMatch(rendered(root), /SECRET/);
  assert.equal(forgetBtn.disabled, false);
  assert.equal(badge(root).textContent, "Paired");
  assert.deepEqual(clients, [client]);
});

test("a pairing changed in another window is reported and not forgotten again", async () => {
  const client = fakeClient();
  const service = fakeService({
    restore: async () => ({ record: RECORD, client, problem: null }),
    forget: async () => { throw codeError("pairing_changed"); }
  });
  const { root, clients } = await mount(service);
  const forgetBtn = button(root, "Forget this Station");
  await forgetBtn.fire("click");
  assert.match(status(root).textContent, /forgotten or replaced in another window\. Reload this page/);
  assert.equal(forgetBtn.disabled, true);
  assert.deepEqual(clients, [client]);
  assert.equal(button(root, "Pair"), undefined);
});

test("nothing is rendered as markup in either state", async () => {
  const unpaired = await mount(fakeService());
  const paired = await mount(fakeService({ restore: async () => ({ record: RECORD, client: fakeClient(), problem: null }) }));
  // mount() uses a fake whose innerHTML setter throws: both mounts above
  // would have failed on a markup write. Check the fake really refuses it.
  for (const { root } of [unpaired, paired]) assert.ok(elements(root).length > 0);
  installDocument(Element);
  assert.throws(() => { new Element("div").innerHTML = "<b>x</b>"; }, /must not write innerHTML/);
});

// --- #78: lookups use own keys only ------------------------------------------
// A code or problem named like an Object.prototype property must not resolve
// through the prototype to a function or object.

const PROTOTYPE_NAMES = ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf", "isPrototypeOf"];

test("#78 pairingErrorText gives the generic string for codes named like Object.prototype properties", () => {
  for (const code of PROTOTYPE_NAMES) {
    const shown = pairingErrorText({ code });
    assert.equal(typeof shown, "string", code);
    assert.equal(shown, "Pairing failed.", code);
    assert.equal(pairingErrorText({ code, detail: "HTTP 418" }), "Pairing failed. (HTTP 418)", code);
  }
});

test("#78 a pairing problem named like an Object.prototype property shows the generic text", async () => {
  for (const problem of PROTOTYPE_NAMES) {
    const { root } = await mount(fakeService({
      restore: async () => ({ record: RECORD, client: null, problem })
    }));
    assert.equal(status(root).textContent, "This pairing cannot be used.", problem);
    assert.equal(button(root, "Check permissions").disabled, true, problem);
  }
});

// --- #328: the stored pairing changed in another tab --------------------------

async function mountCard(service) {
  installDocument(Element);
  const root = new Element("div");
  const clients = [];
  const card = await mountStationPairing(root, { service, onClient: (client) => clients.push(client) });
  return { root, clients, card };
}

test("#328 forgotten in another tab: the card shows the form and the old client is dropped", async () => {
  let stored = { record: RECORD, client: fakeClient(), problem: null };
  const { root, clients, card } = await mountCard(fakeService({ restore: async () => stored }));
  stored = null;
  await card.pairingChanged();
  assert.equal(clients.at(-1), null);
  assert.equal(badge(root).textContent, "Not paired");
  assert.equal(status(root).textContent, "This Station was forgotten in another window.");
});

test("#328 paired in another tab: the card shows it and hands over its client", async () => {
  let stored = null;
  const { root, clients, card } = await mountCard(fakeService({ restore: async () => stored }));
  const client = fakeClient();
  stored = { record: RECORD, client, problem: null };
  await card.pairingChanged();
  assert.deepEqual(clients, [client]);
  assert.equal(badge(root).textContent, "Paired");
});

test("#328 replaced by another Station in another tab: the card follows it", async () => {
  let stored = { record: RECORD, client: fakeClient(), problem: null };
  const { root, clients, card } = await mountCard(fakeService({ restore: async () => stored }));
  stored = { record: { ...RECORD, stationId: "station-lab-2", deviceId: "dev-43" }, client: fakeClient(), problem: null };
  await card.pairingChanged();
  assert.equal(clients.at(-1), stored.client);
  assert.match(text(root), /station-lab-2/);
});

test("#328 the card's own pairing: its event neither restarts the attempt nor hands over a second client", async () => {
  let stored = null;
  const client = fakeClient();
  let card;
  const service = fakeService({
    restore: async () => stored,
    pair: async () => {
      stored = { record: RECORD, client: fakeClient(), problem: null };
      await card.pairingChanged();
      return { record: RECORD, client };
    }
  });
  const mounted = await mountCard(service);
  card = mounted.card;
  fill(mounted.root);
  button(mounted.root, "Pair").click();
  await settle();
  await card.pairingChanged();
  assert.deepEqual(mounted.clients, [client]);
  assert.equal(client.contextCalls, 1);
});

test("#328 an event with nothing changed keeps a half-filled form", async () => {
  const { root, card } = await mountCard(fakeService());
  fill(root, { address: "10.0.0.5:8443" });
  await card.pairingChanged();
  assert.equal(inputs(root)["Station address"].value, "10.0.0.5:8443");
});

test("#328 forgotten in another tab while this card's permission check runs: followed once the check ends", async () => {
  let stored = null;
  let answer;
  const client = fakeClient(() => new Promise((resolve) => { answer = resolve; }));
  const service = fakeService({
    restore: async () => stored,
    pair: async () => (stored = { record: RECORD, client, problem: null })
  });
  const { root, clients, card } = await mountCard(service);
  fill(root);
  button(root, "Pair").click();
  await settle();
  assert.equal(badge(root).textContent, "Paired");
  stored = null;
  await card.pairingChanged();
  answer({ permissions: [] });
  await settle();
  assert.deepEqual(clients, [client, null]);
  assert.equal(badge(root).textContent, "Not paired");
});

test("#350 paired in another tab while this card's own pairing starts: the card waits for its attempt, then follows", async () => {
  // The storage event's restore is held until this card's Pair has been
  // pressed, so the second busy check in pairingChanged() is the only thing
  // that keeps the card from swapping under the running attempt.
  let stored = null;
  let heldRestore = null;
  let refusePair;
  const otherClient = fakeClient();
  const other = { record: { ...RECORD, stationId: "station-lab-2", deviceId: "dev-43" }, client: otherClient, problem: null };
  const service = fakeService({
    restore: async () => (heldRestore ? heldRestore.promise : stored),
    pair: () => new Promise((resolve, reject) => { refusePair = reject; })
  });
  const { root, clients, card } = await mountCard(service);
  assert.equal(badge(root).textContent, "Not paired");

  // 2. Another tab pairs; its event starts pairingChanged(), whose restore waits.
  stored = other;
  let releaseRestore;
  heldRestore = { promise: new Promise((resolve) => { releaseRestore = resolve; }) };
  const changed = card.pairingChanged();
  assert.equal(service.count("restore"), 2);

  // 3. The user presses Pair in this card.
  fill(root);
  button(root, "Pair").click();
  await settle();
  assert.equal(service.count("pair"), 1);

  // 4. The held restore comes back with the other tab's pairing.
  heldRestore = null;
  releaseRestore(other);
  await changed;
  await settle();
  assert.equal(badge(root).textContent, "Not paired", "the form stays while this card's attempt runs");
  assert.equal(button(root, "Pair").disabled, true);
  assert.equal(status(root).textContent, "Connecting to the Station…");
  assert.deepEqual(clients, [], "no client is handed over while this card's attempt runs");

  // The attempt ends (the Station profile is already paired), and the
  // remembered change is looked at then.
  refusePair(codeError("already_paired"));
  await settle();
  await settle();
  assert.equal(service.count("restore"), 3);
  assert.deepEqual(clients, [otherClient]);
  assert.equal(badge(root).textContent, "Paired");
  assert.match(text(root), /station-lab-2/);
});

// --- #342: code first, then ask for access and wait for approval --------------

const UNTIL = 1765600000;
const waitingFor = (...requested) => ({ requested, removedAtUnix: UNTIL });

// A device client the Station has not approved. `station.request` is its
// answer: a request, null once approved, or an Error to throw.
function waitingClient(station, extra = {}) {
  const client = fakeClient(async () => ({ permissions: ["station_status_read"] }), {
    asked: [], withdrawn: 0,
    accessRequest: async () => {
      if (station.request instanceof Error) throw station.request;
      return station.request;
    },
    requestAccess: async (permissions) => {
      client.asked.push(permissions);
      station.request = waitingFor(...permissions);
      return station.request;
    },
    withdrawPairing: async () => { client.withdrawn++; return true; },
    ...extra
  });
  return client;
}

async function mountWaiting({ station = { request: waitingFor() }, record = RECORD, now = UNTIL - 1000, client, service } = {}) {
  const timers = [];
  const device = client ?? waitingClient(station);
  const svc = fakeService({ restore: async () => ({ record, client: device, problem: null }), ...service });
  const mounted = await mount(svc, { later: (fn, ms) => { timers.push({ fn, ms }); }, nowUnix: () => now });
  await settle();
  return { ...mounted, station, client: device, service: svc, timers,
    poll: async () => { timers.at(-1).fn(); await settle(); } };
}

function boxes(root) {
  return Object.fromEntries(all(root).filter((n) => n.attributes.type === "checkbox")
    .map((n) => [n.attributes.value, n]));
}
function requestStatus(root) { return all(root).find((n) => n.className === "gap-note pairing-request-status"); }

test("#342 pairing with the code leads to the access request, not to access", async () => {
  const client = waitingClient({ request: waitingFor() });
  const { root } = await mount(fakeService({ pair: async () => ({ record: RECORD, client }) }), { later: () => {} });
  fill(root);
  button(root, "Pair").fire("click");
  await settle();
  assert.equal(badge(root).textContent, "Waiting for approval");
  assert.equal(badge(root).className, "badge badge-warning");
  assert.match(status(root).textContent, /Choose the access this computer needs/);
  assert.equal(client.contextCalls, 0);
  assert.deepEqual(Object.keys(boxes(root)), ["auth_context_read", "station_status_read", "outbound_evidence_read"]);
  assert.ok(Object.values(boxes(root)).every((box) => box.checked === false));
  assert.match(text(root), /After the approval, sign each mail account in on its Sent status or Available page/);
});

test("#342 the ticked access goes to the Station as one request, and can be changed", async () => {
  const { root, client } = await mountWaiting();
  boxes(root).auth_context_read.checked = true;
  boxes(root).station_status_read.checked = true;
  button(root, "Ask for this access").fire("click");
  await settle();
  assert.deepEqual(client.asked, [["auth_context_read", "station_status_read"]]);
  assert.match(status(root).textContent, /^Waiting for a Station admin to approve/);
  assert.equal(boxes(root).station_status_read.checked, true);

  boxes(root).auth_context_read.checked = false;
  button(root, "Change the request").fire("click");
  await settle();
  assert.deepEqual(client.asked[1], ["station_status_read"]);
  assert.equal(boxes(root).auth_context_read.checked, false);
});

test("#342 a request that could not be sent says so, keeps the ticks and can be sent again", async () => {
  let fail = true;
  const station = { request: waitingFor() };
  const client = waitingClient(station);
  const send = client.requestAccess;
  client.requestAccess = async (p) => { if (fail) throw codeError("connection_failed"); return send(p); };
  const { root } = await mountWaiting({ station, client });
  boxes(root).station_status_read.checked = true;
  button(root, "Ask for this access").fire("click");
  await settle();
  assert.match(requestStatus(root).textContent, /^The request was not sent\. Could not reach/);
  assert.equal(boxes(root).station_status_read.checked, true);
  assert.equal(button(root, "Ask for this access").disabled, false);
  fail = false;
  button(root, "Ask for this access").fire("click");
  await settle();
  assert.deepEqual(client.asked, [["station_status_read"]]);
});

test("#342 while it waits the card looks again, keeps half-made choices and shows the approval", async () => {
  const { root, clients, client, station, service, timers, poll } = await mountWaiting();
  assert.equal(timers.at(-1).ms, 30_000);
  assert.deepEqual(service.calls.at(-1), ["noteWaiting", { origin: RECORD.origin, deviceId: RECORD.deviceId }, UNTIL]);
  boxes(root).outbound_evidence_read.checked = true;
  await poll();
  assert.equal(boxes(root).outbound_evidence_read.checked, true);

  station.request = codeError("connection_failed");
  await poll();
  assert.equal(badge(root).textContent, "Waiting for approval");

  station.request = null;
  const count = timers.length;
  await poll();
  assert.equal(badge(root).textContent, "Paired");
  assert.equal(status(root).textContent, "Paired. Permissions granted by the Station: station_status_read.");
  assert.deepEqual(boxes(root), {});
  // The page's Station parts read again through the same client.
  assert.deepEqual(clients, [client, null, client]);
  assert.deepEqual(service.calls.at(-1).slice(0, 1).concat(service.calls.at(-1)[2]), ["noteWaiting", null]);
  assert.equal(timers.length, count);
});

test("#342 approved without the right to read its own permissions is not shown as a failure", async () => {
  const client = fakeClient(async () => { throw codeError("forbidden"); });
  const { root } = await mountWaiting({ client });
  assert.equal(badge(root).textContent, "Paired");
  assert.match(status(root).textContent, /^Paired and approved\./);
});

test("#342 a pairing the Station no longer accepts claims no proven cause, and allows a new one", async () => {
  for (const [now, words] of [
    [UNTIL - 1, / A Station admin refused or removed it\./],
    // A passed deadline doesn't prove expiry.
    [UNTIL, / Nobody approved it in time, or a Station admin refused or removed it\./]
  ]) {
    // Found while the card is open, and found at the next start.
    const open = await mountWaiting({ now });
    open.station.request = codeError("unauthorized");
    await open.poll();
    const later = await mountWaiting({ now, station: { request: codeError("unauthorized") },
      record: { ...RECORD, waitingUntilUnix: UNTIL } });
    for (const { root } of [open, later]) {
      assert.equal(badge(root).textContent, "No longer paired");
      assert.match(status(root).textContent, /^The Station no longer accepts this computer's pairing\./);
      assert.match(status(root).textContent, words);
      assert.match(status(root).textContent, /Forget this Station, then pair again with a new code\./);
      assert.deepEqual(boxes(root), {});
      await button(root, "Forget this Station").fire("click");
      assert.ok(button(root, "Pair"));
    }
  }
});

test("#342 cancelling withdraws at the Station, forgets it here and returns to the form", async () => {
  const { root, clients, client, service } = await mountWaiting();
  button(root, "Cancel this pairing").fire("click");
  await settle();
  assert.equal(client.withdrawn, 1);
  assert.equal(service.count("forget"), 1);
  assert.equal(badge(root).textContent, "Not paired");
  assert.match(status(root).textContent, /^You cancelled this pairing\./);
  assert.ok(button(root, "Pair"));
  assert.equal(clients.at(-1), null);
});

test("#342 a cancel the Station did not take forgets nothing", async () => {
  const station = { request: waitingFor() };
  const client = waitingClient(station, { withdrawPairing: async () => { throw codeError("connection_failed"); } });
  const { root, service } = await mountWaiting({ station, client });
  button(root, "Cancel this pairing").fire("click");
  await settle();
  assert.match(requestStatus(root).textContent, /^The pairing was not cancelled\./);
  assert.equal(service.count("forget"), 0);
  assert.equal(button(root, "Cancel this pairing").disabled, false);
});

test("#342 a cancel that crosses the approval keeps the pairing and shows it approved", async () => {
  const station = { request: waitingFor() };
  const client = waitingClient(station, { withdrawPairing: async () => { station.request = null; return false; } });
  const { root, service } = await mountWaiting({ station, client });
  button(root, "Cancel this pairing").fire("click");
  await settle();
  assert.equal(badge(root).textContent, "Paired");
  assert.equal(service.count("forget"), 0);
});

test("#342 cancelled at the Station but not removed here: says so and leaves Forget", async () => {
  const { root } = await mountWaiting({ service: { forget: async () => { throw new Error("SECRET"); } } });
  button(root, "Cancel this pairing").fire("click");
  await settle();
  assert.equal(badge(root).textContent, "Cancelled");
  assert.match(status(root).textContent, /cancelled on the Station.*Press Forget this Station/);
  assert.doesNotMatch(rendered(root), /SECRET/);
  assert.notEqual(button(root, "Forget this Station").disabled, true);
});

test("#342 a look that is due after the Station was forgotten does nothing", async () => {
  const { root, timers, station } = await mountWaiting();
  await button(root, "Forget this Station").fire("click");
  station.request = null;
  timers.at(-1).fn();
  await settle();
  assert.equal(badge(root).textContent, "Not paired");
});

// --- #363: the waiting card keeps exactly one look going ----------------------

// The client's accessRequest, counted.
function countLooks(client) {
  const ask = client.accessRequest;
  client.looks = 0;
  client.accessRequest = async () => { client.looks++; return ask(); };
  return client;
}

for (const [action, label, breakIt] of [
  ["ask", "Ask for this access", (client) => { client.requestAccess = async () => { throw codeError("connection_failed"); }; }],
  ["cancel", "Cancel this pairing", (client) => { client.withdrawPairing = async () => { throw codeError("connection_failed"); }; }]
]) {
  test(`#363 after a failed ${action} the card looks again in 30 s, and shows an approval found then`, async () => {
    const station = { request: waitingFor() };
    const client = waitingClient(station);
    breakIt(client);
    const { root, timers } = await mountWaiting({ station, client });
    const before = timers.length;
    button(root, label).fire("click");
    await settle();
    assert.match(requestStatus(root).textContent, /^The (request was not sent|pairing was not cancelled)\./);
    // The look scheduled before the click no longer runs, so a new one is due.
    assert.equal(timers.length, before + 1);
    assert.equal(timers.at(-1).ms, 30_000);

    station.request = null;
    for (const { fn } of timers) fn();
    await settle();
    assert.equal(badge(root).textContent, "Paired");
  });
}

test("#363 Check permissions while waiting leaves one look due, not two", async () => {
  const station = { request: waitingFor() };
  const client = countLooks(waitingClient(station));
  const { root, timers } = await mountWaiting({ station, client });
  assert.equal(client.looks, 1);
  await button(root, "Check permissions").fire("click");
  await settle();
  assert.equal(client.looks, 2);
  assert.equal(timers.length, 2);

  // Every timer fires; only the newest may look.
  for (const { fn } of timers.splice(0)) fn();
  await settle();
  assert.equal(client.looks, 3);
  assert.equal(timers.length, 1, "that look schedules the next one, and only one");
  for (const { fn } of timers.splice(0)) fn();
  await settle();
  assert.equal(client.looks, 4);
});

test("#363 a computer that never waited and is refused keeps the revoked text, not the waiting card's", async () => {
  const client = fakeClient(undefined, { accessRequest: async () => { throw codeError("unauthorized"); } });
  const { root } = await mountWaiting({ client });
  assert.equal(status(root).textContent, REFUSED);
  assert.doesNotMatch(status(root).textContent, /no longer accepts this computer's pairing/);
});

// #375: while waiting without a fingerprint (the digest failed), the card has
// nothing to compare, so it doesn't point the admin at one.
test("#375 waiting without a key fingerprint shows Not available and no admin note", async () => {
  const { root } = await mountWaiting();
  assert.equal(badge(root).textContent, "Waiting for approval");
  assert.equal(value(root, "Key fingerprint"), "Not available");
  assert.doesNotMatch(rendered(root), /The admin sees the same key fingerprint/);
});
