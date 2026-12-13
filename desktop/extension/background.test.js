// Tests for background.js's OceanMail initialization orchestration —
// local verification workstation live-defect correction (PR #7, "OceanMail startup initialization
// is event-lazy"): the root cause was Thunderbird's MV3 lifecycle only
// eagerly starting a background page on cold launch when it has a
// registered `runtime.onStartup` listener; without one, a background with
// other persisted listeners (composeAction.onClicked, etc.) is only
// *primed*, waking lazily whenever one of THOSE fires instead (which is
// exactly what "opening New Message wakes OceanMail" turned out to be).
//
// background.js has no Thunderbird-privileged dependencies (no Ci/Services/
// ChromeUtils/ExtensionAPI — see mail-folders.js for those) — it only calls
// the public `browser.*` WebExtension API, which makes it genuinely
// mockable in plain Node. experiment/mail-folders.js is a privileged
// Experiment script and cannot be imported here; its idempotency guards
// (statusColumnRegistered, the `doc.getElementById(rowId)` check in
// ensureAvailableRow, the named-handler-plus-dataset-flag guard in
// wireSelectListener) are code-reviewed and checked live on restart. Its
// account scoping and its onShutdown() cleanup are covered at the end of
// this file (issue #109) by running the real script in a `node:vm` context
// against a small fake about:3pane document.
//
// Each test imports background.js fresh via a uniquely-querystringed
// specifier (a distinct resolved module URL forces Node's ESM loader to
// re-evaluate the module, including its top-level
// `initializeOceanMail()`/`runtime.onStartup.addListener()` calls, against
// that test's own `globalThis.browser` mock) so tests never share module
// state.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

let importCounter = 0;

/**
 * @param {object} [overrides] - per-test overrides merged onto the mock's
 *   `browser.accounts.list()` result, keyed the same way.
 */
function installBrowserMock({ existingAccounts = [] } = {}) {
  const calls = {
    spacesQuery: 0,
    spacesCreate: [],
    spacesRemove: [],
    ensureAccount: [],
    foldersQuery: [],
    foldersCreate: [],
    syncFolders: []
  };
  const existingSpaces = [];
  const startupListeners = [];
  const savedFoldersByAccount = new Set();

  globalThis.browser = {
    runtime: {
      onStartup: {
        addListener(fn) {
          startupListeners.push(fn);
        }
      }
    },
    spaces: {
      async query() {
        calls.spacesQuery++;
        return existingSpaces.slice();
      },
      async create(name) {
        calls.spacesCreate.push(name);
        const space = { id: `space-${name}`, name };
        existingSpaces.push(space);
        return space;
      },
      async remove(id) {
        calls.spacesRemove.push(id);
      }
    },
    oceanmailAccounts: {
      async ensureAccount(config) {
        calls.ensureAccount.push(config.emailAddress);
        return { created: true, accountId: `acct-${config.emailAddress}` };
      }
    },
    accounts: {
      async list() {
        return existingAccounts;
      }
    },
    folders: {
      async query({ accountId }) {
        calls.foldersQuery.push(accountId);
        return savedFoldersByAccount.has(accountId)
          ? [{ name: "Saved", path: "/Saved" }]
          : [];
      },
      async create(rootFolderId, name) {
        calls.foldersCreate.push({ rootFolderId, name });
        // Find which account this root belongs to, to make a second
        // ensureSavedFolders() pass correctly see it as already existing —
        // mirrors real Thunderbird behavior closely enough for this test.
        const account = existingAccounts.find((a) => a.rootFolder.id === rootFolderId);
        if (account) {
          savedFoldersByAccount.add(account.id);
        }
      }
    },
    oceanmailMailFolders: {
      async syncFolders(ids) {
        calls.syncFolders.push(ids);
        return { rowsInserted: 0, docErrors: [] };
      }
    },
    compose: {
      async getComposeDetails() {
        return { priority: "normal" };
      },
      async setComposeDetails() {},
      onComposeStateChanged: { addListener() {} }
    },
    composeAction: {
      onClicked: { addListener() {} },
      async setIcon() {},
      async setTitle() {}
    }
  };

  return { calls, startupListeners };
}

function freshImport() {
  importCounter += 1;
  return import(`./background.js?test-case=${importCounter}`);
}

test("initializeOceanMail is idempotent: a second call performs no additional API work", async () => {
  const { calls } = installBrowserMock({
    existingAccounts: [
      { id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } },
      { id: "acct-bob@station.test", name: "Bob", rootFolder: { id: "root-bob" } }
    ]
  });

  const mod = await freshImport();
  // The top-level call at module-evaluation time already started this;
  // awaiting it here waits for that same in-flight work rather than
  // starting a new run.
  await mod.initializeOceanMail();

  const afterFirstRun = JSON.parse(JSON.stringify(calls));
  assert.equal(afterFirstRun.ensureAccount.length, 2, "both accounts provisioned once");
  assert.equal(afterFirstRun.spacesCreate.length, 2, "both Spaces created once");
  assert.equal(afterFirstRun.foldersCreate.length, 2, "Saved created once per account");
  assert.equal(afterFirstRun.syncFolders.length, 1, "folder sync run exactly once");

  // Simulate the exact scenario this correction targets: `runtime.onStartup`
  // firing (or any other caller) invoking initializeOceanMail() again.
  await mod.initializeOceanMail();

  assert.deepEqual(calls, afterFirstRun, "no additional Spaces/accounts/folders/sync calls on a second call");
});

