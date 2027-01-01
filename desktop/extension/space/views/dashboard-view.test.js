import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FOLLOW_MS, mountDashboardView, readDashboardStation, setDashboardPreview } from "./dashboard-view.js";
import { mountWatchView } from "./watch-view.js";
import { descendants, elementRefusingMarkup, installDocument, makeDocument, textParts } from "./test-support/fake-dom.js";

// Reproduces a stale-async-response race: `renderStationDashboardSection`
// (space.js) can call this again (the user re-clicks the Watch/Dashboard
// toggle) before a prior call's Station read has resolved. Without the
// `isCurrent` guard, a slower, now-superseded call could overwrite a more
// recent render with stale data once its own read finally resolved.
//
// DT-25: the Dashboard reads only through the paired device client. These
// tests pass a fake client and fail any direct fetch.

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;
const originalWarn = console.warn;
const LINK = Object.freeze({ observed_at_unix: 1_000 });

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
  console.warn = originalWarn;
  setDashboardPreview(false);
});

// The shared fake DOM (test-support/fake-dom.js, #288), with two
// restrictions kept from the old double (#114): writing innerHTML throws, so
// the view must build nodes, and replaceChildren() calls are counted in
// `writes` so a superseded render can be shown to write nothing.
class Element extends elementRefusingMarkup("the Dashboard must not write innerHTML (#114)") {
  constructor(tag, ns) {
    super(tag, ns);
    this.writes = 0;
  }
  replaceChildren(...children) {
    super.replaceChildren(...children);
    this.writes++;
  }
}

function stubDom() {
  installDocument(Element);
  return new Element("section");
}

