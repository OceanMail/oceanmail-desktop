import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountSentStationView } from "./sent-station-view.js";
import { ACCOUNT_SENT_MAX } from "../../station/status-parse.js";
import { descendants, elementRefusingMarkup, installDocument, textParts } from "./test-support/fake-dom.js";

// The Station's answers here are already parsed (station/device-pairing.test.js
// covers the parsing). Control state and text only, not Thunderbird layout.
const Element = elementRefusingMarkup("the Sent status page must not write innerHTML");
const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

const SHIP = Object.freeze({ email: "ship@station.test", name: "Ship One", login: "ship" });
const BOB = Object.freeze({ email: "bob@station.test", name: "Bob", login: "bob" });
const SAMPLE = /Weather report|Arrival notice|Engine photo|Parts request|[Dd]emo|[Ss]ample/;
const coded = (code) => Object.assign(new Error("x"), { code });
const message = (id, patch = {}) => ({
  observation_id: id, message_id: `<${id}@ship.test>`, strongest_recorded_step: "accepted_into_station_postfix",
  currently_present_in_postfix: true, submitted_at_unix: 1_700_000_000, waiting_for_link: false, next_hop_answer: null, ...patch
});
const sent = (accountId, messages) => ({ account_id: accountId, binding_source: "b", messages, note: "n" });
const text = (root) => textParts(root).join(" ");
const ids = (root) => descendants(root).filter((n) => n.tag === "td" && /@ship\.test>$/.test(n.textContent)).map((n) => n.textContent);
const button = (root, words) => descendants(root).find((n) => n.tag === "button" && n.textContent === words);