test("runtime.onStartup is registered — the exact signal that makes Thunderbird eagerly start this background on a cold launch", async () => {
  const { startupListeners } = installBrowserMock({ existingAccounts: [] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.equal(startupListeners.length, 1);
  assert.equal(typeof startupListeners[0], "function");
});

test("ensureOceanMailSpaces does not duplicate-create a Space that already exists", async () => {
  installBrowserMock({ existingAccounts: [] });
  const mod = await freshImport();
  await mod.initializeOceanMail();

  // A later call (e.g. from a second initializeOceanMail-style trigger, or
  // just calling this helper directly) must see the Spaces created by the
  // first pass and skip them.
  const calls2 = [];
  const originalCreate = globalThis.browser.spaces.create;
  globalThis.browser.spaces.create = async (...args) => {
    calls2.push(args[0]);
    return originalCreate(...args);
  };
  await mod.ensureOceanMailSpaces();
  assert.deepEqual(calls2, [], "no Space re-created once it already exists");
});

test("ensureSavedFolders only touches the exact given account ids — unrelated accounts (e.g. a stock Gmail/IMAP account sharing the profile) are never queried or mutated", async () => {
  // Empty at import time so the module's own top-level auto-init doesn't
  // already create Ship's Saved folder before this test gets to observe
  // its own explicit call in isolation (see the similarly-shaped test
  // below for the same reasoning).
  const existingAccounts = [];
  const { calls } = installBrowserMock({ existingAccounts });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  existingAccounts.push(
    { id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } },
    { id: "acct-unrelated-gmail", name: "Someone's Gmail", rootFolder: { id: "root-gmail" } }
  );

  const results = await mod.ensureSavedFolders(["acct-ship@station.test"]);

  assert.deepEqual(calls.foldersQuery, ["acct-ship@station.test"], "only the OceanMail account is queried");
  assert.equal(calls.foldersCreate.length, 1);
  assert.equal(calls.foldersCreate[0].rootFolderId, "root-ship");
  assert.deepEqual(results, [{ account: "Ship", created: true }]);
});

test("ensureSavedFolders does not duplicate-create Saved once it already exists", async () => {
  // Empty at import time so the module's own top-level auto-init (which
  // provisions the hardcoded Ship/Bob accounts and immediately calls
  // ensureSavedFolders for them) has no accounts to act on yet — this test
  // wants to observe two of its OWN explicit calls in isolation.
  const shipAccount = { id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } };
  const existingAccounts = [];
  const { calls } = installBrowserMock({ existingAccounts });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  existingAccounts.push(shipAccount);

  await mod.ensureSavedFolders(["acct-ship@station.test"]);
  assert.equal(calls.foldersCreate.length, 1);

  const second = await mod.ensureSavedFolders(["acct-ship@station.test"]);
  assert.equal(calls.foldersCreate.length, 1, "no second Saved folder created");
  assert.deepEqual(second, [{ account: "Ship", created: false }]);
});

test("oceanMailAccountIds extracts exactly the accountId field ensureAccount() returned, in order", async () => {
  // Pure function — the mock only exists so importing the module (which
  // runs its top-level initializeOceanMail() call) doesn't throw.
  installBrowserMock({ existingAccounts: [] });
  const mod = await freshImport();
  const results = [
    { created: true, accountId: "acct-a" },
    { created: false, accountId: "acct-b" }
  ];
  assert.deepEqual(mod.oceanMailAccountIds(results), ["acct-a", "acct-b"]);
});

function addThemeMocks({ installed = true, enabled = false } = {}) {
  const store = {};
  const setEnabled = [];
  globalThis.browser.storage = { local: {
    async get(key) { return key in store ? { [key]: store[key] } : {}; },
    async set(obj) { Object.assign(store, obj); }
  } };
  globalThis.browser.management = {
    async get(id) {
      if (!installed) throw new Error("not found");
      return { id, type: "theme", enabled };
    },
    async setEnabled(id, value) { setEnabled.push([id, value]); enabled = value; }
  };
  return { store, setEnabled, disableByUser: () => { enabled = false; } };
}

test("packaged OceanMail theme is enabled once on a new profile, then the user's choice stands", async () => {
  installBrowserMock({ existingAccounts: [] });
  const theme = addThemeMocks();
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.deepEqual(theme.setEnabled, [["oceanmail-theme@oceanmail.dev", true]]);
  theme.disableByUser();
  assert.equal(await mod.ensureOceanMailThemeDefault(), "already_applied");
  assert.equal(theme.setEnabled.length, 1, "a later start never re-enables it over the user's choice");
});

test("development profile without the theme: nothing enabled, nothing remembered", async () => {
  installBrowserMock({ existingAccounts: [] });
  const theme = addThemeMocks({ installed: false });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.equal(await mod.ensureOceanMailThemeDefault(), "not_installed");
  assert.deepEqual(theme.setEnabled, []);
  assert.deepEqual(theme.store, {});
});

test("welcome page opens once per profile, then never again", async () => {
  installBrowserMock({ existingAccounts: [] });
  const stored = {};
  const opened = [];
  globalThis.browser.storage = { local: {
    async get(key) { return key in stored ? { [key]: stored[key] } : {}; },
    async set(values) { Object.assign(stored, values); }
  } };
  globalThis.browser.runtime.getURL = (path) => `moz-extension://test/${path}`;
  globalThis.browser.tabs = { async create(props) { opened.push(props.url); return { id: 1 }; } };
  const { ensureWelcomeShown } = await freshImport();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The import's own startup run already opened it.
  assert.deepEqual(opened, ["moz-extension://test/space/index.html?page=welcome"]);
  assert.equal(await ensureWelcomeShown(), "already_shown");
  assert.equal(opened.length, 1);
});

