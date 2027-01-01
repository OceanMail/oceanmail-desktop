import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { AVAILABLE_REFRESH_MS, mountAvailableStationView } from "./available-station-view.js";
import { descendants, elementRefusingMarkup, installDocument, textParts } from "./test-support/fake-dom.js";

const Element = elementRefusingMarkup("the Available page must not write innerHTML");
const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

const SHIP = Object.freeze({ email: "ship@station.test", name: "Ship", login: "ship" });
const coded = (code) => Object.assign(new Error("x"), { code });
const fp = (n) => String(n).repeat(32);
const item = (n, state = "notice_received", patch = {}) => ({
  fingerprint: fp(n), sender: `s${n}@example.test`, message_bytes: 4200, attachment_bytes: [], state,
  rule: null, waiting: state === "approved" ? "no_link" : null, bytes_received: null, total_bytes: null, ...patch
});
const text = (root) => textParts(root).join(" ");
const buttons = (root) => descendants(root).filter((n) => n.tag === "button");
const button = (root, words) => buttons(root).find((n) => n.textContent === words);
const labels = (root) => descendants(root).filter((n) => n.tag === "span" && /\bbadge\b/.test(n.className)).map((n) => n.textContent);

async function mount(answers, { account = SHIP, client = {} } = {}) {
  installDocument(Element);
  const root = new Element("main");
  const calls = [];
  const timers = [];
  const state = { shown: true };
  const next = () => { const a = answers.length > 1 ? answers.shift() : answers[0]; if (a instanceof Error) throw a; return { account_id: "ship", items: a }; };
  const fake = { accountApprovals: async (login) => { calls.push(["list", login]); return next(); }, accountGrants: async () => [],
    approveMessage: async (login, f) => { calls.push(["approve", login, f]); return item(f[0], "approved"); },
    declineMessage: async (login, f) => { calls.push(["decline", login, f]); return item(f[0], "declined"); }, ...client };
  await mountAvailableStationView(root, account, { getClient: async () => (client === null ? null : fake),
    later: (fn, ms) => { timers.push([fn, ms]); }, isShown: () => state.shown });
  return { root, calls, timers, state, tick: () => timers.shift()[0]() };
}

test("every state has the owner's label, mail to choose comes first, and no sample row is shown", async () => {
  const { root, calls } = await mount([[
    item(5, "declined"), item(4, "downloaded", { total_bytes: 4200 }), item(3, "download_in_progress", { bytes_received: 1024, total_bytes: 4200 }),
    item(2, "approved", { rule: "sender_in_address_book" }), item(1)
  ]]);
  assert.deepEqual(calls, [["list", "ship"]]);
  assert.deepEqual(labels(root), ["Available", "Queued", "Downloading", "Received", "Declined"]);
  assert.match(text(root), /Waits for a radio link\. Chosen by your rule: the sender is in your address book/);
  assert.match(text(root), /not its subject/);
  assert.doesNotMatch(text(root), /[Dd]emo|[Ss]ample/);
  assert.equal(buttons(root).filter((b) => b.textContent === "Download").length, 1);
  assert.equal(buttons(root).filter((b) => b.textContent === "Decline").length, 2, "only before any of it came over");
});

test("an empty list doesn't claim that no mail is on the way", async () => {
  const { root } = await mount([[]]);
  assert.match(text(root), /lists no mail for this account here/);
  assert.match(text(root), /not set up to ask first downloads mail by itself/);
});

test("Download is one call, and the row shows the Station's answer", async () => {
  const { root, calls } = await mount([[item(1)]]);
  await button(root, "Download").fire("click");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [["list", "ship"], ["approve", "ship", fp(1)]]);
  assert.deepEqual(labels(root), ["Queued"]);
});

test("Decline needs a second press; Keep takes it back", async () => {
  const { root, calls } = await mount([[item(1)]]);
  button(root, "Decline").click();
  assert.equal(calls.length, 1);
  assert.match(text(root), /can't be chosen again/);
  button(root, "Keep").click();
  assert.ok(button(root, "Download"));
  button(root, "Decline").click();
  button(root, "Decline for good").click();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls.at(-1), ["decline", "ship", fp(1)]);
  assert.deepEqual(labels(root), ["Declined"]);
});

test("a second press while one is on its way sends nothing", async () => {
  let release;
  const { root, calls } = await mount([[item(1), item(2)]], { client: {
    approveMessage: (login, f) => { calls.push(["approve", f]); return new Promise((r) => { release = () => r(item(f[0], "approved")); }); } } });
  button(root, "Download").click();
  assert.ok(buttons(root).filter((b) => b.textContent === "Download").every((b) => b.disabled));
  button(root, "Download").click();
  assert.equal(calls.length, 2);
  release();
  await new Promise((r) => setImmediate(r));
  assert.ok(buttons(root).every((b) => !b.disabled));
});

test("a refused choice says why and shows the list as it is now", async () => {
  const { root } = await mount([[item(1)], [item(1, "downloaded", { total_bytes: 4200 })]],
    { client: { approveMessage: async () => { throw coded("already_changed"); } } });
  button(root, "Download").click();
  await new Promise((r) => setTimeout(r, 5));
  assert.match(text(root), /changed at the Station meanwhile/);
  assert.deepEqual(labels(root), ["Received"]);
});

test("a problem says why and shows no row; a missing sign-in shows the form", async () => {
  const refused = await mount([coded("forbidden")]);
  assert.ok(button(refused.root, "Sign in"));
  const silent = await mount([coded("connection_failed")]);
  assert.match(text(silent.root), /not answering/);
  assert.match(text((await mount([[]], { client: null })).root), /not paired with a Station/);
  assert.match(text((await mount([[item(1)]], { account: { ...SHIP, login: "bob" } })).root), /answered with an error/);
});

test("the list is read again every 30 s while shown, and a failed read takes the rows away", async () => {
  const { root, calls, timers, state, tick } = await mount([[item(1)], [item(1, "approved")], coded("connection_failed")]);
  assert.equal(timers[0][1], AVAILABLE_REFRESH_MS);
  state.shown = false;
  await tick();
  assert.equal(calls.length, 1, "nothing is read while the page is hidden");
  state.shown = true;
  await tick();
  assert.deepEqual(labels(root), ["Queued"]);
  await tick();
  assert.deepEqual(labels(root), ["Not shown"]);
});

test("a repeated quiet read keeps the sign-in form and a half-typed password", async () => {
  const { root, tick } = await mount([coded("forbidden")]);
  const input = () => descendants(root).find((n) => n.tag === "input");
  const before = input();
  before.value = "half";
  await tick();
  assert.equal(input(), before);
});

test("a page replaced by another account's stops reading", async () => {
  const { root, calls, tick, timers } = await mount([[item(1)]]);
  await mountAvailableStationView(root, { ...SHIP, login: "bob" }, { getClient: async () => null, later: () => null });
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(timers.length, 0);
});
