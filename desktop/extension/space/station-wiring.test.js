import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStationClientHandler } from "./station-wiring.js";

// A Station page in miniature: the same state space.js keeps (the device
// client and the Dashboard section's render count), with the Dashboard and
// Watch mounts recorded instead of drawn. renderSection mirrors
// renderStationDashboardSection: Watch mode mounts the Watch view, otherwise
// the Dashboard, each reading the client through statusClient().
function fakeStationPage({ watchMode = false, renderFails = null, refreshFails = false } = {}) {
  const page = {
    client: null,
    watchMode,
    generation: 0,
    mounts: [],
    refreshes: 0,
    resets: 0,
    logged: [],
    events: []
  };
  const renderSection = async () => {
    page.generation += 1;
    page.events.push("render");
    if (renderFails) throw renderFails;
    const statusClient = () => page.client;
    page.mounts.push({ view: page.watchMode ? "watch" : "dashboard", client: statusClient() });
  };
  page.renderSection = renderSection;
  page.onClient = createStationClientHandler({
    getClient: () => page.client,
    setClient: (client) => {
      page.client = client;
      page.events.push("set");
    },
    refreshStatusPill: async () => {
      page.refreshes += 1;
      page.events.push("refresh");
      if (refreshFails) throw new Error("status bar refresh failed");
    },
    resetLinkPanels: () => {
      page.resets += 1;
      page.events.push("reset");
    },
    sectionRendered: () => page.generation > 0,
    renderSection,
    logError: (...args) => page.logged.push(args)
  });
  return page;
}

// Lets the handler's fire-and-forget promises settle.
const settle = () => new Promise((resolve) => setImmediate(resolve));

for (const watchMode of [false, true]) {
  const view = watchMode ? "watch" : "dashboard";

  test(`pairing a client re-renders the ${view} once, reading the new client`, async () => {
    const page = fakeStationPage({ watchMode });
    await page.renderSection(); // the page bootstrap's first render, not paired
    page.mounts.length = 0;
    page.events.length = 0;

    const paired = { name: "paired client" };
    page.onClient(paired);
    await settle();

    assert.deepEqual(page.mounts, [{ view, client: paired }]);
    assert.equal(page.refreshes, 1);
    assert.equal(page.resets, 1);
    assert.deepEqual(page.events, ["set", "refresh", "reset", "render"]);
    assert.deepEqual(page.logged, []);
  });

  test(`replacing or removing the client re-renders the ${view} once each time`, async () => {
    const page = fakeStationPage({ watchMode });
    const first = { name: "first" };
    const second = { name: "second" };
    page.client = first;
    await page.renderSection();
    page.mounts.length = 0;

    page.onClient(second);
    await settle();
    assert.deepEqual(page.mounts, [{ view, client: second }]);

    page.onClient(null); // unpaired: the section must stop reading `second`
    await settle();
    assert.deepEqual(page.mounts, [{ view, client: second }, { view, client: null }]);
    assert.equal(page.resets, 2);
    assert.equal(page.refreshes, 2);
  });
}

test("a pairing restored before the first render leaves the render to the page bootstrap", async () => {
  // space.js awaits mountStationPairing, which restores a saved pairing and
  // calls onClient, before its own first renderStationDashboardSection().
  const page = fakeStationPage();
  const restored = { name: "restored client" };
  page.onClient(restored);
  await settle();
  assert.deepEqual(page.mounts, []);
  assert.equal(page.client, restored);
  assert.equal(page.refreshes, 1);
  assert.equal(page.resets, 1);

  await page.renderSection(); // the bootstrap's first render reads it
  assert.deepEqual(page.mounts, [{ view: "dashboard", client: restored }]);
});

test("the same client handed over again changes nothing", async () => {
  const page = fakeStationPage();
  const client = { name: "client" };
  page.client = client;
  await page.renderSection();
  page.mounts.length = 0;
  page.events.length = 0;

  page.onClient(client);
  await settle();
  assert.deepEqual(page.events, []);
  assert.deepEqual(page.mounts, []);

  // No client, and none handed over: also nothing.
  const empty = fakeStationPage();
  await empty.renderSection();
  empty.events.length = 0;
  empty.onClient(null);
  await settle();
  assert.deepEqual(empty.events, []);
});

test("a failed re-render is logged with console.error, not left unhandled", async (t) => {
  const failure = new Error("Station read blew up");
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args));
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  // Default logger: console.error.
  let rendered = false;
  const onClient = createStationClientHandler({
    getClient: () => null,
    setClient: () => {},
    refreshStatusPill: async () => {},
    resetLinkPanels: () => {},
    sectionRendered: () => true,
    renderSection: async () => {
      rendered = true;
      throw failure;
    }
  });
  onClient({ name: "client" });
  await settle();
  await settle();

  assert.equal(rendered, true);
  assert.deepEqual(errors, [["[OceanMail] re-render after pairing change failed:", failure]]);
  assert.deepEqual(unhandled, []);
});

test("a failed status bar refresh is dropped and the re-render still happens", async (t) => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  const page = fakeStationPage({ refreshFails: true });
  await page.renderSection();
  page.mounts.length = 0;
  const client = { name: "client" };
  page.onClient(client);
  await settle();
  await settle();

  assert.deepEqual(page.mounts, [{ view: "dashboard", client }]);
  assert.deepEqual(page.logged, []); // the refresher reports its own failures
  assert.deepEqual(unhandled, []);
});

test("space.js wires the pairing card's onClient through createStationClientHandler", () => {
  const source = readFileSync(new URL("./space.js", import.meta.url), "utf8");
  assert.match(source, /import \{ createStationClientHandler \} from "\.\/station-wiring\.js";/);
  const wiring = source.match(/onClient: createStationClientHandler\(\{([\s\S]*?)\}\)\n/);
  assert.ok(wiring, "onClient is built by createStationClientHandler");
  assert.match(wiring[1], /sectionRendered: \(\) => dashboardSectionGeneration > 0/);
  assert.match(wiring[1], /renderSection: renderStationDashboardSection/);
  assert.match(wiring[1], /resetLinkPanels: \(\) => stationView\.resetLinkPanels\(\)/);
  assert.match(wiring[1], /refreshStatusPill/);
});

// #340: space.js runs as a page script, so its routing is checked in its
// source. There is no Emergency page any more, and an old `?page=emergency`
// URL takes the final branch, the Station page, like any unknown page.
test("#340: space.js has no Emergency page, and an unknown page mounts the Station page", () => {
  const source = readFileSync(new URL("./space.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /page\s*===\s*["']emergency["']/);
  assert.doesNotMatch(source, /emergency-view/);
  assert.match(source, /\}\s*else\s*\{\s*await mountStationPage\(root\);\s*\}\s*\}/);
});
