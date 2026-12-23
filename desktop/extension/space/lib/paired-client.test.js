import test from "node:test";
import assert from "node:assert/strict";
import { createPairedClientCache, watchPairing } from "./paired-client.js";
import { createStatusBarRefresher } from "./status-bar-refresh.js";
import { PAIRING_KEY } from "../../station/device-store.js";
import { FIXTURE_NOW_UNIX as NOW, healthyLinkFixture, queueSummaryFixture } from "../fixtures/link-status-bar-fixtures.js";

// One open page: a status bar wired as space.js wires it, over a stored
// pairing that another tab changes.
function openPage(paired = null) {
  const els = new Map();
  const doc = {
    getElementById(id) {
      if (!els.has(id)) els.set(id, { id, className: "", textContent: "", setAttribute() {} });
      return els.get(id);
    }
  };
  const listeners = [];
  const page = { paired, restores: 0, refreshed: null, text: (id) => els.get(`status-label-${id}`).textContent };
  const cache = createPairedClientCache(async () => {
    page.restores += 1;
    return page.paired && { client: page.paired };
  });
  page.refresh = createStatusBarRefresher({ doc, getClient: cache.get, online: () => true, now: () => NOW * 1000 });
  watchPairing({ onChanged: { addListener: (fn) => listeners.push(fn) } }, () => {
    cache.reset();
    page.refreshed = page.refresh();
  });
  page.emit = (changes, area = "local") => listeners.forEach((fn) => fn(changes, area));
  page.storePairing = (client) => {
    page.paired = client;
    page.emit({ [PAIRING_KEY]: {} });
    return page.refreshed;
  };
  return page;
}

const station = (queued) => ({
  link: async () => healthyLinkFixture(),
  outboundQueueSummary: async () => queueSummaryFixture(queued)
});

test("#328 pairing made in another tab: an open page shows Radio and Queued without a reload", async () => {
  const page = openPage();
  await page.refresh();
  assert.equal(page.text("station"), "Station: not paired");
  await page.storePairing(station(4));
  assert.equal(page.text("station"), "Station: answering");
  assert.match(page.text("radio"), /rig answering/);
  assert.equal(page.text("queue"), "Queued: 4");
});

test("#328 Forget in another tab: no value read through the old client stays, and it is not read again", async () => {
  let reads = 0;
  const old = { ...station(4), link: async () => { reads += 1; return healthyLinkFixture(); } };
  const page = openPage(old);
  await page.refresh();
  await page.storePairing(null);
  assert.equal(page.text("station"), "Station: not paired");
  assert.equal(page.text("radio"), "Radio: not reported");
  assert.equal(page.text("queue"), "Queued: not reported");
  await page.refresh();
  assert.equal(reads, 1);
});

test("#328 paired with a different Station: the old Station's values go before the new one answers", async () => {
  const page = openPage(station(4));
  await page.refresh();
  let answer;
  const slow = new Promise((resolve) => { answer = resolve; });
  const done = page.storePairing({ link: () => slow, outboundQueueSummary: async () => queueSummaryFixture(1) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.text("station"), "Station: not read yet");
  assert.equal(page.text("radio"), "Radio: not reported");
  assert.equal(page.text("queue"), "Queued: not reported");
  answer(healthyLinkFixture());
  await done;
  assert.equal(page.text("station"), "Station: answering");
  assert.equal(page.text("queue"), "Queued: 1");
});

test("a read through the old client that ends after Forget renders nothing", async () => {
  let answer;
  const slow = new Promise((resolve) => { answer = resolve; });
  const page = openPage({ link: () => slow });
  const first = page.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  await page.storePairing(null);
  answer(healthyLinkFixture());
  await first;
  assert.equal(page.text("station"), "Station: not paired");
  assert.equal(page.text("radio"), "Radio: not reported");
});

test("the pairing is restored once until it changes; other storage changes are ignored", async () => {
  const page = openPage(station(1));
  await page.refresh();
  page.emit({ somethingElse: {} });
  page.emit({ [PAIRING_KEY]: {} }, "sync");
  await page.refresh();
  assert.equal(page.restores, 1);
});

test("a failed restore reads as not paired; no storage events is fine", async () => {
  const cache = createPairedClientCache(async () => { throw new Error("restore"); });
  assert.equal(await cache.get(), null);
  assert.doesNotThrow(() => watchPairing(undefined, () => {}));
});