// Text a reader would get, in document order, with whitespace collapsed.
function text(container) {
  return textParts(container).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function isLoading(container) {
  return container.children.length === 2 &&
    container.children[0].tag === "h1" &&
    container.children[0].textContent === "Dashboard" &&
    container.children[1].className === "placeholder-copy" &&
    container.children[1].textContent === "Loading Station state…";
}

// Any direct network read from the Dashboard is a DT-25 regression.
function forbidFetch() {
  const calls = [];
  globalThis.fetch = async (...args) => {
    calls.push(args);
    throw new Error("the Dashboard must not fetch directly");
  };
  return calls;
}

function fakeClient(link = async () => LINK) {
  const client = { calls: 0 };
  client.link = () => {
    client.calls++;
    return link();
  };
  return client;
}

function coded(code) {
  return Object.assign(new Error(code), { code });
}

test("a render already superseded before it starts writes nothing and reads nothing", async () => {
  // Codex review finding on oceanmail-desktop#1: checking `isCurrent()` only
  // after the read still let an already-stale call (e.g. one still
  // awaiting `preferences.load()` in space.js while a newer call finished
  // first) stomp a correct, already-rendered view with its own "Loading…"
  // placeholder — which then never gets replaced, since that stale call's
  // own post-read check correctly stops it from writing again.
  const container = stubDom();
  forbidFetch();
  const client = fakeClient();
  const current = new Element("p");
  current.textContent = "already showing a completed, current render";
  container.replaceChildren(current);
  container.writes = 0;

  await mountDashboardView(container, () => false, { statusClient: client });

  assert.deepEqual(container.children, [current], "a call that is stale before it even starts must not touch the DOM at all");
  assert.equal(container.writes, 0);
  assert.equal(client.calls, 0);
});

test("a render that becomes stale only after its Station read resolves still shows its own loading state, never stale final content", async () => {
  const container = stubDom();
  forbidFetch();
  let checks = 0;
  // True on the entry check (so this call proceeds and writes its own
  // loading placeholder), false on every check after — i.e. it is
  // superseded while its read is in flight.
  const isCurrent = () => checks++ === 0;

  await mountDashboardView(container, isCurrent, { statusClient: fakeClient() });

  assert.ok(
    isLoading(container),
    "this call legitimately owned the container when it wrote the placeholder; " +
      "it must not then overwrite a newer call's real content, but its own " +
      "placeholder write was not stale at the time it happened"
  );
});

test("a still-current paired render replaces the loading placeholder with what the Station answered", async () => {
  const container = stubDom();
  const fetches = forbidFetch();
  const client = fakeClient();

  await mountDashboardView(container, () => true, { statusClient: () => client });

  assert.ok(!isLoading(container));
  assert.match(text(container), /Answering \(paired\)/);
  assert.equal(client.calls, 1, "one link read through the paired client");
  assert.equal(fetches.length, 0, "no direct fetch");
});

test("mountDashboardView defaults to current and not paired when given nothing", async () => {
  const container = stubDom();
  const fetches = forbidFetch();

  await mountDashboardView(container);

  assert.ok(!isLoading(container));
  assert.match(text(container), /Not paired/);
  assert.equal(fetches.length, 0);
});

test("not paired: no Station read at all, and no loading placeholder", async () => {
  const container = stubDom();
  const fetches = forbidFetch();

  await mountDashboardView(container, () => true, { statusClient: () => null });

  assert.equal(fetches.length, 0);
  assert.equal(container.writes, 1, "rendered once, with no loading state");
  assert.match(text(container), /Not paired/);
  assert.match(text(container), /reads nothing from the Station/);
});

test("paired, the Station does not answer: Not answering, then last read time once a read has succeeded", async () => {
  forbidFetch();
  console.warn = () => {};
  let fail = true;
  const client = fakeClient(async () => {
    if (fail) throw coded("connection_failed");
    return LINK;
  });

  const first = stubDom();
  await mountDashboardView(first, () => true, { statusClient: client });
  assert.match(text(first), /Not answering/);
  assert.doesNotMatch(text(first), /last values read/);

  fail = false;
  await mountDashboardView(stubDom(), () => true, { statusClient: client });
  fail = true;
  const third = stubDom();
  await mountDashboardView(third, () => true, { statusClient: client });
  assert.match(text(third), /Not answering/);
  assert.match(text(third), /The Station did not answer\. Showing the last values read, as of/);
});

test("paired, the Station refuses: Not authorized, and no older values", async () => {
  forbidFetch();
  console.warn = () => {};
  for (const [code, shown] of [["unauthorized", /\(401\)/], ["forbidden", /station_status_read/]]) {
    const container = stubDom();
    await mountDashboardView(container, () => true, { statusClient: fakeClient(async () => { throw coded(code); }) });
    assert.match(text(container), /Not authorized/, code);
    assert.match(text(container), shown, code);
  }
});

test("readDashboardStation maps device-client failures like the Watch view", async () => {
  console.warn = () => {};
  const cases = [
    [async () => LINK, "ok"],
    [async () => { throw coded("connection_failed"); }, "unreachable"],
    [async () => { throw coded("invalid_response"); }, "error"],
    [async () => { throw new Error("bad key"); }, "local"]
  ];
  for (const [link, state] of cases) {
    const result = await readDashboardStation(fakeClient(link));
    assert.equal(result.state, state);
  }
});

test("the Dashboard view imports no loopback Station client", async () => {
  const source = await readFile(new URL("./dashboard-view.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /station-client\.js|Implemented\./);
  assert.doesNotMatch(source, /\bfetch\(/);
});

test("the sample preview button re-renders the Dashboard with demo data, and back", async () => {
  const container = stubDom();
  forbidFetch();
  const client = fakeClient();
  await mountDashboardView(container, () => true, { statusClient: client });
  assert.doesNotMatch(text(container), /Demo data/);

  const toggle = () => descendants(container).find((node) => node.attributes?.["data-action"] === "toggle-preview");
  toggle().listeners.click[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(text(container), /Sample preview\./);
  assert.equal(toggle().attributes["aria-pressed"], "true");
  assert.equal(client.calls, 2, "the re-render reads through the pairing again");

  toggle().listeners.click[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotMatch(text(container), /Demo data/);
});

// --- #104: overlapping reads resolved out of order -------------------------
//
// space.js's renderStationDashboardSection bumps a generation on every call
// (Watch/Dashboard toggle, re-pairing) and passes `isCurrent` as "my
// generation is still the newest". `renders()` drives the views the same
// way, so these tests exercise the guard the page relies on: whichever read
// resolves last, only the newest render may reach the container.

// A promise whose settlement the test controls.
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Lets every already-settled promise callback run (the views await a few
// times between the read settling and the final write).
function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

// A paired client whose every read stays pending until the test settles it:
// client.reads[0] is the first link() call's read, and so on;
// client.attemptReads the same for linkAttempts() (Watch only).
function pendingClient() {
  const client = { reads: [], attemptReads: [] };
  const pending = (list) => () => {
    const read = deferred();
    list.push(read);
    return read.promise;
  };
  client.link = pending(client.reads);
  client.linkAttempts = pending(client.attemptReads);
  return client;
}

// Mirrors renderStationDashboardSection's generation check.
function renders(container) {
  let generation = 0;
  return (mount, statusClient) => {
    const mine = ++generation;
    return mount(container, () => mine === generation, { statusClient });
  };
}

test("#104: two overlapping Dashboard reads resolved out of order render only the newer one", async () => {
  forbidFetch();
  console.warn = () => {};
  for (const [olderOutcome, newerOutcome, newerShown, olderShown] of [
    ["refused", "answered", /Answering \(paired\)/, /Not authorized/],
    ["answered", "refused", /Not authorized/, /Answering \(paired\)/]
  ]) {
    const container = stubDom();
    const client = pendingClient();
    const render = renders(container);
    const outcome = (read, which) =>
      which === "answered" ? read.resolve(LINK) : read.reject(coded("unauthorized"));

    const older = render(mountDashboardView, client);
    const newer = render(mountDashboardView, client);
    assert.equal(client.reads.length, 2, "both reads are in flight at once");

    outcome(client.reads[1], newerOutcome);
    await newer;
    assert.match(text(container), newerShown, `${newerOutcome} newer read`);

    outcome(client.reads[0], olderOutcome);
    await older;
    await settle();
    assert.match(text(container), newerShown, "the newer read still shows after the older one resolves");
    assert.doesNotMatch(text(container), olderShown, "the older read never reaches the page");
  }
});

test("#104: two overlapping Dashboard reads resolved in order end on the newer one", async () => {
  forbidFetch();
  console.warn = () => {};
  const container = stubDom();
  const client = pendingClient();
  const render = renders(container);

  const older = render(mountDashboardView, client);
  const newer = render(mountDashboardView, client);
  client.reads[0].reject(coded("unauthorized"));
  await older;
  assert.ok(isLoading(container), "the superseded read leaves the newer render's loading state alone");
  client.reads[1].resolve(LINK);
  await newer;
  assert.match(text(container), /Answering \(paired\)/);
});

test("#104: toggling Watch then Dashboard: a late Watch read never replaces the Dashboard", async () => {
  forbidFetch();
  console.warn = () => {};
  const container = stubDom();
  const client = pendingClient();
  const render = renders(container);

  const watch = render(mountWatchView, client);
  const dashboard = render(mountDashboardView, client);

  client.reads[1].resolve(LINK);
  await dashboard;
  assert.match(text(container), /Answering \(paired\)/);

  client.reads[0].resolve({ ...LINK, transport_recorder_present: false, remote_systems: [], radio: { observer: "not_configured" } });
  client.attemptReads[0].resolve([]);
  await watch;
  await settle();
  assert.equal(container.children[0].tag, "div", "still the Dashboard's heading row");
  assert.equal(container.children[0].children[0].textContent, "Dashboard");
  assert.ok(!descendants(container).some((node) => node.className === "watch-view"), "no Watch content");
});

test("#104: re-pairing: a late read from the previous pairing never replaces the new pairing's Dashboard", async () => {
  forbidFetch();
  console.warn = () => {};
  const container = stubDom();
  const previous = pendingClient();
  const next = pendingClient();
  let paired = previous;
  const render = renders(container);

  const older = render(mountDashboardView, () => paired);
  paired = next;
  const newer = render(mountDashboardView, () => paired);

  next.reads[0].resolve(LINK);
  await newer;
  previous.reads[0].reject(coded("unauthorized"));
  await older;
  await settle();
  assert.match(text(container), /Answering \(paired\)/);
  assert.doesNotMatch(text(container), /Not authorized/);
});

test("#104: a sample-preview re-render that a toggle supersedes never overwrites the newer render", async () => {
  forbidFetch();
  console.warn = () => {};
  const container = stubDom();
  const client = pendingClient();
  const render = renders(container);

  const first = render(mountDashboardView, client);
  client.reads[0].resolve(LINK);
  await first;
  const toggle = descendants(container).find((node) => node.attributes?.["data-action"] === "toggle-preview");
  toggle.listeners.click[0]();
  assert.equal(client.reads.length, 2, "the preview re-render reads again, under the first render's generation");

  const newer = render(mountDashboardView, client);
  client.reads[2].reject(coded("unauthorized"));
  await newer;
  assert.match(text(container), /Not authorized/);

  client.reads[1].resolve(LINK);
  await settle();
  assert.match(text(container), /Not authorized/, "the superseded preview render stays out");
  assert.doesNotMatch(text(container), /Answering \(paired\)/);
});

// #369: the status bar puts focus on the "Loading…" heading; the finished
// render replaces that node, so focus must move to the new heading.
test("#369 focus on the loading heading moves to the finished Dashboard's heading", async () => {
  const { focusDashboard } = await import("../lib/status-bar-nav.js");
  forbidFetch();
  const body = installDocument(Element);
  const section = new Element("div");
  section.id = "station-dashboard-section";
  body.appendChild(section);
  let release;
  const client = fakeClient(() => new Promise((resolve) => { release = resolve; }));

  const mounting = mountDashboardView(section, () => true, { statusClient: client });
  assert.ok(isLoading(section));
  focusDashboard(document);
  const loadingHeading = document.activeElement;
  assert.equal(loadingHeading.textContent, "Dashboard");

  release(LINK);
  await mounting;
  assert.ok(!isLoading(section));
  const heading = section.querySelector("h1, h2");
  assert.notEqual(heading, loadingHeading, "the render made a new heading");
  assert.equal(document.activeElement, heading);
  assert.equal(heading.textContent, "Dashboard");
  assert.equal(heading.getAttribute("tabindex"), "-1");
});

test("#369 a Dashboard render whose heading did not have focus moves no focus", async () => {
  forbidFetch();
  const body = installDocument(Element);
  const section = new Element("div");
  body.appendChild(section);
  const elsewhere = new Element("button");
  body.appendChild(elsewhere);
  elsewhere.focus();
  await mountDashboardView(section, () => true, { statusClient: fakeClient() });
  assert.equal(document.activeElement, elsewhere);
  assert.equal(section.querySelector("h1, h2").hasAttribute("tabindex"), false);
});

// #377: the sample-preview button redraws the whole page, itself included.
// Focus that was on the button moves to the new button, and the page stays
// up during the read instead of dropping to a loading state.
function previewToggle(container) {
  return descendants(container).find((node) => node.attributes?.["data-action"] === "toggle-preview");
}

test("#377 focus on the sample-preview button moves to the new button, both ways", async () => {
  forbidFetch();
  const body = installDocument(Element);
  const section = new Element("div");
  body.appendChild(section);
  let release;
  const client = fakeClient(() => new Promise((resolve) => { release = resolve; }));
  const first = mountDashboardView(section, () => true, { statusClient: client });
  release(LINK);
  await first;

  for (const pressed of ["true", "false"]) {
    const old = previewToggle(section);
    old.focus();
    old.listeners.click[0]();
    assert.ok(!isLoading(section), "the page stays up while the toggle re-reads");
    assert.equal(document.activeElement, old);
    release(LINK);
    await settle();
    const now = previewToggle(section);
    assert.notEqual(now, old, "the render made a new button");
    assert.equal(document.activeElement, now);
    assert.equal(now.attributes["aria-pressed"], pressed);
  }
});

test("#381 focus moves in the container's own document, not the global one", async () => {
  forbidFetch();
  const globalBody = installDocument(Element);
  const elsewhere = new Element("button");
  globalBody.appendChild(elsewhere);
  elsewhere.focus();
  const popup = makeDocument(Element);
  const section = new Element("div");
  popup.body.appendChild(section);
  let release;
  const client = fakeClient(() => new Promise((resolve) => { release = resolve; }));
  const first = mountDashboardView(section, () => true, { statusClient: client });
  const loading = section.querySelector("h1");
  loading.focus();
  release(LINK);
  await first;
  const heading = section.querySelector("h1, h2");
  assert.notEqual(heading, loading);
  assert.equal(popup.activeElement, heading, "the heading keeps focus");

  const old = previewToggle(section);
  old.focus();
  old.listeners.click[0]();
  release(LINK);
  await settle();
  const now = previewToggle(section);
  assert.notEqual(now, old);
  assert.equal(popup.activeElement, now, "the preview button keeps focus");
  assert.equal(document.activeElement, elsewhere, "focus in the global document is left alone");
});

test("#377 a toggle render moves no focus when focus left the button during the read", async () => {
  forbidFetch();
  const body = installDocument(Element);
  const section = new Element("div");
  body.appendChild(section);
  const elsewhere = new Element("button");
  body.appendChild(elsewhere);
  let release;
  const client = fakeClient(() => new Promise((resolve) => { release = resolve; }));
  const first = mountDashboardView(section, () => true, { statusClient: client });
  release(LINK);
  await first;

  const old = previewToggle(section);
  old.focus();
  old.listeners.click[0]();
  elsewhere.focus();
  release(LINK);
  await settle();
  assert.equal(document.activeElement, elsewhere);
  assert.equal(previewToggle(section).attributes["aria-pressed"], "true");
});

test("#377 the toggle keeps focus when not paired (no read)", async () => {
  forbidFetch();
  const body = installDocument(Element);
  const section = new Element("div");
  body.appendChild(section);
  await mountDashboardView(section, () => true, { statusClient: null });
  const old = previewToggle(section);
  old.focus();
  old.listeners.click[0]();
  await settle();
  const now = previewToggle(section);
  assert.notEqual(now, old);
  assert.equal(document.activeElement, now);
  assert.equal(now.attributes["aria-pressed"], "true");
});

// Codex review on PR #380: with the page up during a toggle read, the button
// can be pressed again; an older read that ends last must not draw.
test("#377 a second preview press supersedes the first press's read", async () => {
  forbidFetch();
  console.warn = () => {};
  const container = stubDom();
  const client = pendingClient();
  const render = renders(container);
  const first = render(mountDashboardView, client);
  client.reads[0].resolve(LINK);
  await first;

  previewToggle(container).listeners.click[0]();
  previewToggle(container).listeners.click[0]();
  assert.equal(client.reads.length, 3);
  client.reads[2].resolve(LINK);
  await settle();
  assert.match(text(container), /Answering \(paired\)/);
  assert.doesNotMatch(text(container), /Demo data/, "two presses: preview off again");

  client.reads[1].reject(coded("connection_failed"));
  await settle();
  assert.match(text(container), /Answering \(paired\)/, "the older read stays out");
  assert.doesNotMatch(text(container), /Not answering/);
});

// #229: the Active transfer card follows the session while it is shown.
const session = (received_bytes) => ({
  ...LINK,
  session: {
    state: "running", side: "placed", phase: "items", updated_at_unix: 1_000, modem_backlog_bytes: null, sending: null,
    receiving: { items: 1, wanted_bytes: 1_000, received_bytes, elapsed_s: 10 }
  }
});
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

async function following(t, answers, isCurrent) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const container = stubDom();
  forbidFetch();
  console.warn = () => {};
  const client = fakeClient(async () => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return next;
  });
  await mountDashboardView(container, isCurrent, { statusClient: client });
  const tick = async () => {
    t.mock.timers.tick(FOLLOW_MS);
    await nextTurn();
  };
  return { container, client, tick };
}

test("the Active transfer card is read again and rewritten in place, and nothing else is", async (t) => {
  const { container, client, tick } = await following(t, [session(100), session(700), coded("connection_failed"), { ...LINK, session: { state: "none" } }]);
  assert.match(text(container), /RECEIVING 1 item 10%/);
  const [nodes, writes] = [[...container.children], container.writes];
  await tick();
  assert.match(text(container), /RECEIVING 1 item 70%/);
  await tick();
  assert.match(text(container), /not known, because the Station was not read/);
  assert.doesNotMatch(text(container), /70%/, "no figure from before stays");
  await tick();
  assert.match(text(container), /carries no session now/, "a Station that did not answer is asked again");
  assert.deepEqual(container.children, nodes);
  assert.equal(container.writes, writes);
  assert.equal(client.calls, 4);
});

test("the follow-up ends when the Dashboard is drawn again, on a refusal, and rests while hidden", async (t) => {
  let current = true;
  const gone = await following(t, [session(100)], () => current);
  current = false;
  await gone.tick();
  await gone.tick();
  assert.equal(gone.client.calls, 1, "another render took over");
  t.mock.timers.reset();

  const again = await following(t, [session(100)]);
  await mountDashboardView(again.container, undefined, { statusClient: again.client });
  await again.tick();
  assert.equal(again.client.calls, 3, "two mounts, one follow-up");
  document.visibilityState = "hidden";
  await again.tick();
  assert.equal(again.client.calls, 3);
  document.visibilityState = "visible";
  await again.tick();
  assert.equal(again.client.calls, 4);
  t.mock.timers.reset();

  const refused = await following(t, [session(100), coded("forbidden")]);
  await refused.tick();
  await refused.tick();
  assert.equal(refused.client.calls, 2);
  t.mock.timers.reset();

  const unread = await following(t, [coded("forbidden")]);
  await unread.tick();
  assert.equal(unread.client.calls, 1);
});