test("welcome page is skipped where tabs or storage are unavailable", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { ensureWelcomeShown } = await freshImport();
  assert.equal(await ensureWelcomeShown(), "unavailable");
});

// Compose-time Important toggle (issue #21): the composeAction listener and
// the compose-state listener are invoked directly, against a compose window
// whose native priority the mock keeps per tab.
function installComposeMock(initialPriority) {
  installBrowserMock({ existingAccounts: [] });
  const state = { priority: { 7: initialPriority }, set: [], icons: [], titles: [], listeners: {} };
  globalThis.browser.compose = {
    async getComposeDetails(tabId) {
      if (!(tabId in state.priority)) throw new Error("no such tab");
      return { priority: state.priority[tabId] };
    },
    async setComposeDetails(tabId, details) {
      state.set.push({ tabId, ...details });
      state.priority[tabId] = details.priority;
    },
    onComposeStateChanged: { addListener(fn) { state.listeners.stateChanged = fn; } }
  };
  globalThis.browser.composeAction = {
    onClicked: { addListener(fn) { state.listeners.clicked = fn; } },
    async setIcon(arg) { state.icons.push(arg); },
    async setTitle(arg) { state.titles.push(arg); }
  };
  return state;
}

test("Important toggle: click sets native priority high, then normal, and updates icon and title", async () => {
  const state = installComposeMock("normal");
  await freshImport();
  assert.equal(typeof state.listeners.clicked, "function");

  await state.listeners.clicked({ id: 7 });
  assert.deepEqual(state.set, [{ tabId: 7, priority: "high" }]);
  assert.deepEqual(state.icons.at(-1), { tabId: 7, path: "icons/important-on.svg" });
  assert.deepEqual(state.titles.at(-1), { tabId: 7, title: "Important (click to unmark)" });

  await state.listeners.clicked({ id: 7 });
  assert.deepEqual(state.set.at(-1), { tabId: 7, priority: "normal" });
  assert.deepEqual(state.icons.at(-1), { tabId: 7, path: "icons/important-off.svg" });
  assert.deepEqual(state.titles.at(-1), { tabId: 7, title: "Mark Important" });
});

