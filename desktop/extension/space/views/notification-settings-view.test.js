import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mountNotificationSettingsView } from "./notification-settings-view.js";
import { createPreferencesStore, createInMemoryStorageArea } from "../lib/preferences.js";
import { elementRefusingMarkup, elements, installDocument } from "./test-support/fake-dom.js";

// STATIC / UNIT: the shared fake DOM (test-support/fake-dom.js, #288)
// checks the DT-15 settings page: one labelled checkbox per category, Grid
// status on by default, no Emergency category (#340), and that a change is saved (or
// rolled back when saving fails). Not layout or Thunderbird behaviour.
// Writing innerHTML throws in this fake, so a page that went back to markup
// would fail every test.
const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

const Element = elementRefusingMarkup("the notification settings page must not write innerHTML");

function all(node) { return [node, ...elements(node)]; }
const checkboxes = (root) => all(root).filter((n) => n.tag === "input" && n.attributes.type === "checkbox");
const box = (root, id) => checkboxes(root).find((n) => n.attributes.id === `notify-${id}`);
const status = (root) => all(root).find((n) => n.attributes.role === "status");

async function mount(store = createPreferencesStore(createInMemoryStorageArea())) {
  installDocument(Element);
  const root = new Element("div");
  await mountNotificationSettingsView(root, store);
  return { root, store };
}

test("each category has a checkbox with a label and a description", async () => {
  const { root } = await mount();
  const boxes = checkboxes(root);
  assert.deepEqual(boxes.map((b) => b.attributes.id), ["notify-grid-status", "notify-arrival", "notify-weather"]);
  for (const b of boxes) {
    const id = b.attributes.id;
    const label = all(root).find((n) => n.tag === "label" && n.attributes.for === id);
    assert.ok(label && label.textContent, `${id} has a label`);
    const desc = all(root).find((n) => n.attributes.id === b.attributes["aria-describedby"]);
    assert.ok(desc && desc.textContent, `${id} has a description`);
  }
  assert.ok(all(root).some((n) => n.tag === "legend" && n.textContent === "Notification categories"));
});

test("on a fresh profile Grid status is on", async () => {
  const { root } = await mount();
  assert.equal(box(root, "grid-status").checked, true);
});

test("there is no Emergency setting, and every checkbox can be changed (#340)", async () => {
  const { root } = await mount();
  assert.equal(box(root, "emergency"), undefined);
  assert.doesNotMatch(all(root).map((n) => n.textContent).join("\n"), /always on|Emergency notices/);
  for (const b of checkboxes(root)) {
    assert.notEqual(b.disabled, true, b.attributes.id);
    assert.equal((b.listeners.change ?? []).length, 1, b.attributes.id);
  }
});

test("the page shows what is saved", async () => {
  const storageArea = createInMemoryStorageArea({ notifyGridStatus: false, notifyWeather: false });
  const { root } = await mount(createPreferencesStore(storageArea));
  assert.equal(box(root, "grid-status").checked, false);
  assert.equal(box(root, "weather").checked, false);
  assert.equal(box(root, "arrival").checked, true);
});

test("unticking a category saves it and says so", async () => {
  const storageArea = createInMemoryStorageArea();
  const { root } = await mount(createPreferencesStore(storageArea));
  const grid = box(root, "grid-status");
  grid.checked = false;
  await grid.fire("change");
  assert.deepEqual(await storageArea.get(["notifyGridStatus"]), { notifyGridStatus: false });
  assert.equal(status(root).textContent, "Grid status notifications off. Saved.");
  assert.equal(status(root).attributes["aria-live"], "polite");
});

test("a failed save puts the checkbox back and says the setting is unchanged", async () => {
  const store = {
    load: async () => ({ notifyGridStatus: true, notifyArrival: true, notifyWeather: true }),
    set: async () => { throw new Error("disk full"); }
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const { root } = await mount(store);
    const arrival = box(root, "arrival");
    arrival.checked = false;
    await arrival.fire("change");
    assert.equal(arrival.checked, true);
    assert.equal(status(root).textContent, "Could not save New mail. The setting is unchanged.");
  } finally {
    console.error = originalError;
  }
});

test("two quick changes whose saves both fail leave the checkbox on the stored value", async (t) => {
  // Codex review of #146: rolling back to the opposite of each click left
  // the box unticked while "on" was still stored.
  t.mock.method(console, "error", () => {});
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const store = {
    load: async () => ({ notifyGridStatus: true, notifyArrival: true, notifyWeather: true }),
    set: async () => { await gate; throw new Error("disk full"); }
  };
  const { root } = await mount(store);
  const arrival = box(root, "arrival");
  arrival.checked = false;
  const first = arrival.fire("change");
  arrival.checked = true;
  const second = arrival.fire("change");
  release();
  await Promise.all([first, second]);
  assert.equal(arrival.checked, true);
});

test("if the stored value cannot be read either, the checkbox goes back to before the click", async (t) => {
  t.mock.method(console, "error", () => {});
  let loads = 0;
  const store = {
    load: async () => {
      loads += 1;
      if (loads > 1) throw new Error("storage gone");
      return { notifyGridStatus: true, notifyArrival: true, notifyWeather: true };
    },
    set: async () => { throw new Error("disk full"); }
  };
  const { root } = await mount(store);
  const weather = box(root, "weather");
  weather.checked = false;
  await weather.fire("change");
  assert.equal(weather.checked, true);
});

test("nothing is rendered as markup", async () => {
  // mount() uses a fake whose innerHTML setter throws; check that it does,
  // so this test cannot pass on a fake that quietly accepts markup.
  installDocument(Element);
  assert.throws(() => { new Element("div").innerHTML = "<b>x</b>"; }, /must not write innerHTML/);
  const { root } = await mount();
  assert.ok(checkboxes(root).length > 0);
});