function client(byAccount, { grants = [], ...more } = {}) {
  const calls = [];
  const fake = {
    calls,
    accountSent: async (login, options) => {
      calls.push([login, options]);
      const answer = byAccount[login];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    accountGrants: async () => grants,
    ...more
  };
  return fake;
}

async function mount(account, fake, container) {
  if (!container) { installDocument(Element); container = new Element("main"); }
  await mountSentStationView(container, account, { getClient: async () => fake });
  return container;
}

test("the account's own messages, mail still at the Station first, read under the login with the full limit", async () => {
  const fake = client({ ship: sent("ship", [
    message("T1", { currently_present_in_postfix: false, strongest_recorded_step: "ocp_custody_received_by_next_hop",
      next_hop_answer: { observed_at_unix: 1, status: 0, peer_authenticated: true, text: "stored by wkrp" } }),
    message("Q1"), message("U1", { currently_present_in_postfix: false, strongest_recorded_step: null, message_id: null })
  ]) });
  const root = await mount(SHIP, fake);
  assert.deepEqual(fake.calls, [["ship", { limit: ACCOUNT_SENT_MAX }]]);
  const badges = descendants(root).filter((n) => n.tag === "span" && /\bbadge\b/.test(n.className)).map((n) => n.textContent);
  assert.deepEqual(badges, ["Queued", "In Transit", "Unknown"]);
  assert.match(text(root), /At the Station \(1\)/);
  assert.match(text(root), /stored by wkrp/);
  assert.match(text(root), /Not known to the Station/);
  assert.doesNotMatch(text(root), SAMPLE);
});

test("no sent mail is an empty list that says what the Station records, never sample rows", async () => {
  const root = await mount(SHIP, client({ ship: sent("ship", []) }));
  assert.match(text(root), /no sent mail recorded for this account/);
  assert.match(text(root), /only when the account logs in to send/);
  assert.doesNotMatch(text(root), SAMPLE);
});

test("each problem says why, with no rows; only a missing sign-in shows the form", async () => {
  const granted = [{ accountId: "ship", permissions: ["sent_evidence_read"] }];
  for (const [name, account, fake, why, form] of [
    ["not paired", SHIP, null, /not paired with a Station/, false],
    ["no login", { ...SHIP, login: null }, client({}), /opened without the account's login/, false],
    ["not signed in", SHIP, client({ ship: coded("forbidden") }), /not signed in to the Station yet/, true],
    ["not allowed", SHIP, client({ ship: coded("forbidden") }, { grants: granted }), /A Station admin can allow it/, false],
    ["waiting", SHIP, client({ ship: coded("waiting_for_approval") }), /waits for a Station admin's approval/, false],
    ["refused", SHIP, client({ ship: coded("unauthorized") }), /refused this computer \(401\)/, false],
    ["silent", SHIP, client({ ship: coded("connection_failed") }), /not answering/, false],
    ["invalid", SHIP, client({ ship: coded("invalid_response") }), /answered with an error/, false],
    ["odd code", SHIP, client({ ship: coded("constructor") }), /answered with an error/, false],
    ["another account's answer", SHIP, client({ ship: sent("bob", [message("B1")]) }), /answered with an error/, false]
  ]) {
    const root = await mount(account, fake);
    assert.match(text(root), why, name);
    assert.equal(Boolean(button(root, "Sign in")), form, name);
    assert.deepEqual(ids(root), [], name);
    assert.doesNotMatch(text(root), SAMPLE, name);
  }
});

test("signing in sends the typed password once, empties the field, and shows the mail", async () => {
  const given = [];
  const answers = { ship: coded("forbidden") };
  const fake = client(answers, { signInAccount: async (login, password) => {
    given.push([login, password]);
    if (password === "wrong") throw coded("credential_rejected");
    answers.ship = sent("ship", [message("A1")]);
  } });
  const root = await mount(SHIP, fake);
  const form = descendants(root).find((n) => n.tag === "form");
  const password = descendants(form).find((n) => n.tag === "input");
  assert.equal(password.type, "password");
  await form.fire("submit");
  assert.deepEqual(given, [], "an empty password is not sent");
  password.value = "wrong";
  await form.fire("submit");
  assert.equal(password.value, "");
  assert.match(text(root), /did not accept that password/);
  password.value = "right";
  await form.fire("submit");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(given, [["ship", "wrong"], ["ship", "right"]]);
  assert.deepEqual(ids(root), ["<A1@ship.test>"]);
  assert.doesNotMatch(text(root), /right|wrong/);
});

test("signing out asks the Station, then reads again", async () => {
  const answers = { ship: sent("ship", [message("A1")]) };
  const out = [];
  const root = await mount(SHIP, client(answers, { signOutAccount: async (login) => { out.push(login); answers.ship = coded("forbidden"); } }));
  await button(root, "Sign this account out of the Station").fire("click");
  assert.deepEqual(out, ["ship"]);
  assert.ok(button(root, "Sign in"));
  assert.deepEqual(ids(root), []);
});

test("#99: a late answer for one account never lands on another's page", async () => {
  installDocument(Element);
  const root = new Element("main");
  for (const late of [(r) => r.resolve(sent("ship", [message("A1")])), (r) => r.reject(coded("forbidden"))]) {
    const held = Promise.withResolvers ? Promise.withResolvers() : (() => { const d = {}; d.promise = new Promise((a, b) => { d.resolve = a; d.reject = b; }); return d; })();
    const first = mountSentStationView(root, SHIP, { getClient: async () => ({ accountSent: () => held.promise, accountGrants: async () => [] }) });
    await mount(BOB, client({ bob: sent("bob", [message("B1")]) }), root);
    late(held);
    await first;
    assert.deepEqual(ids(root), ["<B1@ship.test>"]);
    assert.doesNotMatch(text(root), /Ship One|ship@station\.test|not signed in/);
  }
});

test("#262: a full list says that older messages may be missing", async () => {
  for (const count of [ACCOUNT_SENT_MAX, ACCOUNT_SENT_MAX - 1]) {
    const root = await mount(SHIP, client({ ship: sent("ship", Array.from({ length: count }, (_, i) => message(`M${i}`))) }));
    assert.equal(/Older messages not shown/.test(text(root)), count === ACCOUNT_SENT_MAX);
    assert.equal(ids(root).length, count);
  }
});