test("Important toggle: a resumed high-priority draft shows as Important and a click unmarks it", async () => {
  const state = installComposeMock("highest");
  await freshImport();
  await state.listeners.stateChanged({ id: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(state.icons.at(-1), { tabId: 7, path: "icons/important-on.svg" });
  await state.listeners.clicked({ id: 7 });
  assert.deepEqual(state.set, [{ tabId: 7, priority: "normal" }]);
});

test("Important toggle: a closed compose tab changes nothing and does not throw", async () => {
  const state = installComposeMock("normal");
  await freshImport();
  const quiet = console.error;
  console.error = () => {};
  try {
    await state.listeners.clicked({ id: 99 });
  } finally {
    console.error = quiet;
  }
  assert.deepEqual(state.set, []);
  assert.deepEqual(state.icons, []);
});

// Compose size estimate (DT-07): the Important button also carries a live
// encoded-size estimate, but only for a message from an OceanMail account.
function installEstimateMock({ identityAccountId, body, attachments = [] }) {
  const state = installComposeMock("normal");
  state.badges = [];
  state.details = { priority: "normal", identityId: "id-1", to: ["a@station.test"], subject: "Hi", plainTextBody: body };
  globalThis.browser.compose.getComposeDetails = async (tabId) => {
    if (tabId !== 7) throw new Error("no such tab");
    return { ...state.details };
  };
  globalThis.browser.compose.listAttachments = async () => attachments;
  globalThis.browser.composeAction.setBadgeText = async (arg) => { state.badges.push(arg); };
  globalThis.browser.identities = { async get(id) { return { id, accountId: identityAccountId }; } };
  return state;
}

test("Compose estimate: an OceanMail account's compose shows an approximate byte badge and an estimate tooltip", async () => {
  const state = installEstimateMock({ identityAccountId: "acct-ship@station.test", body: "Bientôt ⛵" });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  await state.listeners.stateChanged({ id: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(state.badges.at(-1).text, /^≈\d+B$/);
  const title = state.titles.at(-1).title;
  assert.match(title, /^Mark Important\n/);
  assert.match(title, /Size estimate: ≈ [\d,]+ bytes encoded \(UTF-8\), before compression, ≈ .* at a nominal \d+ B\/s\. .*Estimate only/);

  // Typing more multi-byte text raises the badge by bytes, not characters.
  const before = Number(state.badges.at(-1).text.slice(1, -1));
  state.details.plainTextBody += "⛵⛵";
  await state.listeners.stateChanged({ id: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(Number(state.badges.at(-1).text.slice(1, -1)) - before, 6);
});

test("Compose estimate: another account's compose gets no badge and the plain Important title", async () => {
  const state = installEstimateMock({ identityAccountId: "acct-gmail", body: "Hello" });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  await state.listeners.stateChanged({ id: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(state.titles.at(-1), { tabId: 7, title: "Mark Important" });
  assert.ok(state.badges.every((badge) => badge.text === ""));
});

// DT-13 (UI-55, UI-58): background work never steals focus. The periodic
// Mail folder sync (every 10 s) and the compose estimate refresh (every 2 s)
// run while the user is working elsewhere, so they must make no focus() call,
// must not raise or focus a window (windows.update({ focused })), and must not
// open or switch a tab or Space. The intervals are driven with mocked timers.
test("background refresh and sync: no focus() call, no windows.update({focused}), no tab or Space switch", async (t) => {
  const { calls } = installBrowserMock({ existingAccounts: [] });
  const raised = [];
  const record = (name) => async (...args) => { raised.push({ name, args }); };
  const composeReads = [];
  globalThis.browser.windows = {
    update: record("windows.update"),
    create: record("windows.create"),
    getCurrent: async () => ({ id: 1, focused: false })
  };
  globalThis.browser.tabs = {
    query: async () => [{ id: 7, type: "messageCompose" }],
    update: record("tabs.update"),
    create: record("tabs.create"),
    highlight: record("tabs.highlight"),
    onRemoved: { addListener() {} }
  };
  globalThis.browser.spaces.open = record("spaces.open");
  globalThis.browser.compose.getComposeDetails = async (tabId) => {
    composeReads.push(tabId);
    return { priority: "normal" };
  };
  // Anything that moved focus inside a page would go through an element's
  // focus(); background.js has no document, so a global focus() spy catches
  // a stray window.focus() too.
  const focusCalls = [];
  globalThis.focus = (...args) => focusCalls.push(args);
  t.after(() => { delete globalThis.focus; });

  t.mock.timers.enable({ apis: ["setInterval"] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const syncsAtStart = calls.syncFolders.length;

  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(10_000);
    await new Promise((resolve) => setImmediate(resolve));
  }

  // The background work did run.
  assert.ok(calls.syncFolders.length >= syncsAtStart + 3, "folder sync ticks ran");
  assert.ok(composeReads.length >= 3, "compose estimate refresh ticks ran");

  assert.deepEqual(focusCalls, [], "no focus() call");
  assert.deepEqual(
    raised.filter((c) => c.name === "windows.update" && c.args.some((a) => a && typeof a === "object" && "focused" in a)),
    [],
    "no windows.update({ focused })"
  );
  assert.deepEqual(raised, [], "no window, tab or Space is opened, raised or switched");
});

// DT-14 (UI-57): only Emergency interrupts. notifyNotice() is the one path
// for OceanMail notices; an ordinary arrival never reaches
// browser.notifications, an Emergency notice raises exactly one.
test("notifyNotice: an ordinary arrival raises no system notification", async () => {
  installBrowserMock({ existingAccounts: [] });
  const created = [];
  globalThis.browser.notifications = { async create(id, options) { created.push({ id, options }); return id; } };
  const { notifyNotice } = await freshImport();
  const result = await notifyNotice({ kind: "arrival", title: "New mail", message: "From Alice" });
  assert.equal(result.delivery, "quiet");
  assert.deepEqual(created, []);
});

test("notifyNotice: an Emergency notice raises one system notification", async () => {
  installBrowserMock({ existingAccounts: [] });
  const created = [];
  globalThis.browser.runtime.getURL = (path) => `moz-extension://test/${path}`;
  globalThis.browser.notifications = { async create(id, options) { created.push({ id, options }); return id; } };
  const { notifyNotice } = await freshImport();
  const result = await notifyNotice({ kind: "emergency", title: "Emergency from Windward", message: "Man overboard" });
  assert.equal(result.delivery, "interrupt");
  assert.equal(created.length, 1);
  assert.equal(created[0].options.title, "Emergency from Windward");
  assert.equal(created[0].options.iconUrl, "moz-extension://test/icons/oceanmail-32.svg");
});

test("notifyNotice: an arrival is dropped when New mail notifications are off (DT-15)", async () => {
  installBrowserMock({ existingAccounts: [] });
  const stored = { notifyArrival: false };
  globalThis.browser.storage = { local: {
    async get(keys) { return Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, stored[k]])); },
    async set(values) { Object.assign(stored, values); }
  } };
  globalThis.browser.notifications = { async create() { throw new Error("must not be called"); } };
  const { notifyNotice } = await freshImport();
  const off = await notifyNotice({ kind: "arrival", title: "New mail" });
  assert.equal(off.reason, "category_off");
  stored.notifyArrival = true;
  const on = await notifyNotice({ kind: "arrival", title: "New mail" });
  assert.equal(on.reason, undefined);
  assert.equal(on.delivery, "quiet");
});

test("manifest asks for the notifications permission Emergency needs", async () => {
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(new URL("./manifest.json", import.meta.url), "utf8"));
  assert.ok(manifest.permissions.includes("notifications"));
});

test("both OceanMail profiles turn off Thunderbird's new-mail alert and sound", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const file of ["../packaging/common/oceanmail-user.js", "../scripts/dev-launch.sh"]) {
    const prefs = await readFile(new URL(file, import.meta.url), "utf8");
    assert.match(prefs, /user_pref\("mail\.biff\.show_alert", false\);/, file);
    assert.match(prefs, /user_pref\("mail\.biff\.play_sound", false\);/, file);
    // Visible but quiet (UI-58): the unread badge and tray icon stay on.
    assert.doesNotMatch(prefs, /mail\.biff\.show_(badge|tray_icon)", false/, file);
  }
});

// ---------------------------------------------------------------------------
// Issue #109 (#13 item 4): unrelated accounts are never touched, and the
// listeners and UI OceanMail adds go away on disable, reload or uninstall.
// ---------------------------------------------------------------------------

const SHIP = { id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } };
const BOB = { id: "acct-bob@station.test", name: "Bob", rootFolder: { id: "root-bob" } };
const GMAIL = { id: "acct-unrelated-gmail", name: "Someone's Gmail", rootFolder: { id: "root-gmail" } };
const LOCAL = { id: "account-local", name: "Local Folders", rootFolder: { id: "root-local" } };

test("startup with an unrelated account in the profile: provisioning, Saved folders and every folder sync see only OceanMail's accounts", async (t) => {
  // The unrelated accounts are in the profile from the start, so the
  // module's own startup run is the one under test.
  const { calls } = installBrowserMock({ existingAccounts: [GMAIL, SHIP, LOCAL, BOB] });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const mod = await freshImport();
  await mod.initializeOceanMail();

  assert.deepEqual(calls.ensureAccount, ["ship@station.test", "bob@station.test"], "only OceanMail's own two accounts are provisioned");
  assert.deepEqual(calls.foldersQuery, [SHIP.id, BOB.id], "only OceanMail accounts are queried for Saved");
  assert.deepEqual(
    calls.foldersCreate.map((c) => c.rootFolderId),
    ["root-ship", "root-bob"],
    "Saved is created only under OceanMail accounts"
  );

  // The 10 s folder-sync timer keeps passing the same explicit list.
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(10_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(calls.syncFolders.length >= 3, "startup sync plus timer syncs ran");
  for (const ids of calls.syncFolders) {
    assert.deepEqual(ids, [SHIP.id, BOB.id], "folder sync is given exactly the OceanMail account ids");
  }
});

// background.js has no shutdown code of its own: every listener it adds is
// on a `browser.*` event of its own background context, and Thunderbird
// unregisters those itself when it unloads that context on disable, reload
// or uninstall. This pins that inventory, so a listener added somewhere
// Thunderbird would not clean up (a global or chrome target) fails here and
// needs its own removal path. The UI and the chrome listener OceanMail adds
// to Thunderbird's windows belong to the Experiment, whose onShutdown() is
// tested below.
test("every listener background.js adds is on its own browser.* events, which Thunderbird unregisters when the background unloads", async (t) => {
  installBrowserMock({ existingAccounts: [] });
  const added = [];
  const removed = [];
  const spyEvent = (name) => ({
    addListener(fn) { added.push({ name, fn }); },
    removeListener(fn) { removed.push({ name, fn }); },
    hasListener(fn) { return added.some((a) => a.fn === fn); }
  });
  const b = globalThis.browser;
  b.runtime.onStartup = spyEvent("runtime.onStartup");
  b.tabs = { onRemoved: spyEvent("tabs.onRemoved"), async query() { return []; } };
  b.compose.onAttachmentAdded = spyEvent("compose.onAttachmentAdded");
  b.compose.onAttachmentRemoved = spyEvent("compose.onAttachmentRemoved");
  b.compose.onIdentityChanged = spyEvent("compose.onIdentityChanged");
  b.compose.onComposeStateChanged = spyEvent("compose.onComposeStateChanged");
  b.composeAction.onClicked = spyEvent("composeAction.onClicked");
  const globalAdds = [];
  globalThis.addEventListener = (...args) => globalAdds.push(args);
  t.after(() => { delete globalThis.addEventListener; });

  const mod = await freshImport();
  await mod.initializeOceanMail();

  assert.deepEqual(
    added.map((a) => a.name).sort(),
    [
      "compose.onAttachmentAdded",
      "compose.onAttachmentRemoved",
      "compose.onComposeStateChanged",
      "compose.onIdentityChanged",
      "composeAction.onClicked",
      "runtime.onStartup",
      "tabs.onRemoved"
    ],
    "the full listener inventory; a new one needs a look at how it is removed"
  );
  assert.ok(added.every((a) => typeof a.fn === "function"));
  assert.equal(new Set(added.map((a) => a.name)).size, added.length, "each event gets one listener, not one per run");
  assert.deepEqual(globalAdds, [], "no listener on a global target");
  assert.deepEqual(removed, [], "background.js removes none itself; it relies on the context unload");
});

// --- The Experiment (experiment/mail-folders.js) in a node:vm context ------
//
// A fake about:3pane document just big enough for syncFolders() and
// onShutdown(): a folder tree with one row per account (Ship and an
// unrelated Gmail account, each with Inbox, Saved and Sent rows), a thread
// pane and the account-central browser. Every addEventListener and
// removeEventListener call on any node is recorded.

const FOLDER_FLAGS = { Inbox: 0x1000, SentMail: 0x200 };

class FakeNode {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = tag;
    this.id = "";
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = {};
    this.hidden = false;
    this.textContent = "";
    this.icon = {};
    const classes = new Set();
    this.classList = {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    };
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  addEventListener(type, fn) { this.ownerDocument.listenerLog.push({ op: "add", node: this, type, fn }); }
  removeEventListener(type, fn) { this.ownerDocument.listenerLog.push({ op: "remove", node: this, type, fn }); }
  detach() {
    if (this.parentElement) {
      const siblings = this.parentElement.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentElement = null;
    }
  }
  appendChild(node) { node.detach(); node.parentElement = this; this.children.push(node); return node; }
  prepend(node) { node.detach(); node.parentElement = this; this.children.unshift(node); }
  after(node) {
    node.detach();
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this) + 1, 0, node);
    node.parentElement = this.parentElement;
  }
  remove() { this.detach(); }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    const siblings = this.parentElement.children;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node === this.ownerDocument.root;
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
  matches(selector) {
    // Only the selectors mail-folders.js uses.
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector === "[data-oceanmail-pseudo]") return "oceanmailPseudo" in this.dataset;
    if (selector === 'li[is="folder-tree-row"][data-server-key]') {
      return this.tagName === "li" && this.attributes.is === "folder-tree-row" && "serverKey" in this.dataset;
    }
    throw new Error(`fake DOM does not support selector ${selector}`);
  }
  querySelectorAll(selector) { return [...this.descendants()].filter((n) => n.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function folderWithColumns(name, { isServer = false, flags = 0, columnStates = {} } = {}) {
  let stored = JSON.stringify(columnStates);
  return {
    name,
    isServer,
    getFlag: (flag) => (flags & flag) !== 0,
    msgDatabase: { dBFolderInfo: {
      getCharProperty: (key) => (key === "columnStates" ? stored : ""),
      setCharProperty: (key, value) => { if (key === "columnStates") stored = value; }
    } },
    get columnStates() { return JSON.parse(stored); }
  };
}

function buildAccount(doc, foldersByUri, key, email) {
  const folders = {
    root: folderWithColumns(email, { isServer: true }),
    inbox: folderWithColumns("Inbox", { flags: FOLDER_FLAGS.Inbox }),
    saved: folderWithColumns("Saved"),
    sent: folderWithColumns("Sent", { flags: FOLDER_FLAGS.SentMail, columnStates: { subjectCol: { visible: true } } })
  };
  const serverKey = `server-${key}`;
  const serverRow = doc.createElement("li", { is: "folder-tree-row" });
  serverRow.dataset.serverKey = serverKey;
  serverRow.uri = `imap://${key}/`;
  serverRow.childList = doc.createElement("ul");
  serverRow.appendChild(serverRow.childList);
  foldersByUri.set(serverRow.uri, folders.root);
  for (const part of ["inbox", "sent", "saved"]) {
    const row = doc.createElement("li", { is: "folder-tree-row" });
    row.dataset.serverKey = serverKey;
    row.uri = `imap://${key}/${part}`;
    foldersByUri.set(row.uri, folders[part]);
    serverRow.childList.appendChild(row);
  }
  folders.root.getFolderWithFlags = (flag) =>
    [folders.inbox, folders.sent].find((f) => f.getFlag(flag)) || null;
  const account = {
    key,
    incomingServer: { key: serverKey, prettyName: email, rootFolder: folders.root },
    defaultIdentity: { email, fullName: key }
  };
  return { account, serverRow, folders };
}

function loadMailFoldersExperiment() {
  const doc = {
    readyState: "complete",
    listenerLog: [],
    createElement(tag, options) {
      const node = new FakeNode(doc, tag);
      if (options?.is) node.setAttribute("is", options.is);
      return node;
    },
    createXULElement(tag) { return doc.createElement(tag); },
    getElementById(id) { return id ? doc.root.querySelector(`#${id}`) : null; },
    querySelectorAll(selector) { return doc.root.querySelectorAll(selector); }
  };
  doc.root = new FakeNode(doc, "html");
  doc.head = doc.root.appendChild(doc.createElement("head"));
  doc.body = doc.root.appendChild(doc.createElement("body"));
  const folderTree = doc.createElement("ul");
  folderTree.id = "folderTree";
  doc.body.appendChild(folderTree);
  const threadPane = doc.createElement("div");
  threadPane.id = "threadPane";
  doc.body.appendChild(threadPane);
  const accountCentral = doc.createElement("browser");
  accountCentral.id = "accountCentralBrowser";
  doc.body.appendChild(accountCentral);

  const foldersByUri = new Map();
  const ship = buildAccount(doc, foldersByUri, "ship", "ship@station.test");
  const gmail = buildAccount(doc, foldersByUri, "gmail", "someone@gmail.example");
  folderTree.appendChild(gmail.serverRow);
  folderTree.appendChild(ship.serverRow);

  const columns = { added: [], removed: [], refreshed: [] };
  const xul = new Map();
  const paneWindow = { folderPane: { hideLocalFolders: false } };
  const MailServices = {
    accounts: { accounts: [gmail.account, ship.account] },
    folderLookup: {
      getFolderForURL(uri) {
        if (!foldersByUri.has(uri)) throw new Error(`no folder ${uri}`);
        return foldersByUri.get(uri);
      }
    }
  };
  const modules = {
    "resource:///modules/MailServices.sys.mjs": { MailServices },
    "resource:///modules/MailE10SUtils.sys.mjs": { MailE10SUtils: { loadURI() {} } },
    "chrome://messenger/content/ThreadPaneColumns.mjs": { ThreadPaneColumns: {
      addCustomColumn: (id) => columns.added.push(id),
      refreshCustomColumn: (id) => columns.refreshed.push(id),
      removeCustomColumn: (id) => columns.removed.push(id)
    } }
  };
  const chromeBrowser = { currentURI: { spec: "about:3pane" }, contentDocument: doc, contentWindow: paneWindow };
  const mailWindow = { document: { getElementById: (id) => (id === "tabmail" ? { tabInfo: [{ chromeBrowser }] } : null) } };
  const context = {
    console,
    ExtensionAPI: class {},
    Ci: { nsMsgFolderFlags: FOLDER_FLAGS },
    ChromeUtils: { importESModule: (url) => modules[url] },
    Services: {
      wm: { *getEnumerator() { yield mailWindow; } },
      prefs: { getIntPref: (_name, fallback) => fallback },
      xulStore: {
        hasValue: (...key) => xul.has(key.join("|")),
        getValue: (...key) => xul.get(key.join("|")) ?? "",
        setValue: (uri, id, attr, value) => xul.set([uri, id, attr].join("|"), value),
        removeValue: (...key) => xul.delete(key.join("|"))
      }
    }
  };
  const source = readFileSync(new URL("./experiment/mail-folders.js", import.meta.url), "utf8");
  runInNewContext(source, context, { filename: "mail-folders.js" });
  const experiment = new context.oceanmailMailFolders();
  const api = experiment.getAPI({ extension: { baseURI: { spec: "moz-extension://oceanmail/" } } }).oceanmailMailFolders;
  return { api, experiment, doc, folderTree, ship, gmail, columns, xul, paneWindow };
}

function liveListeners(doc) {
  const live = [];
  for (const entry of doc.listenerLog) {
    if (entry.op === "add") {
      live.push(entry);
    } else {
      const i = live.findIndex((l) => l.node === entry.node && l.type === entry.type && l.fn === entry.fn);
      if (i !== -1) live.splice(i, 1);
    }
  }
  return live;
}

test("Experiment folder sync touches only the given OceanMail account: no row, column state or Sent change under an unrelated account", async () => {
  const { api, doc, ship, gmail, columns } = loadMailFoldersExperiment();
  const gmailSentBefore = gmail.folders.sent.columnStates;
  const gmailRowsBefore = gmail.serverRow.childList.children.slice();

  const result = await api.syncFolders([ship.account.key]);
  assert.equal(result.docErrors.length, 0, result.docErrors.join("\n"));
  assert.equal(result.accountCount, 1);
  assert.equal(result.rowsInserted, 1);
  // A second pass is idempotent.
  assert.equal((await api.syncFolders([ship.account.key])).rowsInserted, 0);

  const pseudo = doc.querySelectorAll("[data-oceanmail-pseudo]");
  assert.equal(pseudo.length, 1, "one Available row in all");
  assert.equal(pseudo[0].parentElement, ship.serverRow.childList, "Available sits under Ship");
  assert.equal(pseudo[0].dataset.oceanmailAccount, "ship");
  assert.equal(ship.serverRow.childList.children[1], pseudo[0], "Available follows Ship's Inbox");
  assert.equal(ship.serverRow.childList.children[2].uri, "imap://ship/saved", "Saved follows Available");

  assert.deepEqual(gmail.serverRow.childList.children, gmailRowsBefore, "the Gmail folder rows are untouched");
  assert.deepEqual(gmail.folders.sent.columnStates, gmailSentBefore, "the Gmail Sent layout is untouched");
  assert.deepEqual(gmail.folders.inbox.columnStates, {}, "the Gmail Inbox layout is untouched");
  assert.equal(ship.folders.sent.columnStates.oceanmailStatus.visible, true, "Ship's Sent shows the status column");
  assert.deepEqual(columns.added, ["oceanmailStatus"]);

  // An empty or missing list touches nothing at all.
  const fresh = loadMailFoldersExperiment();
  for (const ids of [[], undefined, [fresh.gmail.account.key + "-not-oceanmail"]]) {
    const r = await fresh.api.syncFolders(ids);
    assert.equal(r.accountCount, 0);
    assert.equal(r.rowsInserted, 0);
  }
  assert.equal(fresh.doc.querySelectorAll("[data-oceanmail-pseudo]").length, 0);
  assert.deepEqual(fresh.gmail.folders.sent.columnStates, { subjectCol: { visible: true } });
});

test("Experiment onShutdown (disable, reload, uninstall) removes every listener and every piece of UI the folder sync added", async () => {
  const { api, experiment, doc, folderTree, ship, gmail, columns, xul, paneWindow } = loadMailFoldersExperiment();
  const xulBefore = new Map(xul);
  await api.syncFolders([ship.account.key]);
  await api.syncFolders([ship.account.key]);

  // What the sync added, so the test cannot pass vacuously.
  const added = doc.listenerLog.filter((e) => e.op === "add");
  assert.ok(added.some((e) => e.node === folderTree && e.type === "select"), "the folder tree select listener was added");
  assert.equal(added.filter((e) => e.node === folderTree).length, 1, "the select listener is added once, not on every pass");
  assert.ok(doc.getElementById("oceanmailOverlay") && doc.getElementById("oceanmailSentBanner") && doc.getElementById("oceanmail-pseudo-style"));
  assert.equal(paneWindow.folderPane.hideLocalFolders, true);
  doc.body.classList.add("oceanmail-pseudo-folder"); // as if Available was open

  experiment.onShutdown(false);

  const leftOver = liveListeners(doc).filter((l) => l.node.isConnected);
  assert.deepEqual(
    leftOver.map((l) => `${l.node.id || l.node.tagName} ${l.type}`),
    [],
    "every listener still attached to the document after shutdown was removed"
  );
  assert.equal(doc.querySelectorAll("[data-oceanmail-pseudo]").length, 0, "Available row removed");
  for (const id of ["oceanmailOverlay", "oceanmailSentBanner", "oceanmail-pseudo-style", "oceanmailCloseButton", "oceanmailPseudoBrowser"]) {
    assert.equal(doc.getElementById(id), null, `#${id} removed`);
  }
  assert.equal(doc.body.classList.contains("oceanmail-pseudo-folder"), false, "body class removed");
  assert.equal(folderTree.dataset.oceanmailWired, undefined, "wired flag cleared, so a reload wires afresh");
  assert.equal(folderTree._oceanmailSelectHandler, undefined);
  assert.equal(doc._oceanmailAccountsByServerKey, undefined);
  assert.deepEqual(columns.removed, ["oceanmailStatus"], "status column unregistered");
  assert.equal("oceanmailStatus" in ship.folders.sent.columnStates, false, "Ship's Sent layout keeps no OceanMail entry");
  assert.deepEqual(gmail.folders.sent.columnStates, { subjectCol: { visible: true } }, "Gmail's Sent layout still untouched");
  assert.deepEqual(xul, xulBefore, "Local Folders visibility given back as it was");
  assert.equal(paneWindow.folderPane.hideLocalFolders, false);

  // Reload: enabling again wires exactly one listener and one row again.
  const reload = loadMailFoldersExperiment();
  await reload.api.syncFolders([reload.ship.account.key]);
  reload.experiment.onShutdown(false);
  await reload.api.syncFolders([reload.ship.account.key]);
  assert.equal(liveListeners(reload.doc).filter((l) => l.node === reload.folderTree).length, 1, "one select listener after a reload");
  assert.equal(reload.doc.querySelectorAll("[data-oceanmail-pseudo]").length, 1, "one Available row after a reload");
  assert.deepEqual(reload.columns.added, ["oceanmailStatus", "oceanmailStatus"], "column registered again after a reload");
});

test("Experiment onShutdown on application quit leaves the UI alone (Thunderbird is closing anyway)", async () => {
  const { api, experiment, doc, columns } = loadMailFoldersExperiment();
  await api.syncFolders(["ship"]);
  const logLength = doc.listenerLog.length;
  experiment.onShutdown(true);
  assert.equal(doc.listenerLog.length, logLength, "no listener work");
  assert.equal(doc.querySelectorAll("[data-oceanmail-pseudo]").length, 1);
  assert.deepEqual(columns.removed, []);
});

// --- Mail-folder sync logging (Desktop #71) ---------------------------------
//
// syncMailFolders runs every 10 s. It logs a result only when it differs
// from the last one logged, and logs every failure.

async function withConsoleSpy(fn) {
  const logs = [];
  const errors = [];
  const { log, error } = console;
  console.log = (...args) => logs.push(args);
  console.error = (...args) => errors.push(args);
  try {
    await fn({ logs, errors });
  } finally {
    console.log = log;
    console.error = error;
  }
}

const syncLogs = (logs) => logs.filter((args) => args[0] === "[OceanMail] mail folders synced:");

async function syncModuleWithResults(results) {
  installBrowserMock();
  let index = 0;
  globalThis.browser.oceanmailMailFolders.syncFolders = async () => {
    const next = results[Math.min(index++, results.length - 1)];
    if (next instanceof Error) throw next;
    // A fresh copy each call, as the real experiment returns a new object
    // every run: an identity comparison must not pass these tests.
    return structuredClone(next);
  };
  const mod = await freshImport();
  // Let the import-time initializeOceanMail() finish its own first sync.
  await new Promise((resolve) => setTimeout(resolve, 10));
  return mod;
}

test("mail-folder sync: repeated identical results log once", async () => {
  await withConsoleSpy(async ({ logs, errors }) => {
    const same = { rowsInserted: 0, docErrors: [] };
    const { syncMailFolders } = await syncModuleWithResults([same]);
    await syncMailFolders();
    await syncMailFolders();
    await syncMailFolders();
    assert.equal(syncLogs(logs).length, 1, "identical results after the first are not logged");
    assert.deepEqual(syncLogs(logs)[0][1], same);
    assert.equal(errors.length, 0);
  });
});

test("mail-folder sync: a changed result logs again", async () => {
  await withConsoleSpy(async ({ logs }) => {
    const a = { rowsInserted: 0, docErrors: [] };
    const b = { rowsInserted: 2, docErrors: [] };
    // The import-time sync takes the first result.
    const { syncMailFolders } = await syncModuleWithResults([a, a, b, b, a]);
    await syncMailFolders(); // a: unchanged
    await syncMailFolders(); // b: changed
    await syncMailFolders(); // b: unchanged
    await syncMailFolders(); // a: changed back
    assert.deepEqual(syncLogs(logs).map((args) => args[1]), [a, b, a]);
  });
});

test("mail-folder sync: every failure is logged with console.error, and the next success is logged", async () => {
  await withConsoleSpy(async ({ logs, errors }) => {
    const ok = { rowsInserted: 0, docErrors: [] };
    const boom = new Error("experiment threw");
    const { syncMailFolders } = await syncModuleWithResults([ok, boom, boom, ok, ok]);
    await syncMailFolders(); // boom
    await syncMailFolders(); // boom again: still logged
    await syncMailFolders(); // ok: recovery is logged even though it equals the last success
    await syncMailFolders(); // ok: unchanged
    const failures = errors.filter((args) => args[0] === "[OceanMail] failed to sync mail folders:");
    assert.equal(failures.length, 2, "no failure is swallowed");
    assert.equal(failures[0][1], boom);
    assert.equal(syncLogs(logs).length, 2, "first success and the recovery");
  });
});

test("mail-folder sync: every result with document errors is logged with console.error, and the next clean result is logged", async () => {
  await withConsoleSpy(async ({ logs, errors }) => {
    const ok = { rowsInserted: 0, docErrors: [] };
    const docFail = { rowsInserted: 0, docErrors: ["TypeError: row is null"] };
    // syncFolders() reports a broken window in docErrors instead of rejecting.
    const { syncMailFolders } = await syncModuleWithResults([ok, docFail, docFail, ok, ok]);
    await syncMailFolders(); // docFail
    await syncMailFolders(); // docFail again: still logged, not deduplicated
    await syncMailFolders(); // ok: recovery is logged even though it equals the last clean result
    await syncMailFolders(); // ok: unchanged
    const docErrorLogs = errors.filter((args) => args[0] === "[OceanMail] mail folders synced with document errors:");
    assert.equal(docErrorLogs.length, 2, "no document error is swallowed");
    assert.deepEqual(docErrorLogs[0][1], docFail);
    assert.deepEqual(syncLogs(logs).map((args) => args[1]), [ok, ok], "first clean result and the recovery");
  });
});
