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
// mockable in plain Node, unlike experiment/mail-folders.js (a privileged
// Experiment script; its own idempotency guards — statusColumnRegistered,
// the `doc.getElementById(rowId)` check in ensureAvailableRow, the named-
// handler-plus-dataset-flag guard in wireSelectListener — are documented
// and code-reviewed here rather than unit-tested, and are exactly what
// verification workstation's live "restart: no duplicate Spaces/pseudo-folders/columns/listener
// behavior" re-verification checks directly).
//
// Each test imports background.js fresh via a uniquely-querystringed
// specifier (a distinct resolved module URL forces Node's ESM loader to
// re-evaluate the module, including its top-level
// `initializeOceanMail()`/`runtime.onStartup.addListener()` calls, against
// that test's own `globalThis.browser` mock) so tests never share module
// state.

import { test } from "node:test";
import assert from "node:assert/strict";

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
    return next;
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
