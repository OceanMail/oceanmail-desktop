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
function installBrowserMock({
  existingAccounts = [],
  foldersByAccount = {},
  storage = {},
  accountCreated = true,
  existingSpaceNames = [],
  createPrefix = ""
} = {}) {
  const calls = {
    spacesQuery: 0,
    spacesCreate: [],
    spacesRemove: [],
    ensureAccount: [],
    foldersQuery: [],
    foldersCreate: [],
    syncFolders: [],
    syncFolderNames: [],
    syncSentStatus: [],
    applyDockIcon: 0,
    applyNotificationAppName: 0
  };
  const existingSpaces = existingSpaceNames.map((name) => ({ id: `space-${name}`, name }));
  const startupListeners = [];
  // Root-level folders per account id: { name, path }. Preseeded folders
  // stand for folders that existed before this start (a user's own, or one
  // an older OceanMail version created).
  const folders = new Map(
    Object.entries(foldersByAccount).map(([id, list]) => [id, list.map((f) => ({ ...f }))])
  );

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
        return { created: accountCreated, accountId: `acct-${config.emailAddress}` };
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
        return (folders.get(accountId) || []).map((f) => ({ ...f, accountId }));
      },
      async create(rootFolderId, name) {
        calls.foldersCreate.push({ rootFolderId, name });
        // Find which account this root belongs to, to make a second
        // ensureSavedFolders() pass correctly see it as already existing —
        // mirrors real Thunderbird behavior closely enough for this test.
        // createPrefix stands for a server namespace (#244): `/INBOX`.
        const folder = { name, path: `${createPrefix}/${name}` };
        const account = existingAccounts.find((a) => a.rootFolder.id === rootFolderId);
        if (account) {
          if (!folders.has(account.id)) {
            folders.set(account.id, []);
          }
          folders.get(account.id).push(folder);
        }
        return { ...folder, accountId: account?.id };
      }
    },
    storage: {
      local: {
        async get(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const key of list) {
            if (key in storage) {
              out[key] = structuredClone(storage[key]);
            }
          }
          return out;
        },
        async set(values) {
          Object.assign(storage, structuredClone(values));
        }
      }
    },
    oceanmailDockIcon: {
      async applyDockIcon() {
        calls.applyDockIcon++;
        return "not_macos";
      }
    },
    oceanmailNotifyAppName: {
      async applyNotificationAppName() {
        calls.applyNotificationAppName++;
        return "not_linux";
      }
    },
    oceanmailMailFolders: {
      async syncFolders(ids, savedFolderNames, sentStatusByLogin) {
        calls.syncFolders.push(ids);
        calls.syncFolderNames.push(savedFolderNames);
        calls.syncSentStatus.push(sentStatusByLogin);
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

  return { calls, startupListeners, folders, storage };
}

function freshImport() {
  importCounter += 1;
  return import(`./background.js?test-case=${importCounter}`);
}

test("#303: initializeOceanMail sets the Dock icon once, first", async () => {
  const { calls } = installBrowserMock({
    existingAccounts: [{ id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } }]
  });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  await mod.initializeOceanMail();
  assert.equal(calls.applyDockIcon, 1);
});

test("#303: a failing or missing Dock icon Experiment never stops startup", async () => {
  const { calls } = installBrowserMock({
    existingAccounts: [{ id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } }]
  });
  globalThis.browser.oceanmailDockIcon.applyDockIcon = async () => { throw new Error("no experiment"); };
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    const mod = await freshImport();
    await mod.initializeOceanMail();
    assert.equal(await mod.applyDockIcon(), "unavailable");
  } finally {
    console.error = originalError;
  }
  assert.ok(calls.ensureAccount.length > 0, "accounts are still provisioned");
  assert.ok(errors.some((args) => args[0] === "[OceanMail] dock icon:"));
});

test("#320: initializeOceanMail sets the notification app name once", async () => {
  const { calls } = installBrowserMock({
    existingAccounts: [{ id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } }]
  });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  await mod.initializeOceanMail();
  assert.equal(calls.applyNotificationAppName, 1);
});

test("#335: while libnotify is not initialised yet, it asks again until the name is set", async () => {
  installBrowserMock({ existingAccounts: [] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const answers = ["not_initted", "not_initted", "set"];
  let asked = 0;
  globalThis.browser.oceanmailNotifyAppName.applyNotificationAppName = async () => answers[asked++];
  assert.equal(await mod.applyNotificationAppName({ retryMs: 1 }), "set");
  assert.equal(asked, 3);
  assert.equal(mod.NOTIFY_APP_NAME_RETRY_MS, 60_000);
});

test("#335: any other answer ends the asking at once, and maxTries bounds it", async () => {
  installBrowserMock({ existingAccounts: [] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  for (const answer of ["not_linux", "no_libnotify", "not_applied", "failed"]) {
    let asked = 0;
    globalThis.browser.oceanmailNotifyAppName.applyNotificationAppName = async () => { asked++; return answer; };
    assert.equal(await mod.applyNotificationAppName({ retryMs: 1 }), answer);
    assert.equal(asked, 1, answer);
  }
  let asked = 0;
  globalThis.browser.oceanmailNotifyAppName.applyNotificationAppName = async () => { asked++; return "not_initted"; };
  assert.equal(await mod.applyNotificationAppName({ retryMs: 1, maxTries: 4 }), "not_initted");
  assert.equal(asked, 4);
});

test("#320: a failing or missing notification app name Experiment never stops startup", async () => {
  const { calls } = installBrowserMock({
    existingAccounts: [{ id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } }]
  });
  globalThis.browser.oceanmailNotifyAppName.applyNotificationAppName = async () => { throw new Error("no experiment"); };
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    const mod = await freshImport();
    await mod.initializeOceanMail();
    assert.equal(await mod.applyNotificationAppName(), "unavailable");
  } finally {
    console.error = originalError;
  }
  assert.ok(calls.ensureAccount.length > 0, "accounts are still provisioned");
  assert.ok(errors.some((args) => args[0] === "[OceanMail] notification app name:"));
});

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
  assert.deepEqual(afterFirstRun.spacesCreate, ["oceanmail_station"], "the Station Space created once");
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

// #340: Emergency left Desktop (ADR-030). Desktop registers no Emergency
// Space, and a profile that has one from an earlier version loses it.
test("Desktop registers no Emergency Space, and an installed profile's Emergency Space is removed (#340)", async () => {
  const { calls } = installBrowserMock({ existingAccounts: [], existingSpaceNames: ["oceanmail_station", "oceanmail_emergency"] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.ok(mod.STALE_SPACE_NAMES.includes("oceanmail_emergency"));
  assert.deepEqual(calls.spacesCreate, [], "the Station Space already exists; nothing else is created");
  assert.deepEqual(calls.spacesRemove, ["space-oceanmail_emergency"]);

  const fresh = installBrowserMock({ existingAccounts: [] });
  const mod2 = await freshImport();
  await mod2.initializeOceanMail();
  assert.deepEqual(fresh.calls.spacesCreate, ["oceanmail_station"]);
  assert.ok(!fresh.calls.spacesCreate.some((name) => /emergency/i.test(name)));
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
  assert.deepEqual(results, [
    { account: "Ship", accountId: "acct-ship@station.test", path: "/Saved", name: "Saved", created: true }
  ]);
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
  assert.deepEqual(second, [
    { account: "Ship", accountId: "acct-ship@station.test", path: "/Saved", name: "Saved", created: false }
  ]);
});

// ---------------------------------------------------------------------------
// Saved folder ownership marker (#20 part 2, #97)
// ---------------------------------------------------------------------------

const SHIP = { id: "acct-ship@station.test", name: "Ship", rootFolder: { id: "root-ship" } };
const BOB = { id: "acct-bob@station.test", name: "Bob", rootFolder: { id: "root-bob" } };
const SHIP_SAVED_KEY = JSON.stringify([SHIP.id, "/Saved"]);
const SHIP_OWN_KEY = JSON.stringify([SHIP.id, "/OceanMail Saved"]);

// Imports background.js with no accounts visible yet, so its own startup run
// touches no folders, then makes the given accounts visible for the test's
// explicit calls.
async function savedMarkerFixture({ accounts = [SHIP], foldersByAccount = {}, storage = {}, createPrefix = "" } = {}) {
  const existingAccounts = [];
  const seed = structuredClone(storage);
  const mock = installBrowserMock({ existingAccounts, foldersByAccount, createPrefix });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  // The startup run recorded origins for the mock's provisioned accounts;
  // each test sets its own.
  for (const key of Object.keys(mock.storage)) {
    delete mock.storage[key];
  }
  Object.assign(mock.storage, seed);
  existingAccounts.push(...accounts);
  return { mod, ...mock };
}

test("Saved marker: a folder OceanMail creates is marked by account id plus path", async () => {
  const { mod, storage } = await savedMarkerFixture();
  const results = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.equal(results[0].created, true);
  assert.equal(results[0].name, "Saved");
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
  assert.equal(mod.savedMarkerKey(SHIP.id, "/Saved"), SHIP_SAVED_KEY);
});

test("Saved marker: when folders.create() answers with another folder, the real Saved is marked (#365)", async () => {
  const { mod, storage } = await savedMarkerFixture();
  const create = browser.folders.create;
  browser.folders.create = async (...args) => {
    await create(...args);
    return { name: "Drafts", path: "/Drafts" };
  };
  const [result] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.equal(result.path, "/Saved");
  assert.equal(result.created, true);
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
});

test("Saved marker: a marker on Drafts from before #365 moves to the real Saved", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({
    foldersByAccount: { [SHIP.id]: [{ name: "Drafts", path: "/Drafts" }, { name: "Saved", path: "/Saved" }] },
    storage: {
      oceanmailSavedFolderMarkers: { [JSON.stringify([SHIP.id, "/Drafts"])]: true },
      oceanmailSavedMarkerMigrated: { [SHIP.id]: true }
    }
  });
  const [result] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.equal(result.path, "/Saved");
  assert.equal(calls.foldersCreate.length, 0, "no second folder is made");
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
});

test("Saved marker: a marked folder is reused with no new folder, on every later start", async () => {
  const { mod, calls } = await savedMarkerFixture({
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] },
    storage: { oceanmailSavedFolderMarkers: { [SHIP_SAVED_KEY]: true } }
  });
  for (let run = 0; run < 2; run++) {
    const [result] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "reused" } });
    assert.equal(result.created, false);
    assert.equal(result.path, "/Saved");
  }
  assert.deepEqual(calls.foldersCreate, []);
});

test("Saved marker (AC1): an unmarked pre-existing Saved is not adopted; OceanMail creates and marks OceanMail Saved", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({
    foldersByAccount: { [SHIP.id]: [{ name: "Inbox", path: "/INBOX" }, { name: "Saved", path: "/Saved" }] }
  });
  const origins = { accountOrigins: { [SHIP.id]: "reused" } };
  const [first] = await mod.ensureSavedFolders([SHIP.id], origins);
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "OceanMail Saved" }]);
  assert.equal(first.created, true);
  assert.equal(first.name, "OceanMail Saved");
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_OWN_KEY]: true }, "the user's Saved stays unmarked");

  const [second] = await mod.ensureSavedFolders([SHIP.id], origins);
  assert.equal(second.created, false);
  assert.equal(second.name, "OceanMail Saved");
  assert.equal(calls.foldersCreate.length, 1, "no second folder");
});

test("Saved marker (AC1): if OceanMail Saved is also taken by an unmarked folder, the next free name is used", async () => {
  const { mod, calls } = await savedMarkerFixture({
    foldersByAccount: {
      [SHIP.id]: [
        { name: "Saved", path: "/Saved" },
        { name: "OceanMail Saved", path: "/OceanMail Saved" }
      ]
    }
  });
  const [result] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "reused" } });
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "OceanMail Saved 2" }]);
  assert.equal(result.name, "OceanMail Saved 2");
});

test("Saved marker: a nested folder named Saved is not the account's Saved and does not block the name", async () => {
  const { mod, calls } = await savedMarkerFixture({
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Archive/Saved" }] }
  });
  await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created-legacy" } });
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "Saved" }]);
});

test("Saved marker (AC2): legacy migration marks an unmarked Saved once, in an account OceanMail created", async () => {
  for (const origin of ["created", "created-legacy"]) {
    const { mod, calls, storage } = await savedMarkerFixture({
      foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] }
    });
    const [result] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: origin } });
    assert.equal(result.created, false, origin);
    assert.equal(result.migrated, true, origin);
    assert.equal(result.path, "/Saved", origin);
    assert.deepEqual(calls.foldersCreate, [], `${origin}: no new folder`);
    assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true }, origin);
    assert.deepEqual(storage.oceanmailSavedMarkerMigrated, { [SHIP.id]: true }, origin);

    const [again] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: origin } });
    assert.equal("migrated" in again, false, `${origin}: migration does not repeat`);
  }
});

test("Saved marker (AC2): legacy migration never marks in an account OceanMail reused", async () => {
  const { mod, storage } = await savedMarkerFixture({
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] }
  });
  const [result] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "reused" } });
  assert.equal(result.name, "OceanMail Saved");
  assert.equal(SHIP_SAVED_KEY in storage.oceanmailSavedFolderMarkers, false);
});

test("Saved marker (AC2): with no recorded origin, an account with an unmarked Saved is deferred, not migrated", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] }
  });
  const [result] = await mod.ensureSavedFolders([SHIP.id]);
  assert.equal(result.deferred, "account origin not known");
  assert.deepEqual(calls.foldersCreate, [], "no folder created beside a Saved that may be OceanMail's");
  assert.equal(storage.oceanmailSavedMarkerMigrated, undefined, "the one-time migration is not used up");
  assert.deepEqual(mod.savedFolderNamesByAccount([result]), {});

  // A later start that knows the origin still gets its one migration.
  const [later] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created-legacy" } });
  assert.equal(later.migrated, true);
  assert.deepEqual(calls.foldersCreate, []);
});

test("Saved marker: with no recorded origin and no Saved, OceanMail creates and marks Saved as usual", async () => {
  const { mod, calls, storage } = await savedMarkerFixture();
  const [result] = await mod.ensureSavedFolders([SHIP.id]);
  assert.equal(result.created, true);
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "Saved" }]);
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
});

test("Saved marker (AC2): the migration runs once per account; after it, an unmarked Saved is never adopted", async () => {
  // This account's migration already ran on an earlier start (when it had
  // no Saved); the user has since made their own folder named Saved.
  const { mod, calls, storage } = await savedMarkerFixture({
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] },
    storage: { oceanmailSavedMarkerMigrated: { [SHIP.id]: true } }
  });
  const [result] = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created-legacy" } });
  assert.equal(result.created, true);
  assert.equal(result.name, "OceanMail Saved", "the user's Saved is not adopted");
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "OceanMail Saved" }]);
  assert.equal(SHIP_SAVED_KEY in storage.oceanmailSavedFolderMarkers, false);
});

test("Saved marker: a marked folder the user removed loses its marker and is recreated and marked", async () => {
  const { mod, folders, storage, calls } = await savedMarkerFixture();
  const origins = { accountOrigins: { [SHIP.id]: "created" } };
  await mod.ensureSavedFolders([SHIP.id], origins);
  folders.set(SHIP.id, []);
  const [result] = await mod.ensureSavedFolders([SHIP.id], origins);
  assert.equal(result.created, true);
  assert.equal(result.name, "Saved");
  assert.equal(calls.foldersCreate.length, 2);
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
});

test("Saved marker: markers are per account; one account's marker never marks another's Saved", async () => {
  const { mod, calls } = await savedMarkerFixture({
    accounts: [SHIP, BOB],
    foldersByAccount: {
      [SHIP.id]: [{ name: "Saved", path: "/Saved" }],
      [BOB.id]: [{ name: "Saved", path: "/Saved" }]
    },
    storage: {
      oceanmailSavedFolderMarkers: { [SHIP_SAVED_KEY]: true },
      oceanmailSavedMarkerMigrated: { [SHIP.id]: true }
    }
  });
  const results = await mod.ensureSavedFolders([SHIP.id, BOB.id], {
    accountOrigins: { [SHIP.id]: "reused", [BOB.id]: "reused" }
  });
  assert.deepEqual(results.map((r) => [r.account, r.name, r.created]), [
    ["Ship", "Saved", false],
    ["Bob", "OceanMail Saved", true]
  ]);
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-bob", name: "OceanMail Saved" }]);
  assert.deepEqual(mod.savedFolderNamesByAccount(results), { [SHIP.id]: "Saved", [BOB.id]: "OceanMail Saved" });
});

test("Saved marker: a failed create in one account never loses an earlier account's marker", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({ accounts: [SHIP, BOB] });
  const origins = { accountOrigins: { [SHIP.id]: "reused", [BOB.id]: "reused" } };
  const create = globalThis.browser.folders.create;
  globalThis.browser.folders.create = async (rootFolderId, name) => {
    if (rootFolderId === BOB.rootFolder.id) {
      throw new Error("IMAP server not reachable");
    }
    return create(rootFolderId, name);
  };
  const results = await mod.ensureSavedFolders([SHIP.id, BOB.id], origins);
  assert.equal(results[0].created, true);
  assert.match(results[1].error, /IMAP server not reachable/);
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true }, "Ship's new folder is marked");
  assert.deepEqual(mod.savedFolderNamesByAccount(results), { [SHIP.id]: "Saved" });

  // Next start, with the server back: Ship keeps its folder, Bob gets one.
  globalThis.browser.folders.create = create;
  const again = await mod.ensureSavedFolders([SHIP.id, BOB.id], origins);
  assert.deepEqual(again.map((r) => [r.account, r.name, r.created]), [
    ["Ship", "Saved", false],
    ["Bob", "Saved", true]
  ]);
  assert.deepEqual(calls.foldersCreate.map((c) => c.rootFolderId), ["root-ship", "root-bob"], "no second folder for Ship");
});

test("Saved marker: a created folder the server placed below the root keeps its marker", async () => {
  const { mod, folders, calls } = await savedMarkerFixture();
  const origins = { accountOrigins: { [SHIP.id]: "created" } };
  globalThis.browser.folders.create = async (rootFolderId, name) => {
    calls.foldersCreate.push({ rootFolderId, name });
    const folder = { name, path: `/INBOX/${name}` };
    folders.set(SHIP.id, [folder]);
    return { ...folder };
  };
  const [first] = await mod.ensureSavedFolders([SHIP.id], origins);
  assert.equal(first.path, "/INBOX/Saved");
  const [second] = await mod.ensureSavedFolders([SHIP.id], origins);
  assert.equal(second.created, false);
  assert.equal(second.path, "/INBOX/Saved");
  assert.equal(calls.foldersCreate.length, 1);
});

test("recordAccountOrigins: created, created-legacy or reused on the first marker-aware start, and the first answer stands", async () => {
  const { mod, storage } = await savedMarkerFixture({ accounts: [] });
  const first = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: true },
      { accountId: "b", created: false },
      { accountId: "c", created: false }
    ],
    { priorOceanMailRun: true }
  );
  assert.deepEqual(first, { a: "created", b: "created-legacy", c: "created-legacy" });
  const later = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: false },
      { accountId: "b", created: false },
      { accountId: "c", created: false },
      { accountId: "d", created: true }
    ],
    { priorOceanMailRun: true }
  );
  assert.deepEqual(later, { a: "created", b: "created-legacy", c: "created-legacy", d: "created" });
  assert.deepEqual(storage.oceanmailAccountOrigins, later);
});

test("recordAccountOrigins: without prior-run evidence on the first marker-aware start, created:false is reused", async () => {
  const { mod } = await savedMarkerFixture({ accounts: [] });
  const origins = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: true },
      { accountId: "b", created: false }
    ],
    { priorOceanMailRun: false }
  );
  assert.deepEqual(origins, { a: "created", b: "reused" });
});

test("recordAccountOrigins: once the record exists, a newly seen created:false account is reused, not created-legacy (#97 N1)", async () => {
  const { mod, storage } = await savedMarkerFixture({ accounts: [] });
  storage.oceanmailAccountOrigins = { a: "created" };
  // A later start: OceanMail has run here before, so priorOceanMailRun is
  // true, but the account was the user's own before OceanMail looked for it.
  const origins = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: false },
      { accountId: "e", created: false }
    ],
    { priorOceanMailRun: true }
  );
  assert.deepEqual(origins, { a: "created", e: "reused" });
  assert.deepEqual(storage.oceanmailAccountOrigins, { a: "created", e: "reused" });

  // Also when the prior-run state could not be read on that start: the
  // record alone decides.
  const unknown = await mod.recordAccountOrigins([{ accountId: "f", created: false }], { priorOceanMailRun: null });
  assert.equal(unknown.f, "reused");
});

test("recordAccountOrigins: when prior-run state is unknown, created:false accounts get no origin", async () => {
  const { mod, storage } = await savedMarkerFixture({ accounts: [] });
  const origins = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: true },
      { accountId: "b", created: false }
    ],
    { priorOceanMailRun: null }
  );
  assert.deepEqual(origins, { a: "created" });
  assert.equal(storage.oceanmailAccountOrigins, undefined, "nothing written on a first start with an unknown prior run");
});

test("recordAccountOrigins: a failed first read plus a newly created account never fixes an upgraded account as reused (#28 B1)", async () => {
  const { mod, storage } = await savedMarkerFixture({ accounts: [] });
  // First marker-aware start: the prior-run read failed. Upgraded account
  // "a" is skipped; "b" was just created by OceanMail.
  const first = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: false },
      { accountId: "b", created: true }
    ],
    { priorOceanMailRun: null }
  );
  assert.deepEqual(first, { b: "created" }, "this start still knows b");
  assert.equal(storage.oceanmailAccountOrigins, undefined, "the record is not written yet");

  // Next start, read working: still the first marker-aware start, so the
  // legacy rule decides both.
  const next = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: false },
      { accountId: "b", created: false }
    ],
    { priorOceanMailRun: true }
  );
  assert.deepEqual(next, { a: "created-legacy", b: "created-legacy" });
  assert.deepEqual(storage.oceanmailAccountOrigins, next);
});

test("hadPriorOceanMailRun: false on a new profile; true with an OceanMail Space or a first-run key already present", async () => {
  installBrowserMock();
  const fresh = await freshImport();
  // Let the import's own startup run finish against its mock, then check
  // each case against a new mock of its own.
  await fresh.initializeOceanMail();
  installBrowserMock();
  assert.equal(await fresh.hadPriorOceanMailRun(), false);

  installBrowserMock({ existingSpaceNames: ["oceanmail_station"] });
  assert.equal(await fresh.hadPriorOceanMailRun(), true);

  installBrowserMock({ storage: { oceanmailWelcomeShown: true } });
  assert.equal(await fresh.hadPriorOceanMailRun(), true);
});

test("startup: an upgraded profile migrates the old Saved and passes its name to syncFolders", async () => {
  const { calls, storage } = installBrowserMock({
    existingAccounts: [SHIP, BOB],
    accountCreated: false,
    existingSpaceNames: ["oceanmail_station", "oceanmail_emergency"],
    foldersByAccount: {
      [SHIP.id]: [{ name: "Saved", path: "/Saved" }],
      [BOB.id]: [{ name: "Saved", path: "/Saved" }]
    }
  });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.deepEqual(calls.foldersCreate, [], "the old Saved folders are kept and marked, not duplicated");
  assert.deepEqual(storage.oceanmailAccountOrigins, { [SHIP.id]: "created-legacy", [BOB.id]: "created-legacy" });
  assert.deepEqual(calls.syncFolders, [[SHIP.id, BOB.id]]);
  assert.deepEqual(calls.syncFolderNames, [{ [SHIP.id]: "Saved", [BOB.id]: "Saved" }]);
});

test("startup: if the prior-run check fails, an upgraded profile's old Saved is neither duplicated nor given up", async () => {
  const mock = installBrowserMock({
    existingAccounts: [SHIP, BOB],
    accountCreated: false,
    existingSpaceNames: ["oceanmail_station", "oceanmail_emergency"],
    storage: { oceanmailWelcomeShown: true },
    foldersByAccount: {
      [SHIP.id]: [{ name: "Saved", path: "/Saved" }],
      [BOB.id]: [{ name: "Saved", path: "/Saved" }]
    }
  });
  const query = globalThis.browser.spaces.query;
  let failures = 2; // the first read and its retry
  globalThis.browser.spaces.query = async (...args) => {
    if (failures > 0) {
      failures--;
      throw new Error("spaces not ready");
    }
    return query(...args);
  };
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.deepEqual(mock.calls.foldersCreate, [], "no OceanMail Saved beside the old Saved");
  assert.equal(mock.storage.oceanmailAccountOrigins, undefined, "no account recorded as reused");
  assert.equal(mock.storage.oceanmailSavedMarkerMigrated, undefined, "the migration is not used up");
  assert.deepEqual(mock.calls.syncFolderNames, [{}]);

  // The next start reads the prior-run state and migrates as usual.
  const results = await mod.ensureSavedFolders([SHIP.id, BOB.id], {
    accountOrigins: await mod.recordAccountOrigins(
      [
        { accountId: SHIP.id, created: false },
        { accountId: BOB.id, created: false }
      ],
      { priorOceanMailRun: await mod.hadPriorOceanMailRun() }
    )
  });
  assert.deepEqual(results.map((r) => r.migrated), [true, true]);
  assert.deepEqual(mock.calls.foldersCreate, []);
});

test("startup: if the prior-run check fails twice in a pre-existing account, the next start still leaves the user's Saved alone", async () => {
  const mock = installBrowserMock({
    existingAccounts: [SHIP],
    accountCreated: false,
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] }
  });
  globalThis.browser.runtime.getURL = (path) => `moz-extension://test/${path}`;
  globalThis.browser.tabs = { async create() { return { id: 1 }; } };
  const query = globalThis.browser.spaces.query;
  let failures = 2;
  globalThis.browser.spaces.query = async (...args) => {
    if (failures > 0) {
      failures--;
      throw new Error("spaces not ready");
    }
    return query(...args);
  };
  const first = await freshImport();
  await first.initializeOceanMail();
  assert.deepEqual(mock.calls.spacesCreate, [], "no Spaces created on the failed start");
  assert.equal("oceanmailWelcomeShown" in mock.storage, false, "no first-run key written on the failed start");
  assert.equal(mock.storage.oceanmailAccountOrigins, undefined);
  assert.deepEqual(mock.calls.foldersCreate, []);

  // Next start (a fresh background page), with the check working.
  const second = await freshImport();
  await second.initializeOceanMail();
  assert.deepEqual(mock.storage.oceanmailAccountOrigins, { [SHIP.id]: "reused", [BOB.id]: "reused" });
  assert.deepEqual(mock.calls.foldersCreate, [{ rootFolderId: "root-ship", name: "OceanMail Saved" }]);
  assert.deepEqual(mock.storage.oceanmailSavedFolderMarkers, { [SHIP_OWN_KEY]: true }, "the user's Saved stays unmarked");
  assert.deepEqual(mock.calls.spacesCreate, ["oceanmail_station"], "Spaces created on the next start");
});

test("startup: one failed prior-run read is retried before anything is skipped", async () => {
  const mock = installBrowserMock({ existingAccounts: [SHIP], accountCreated: false });
  const query = globalThis.browser.spaces.query;
  let failures = 1;
  globalThis.browser.spaces.query = async (...args) => {
    if (failures > 0) {
      failures--;
      throw new Error("spaces not ready");
    }
    return query(...args);
  };
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.deepEqual(mock.calls.spacesCreate, ["oceanmail_station"]);
  assert.deepEqual(mock.storage.oceanmailAccountOrigins, { [SHIP.id]: "reused", [BOB.id]: "reused" });
});

// Fails the storage write with the given 1-based numbers, passes the rest.
function failStorageWrites(...numbers) {
  const set = globalThis.browser.storage.local.set;
  let count = 0;
  globalThis.browser.storage.local.set = async (values) => {
    count += 1;
    if (numbers.includes(count)) throw new Error("quota");
    return set(values);
  };
}

test("Saved marker: a failed storage write is reported for that account and the others go on", async () => {
  const { mod, calls } = await savedMarkerFixture({ accounts: [SHIP, BOB] });
  // Write 1 stores Ship's pending path, write 2 its marker.
  failStorageWrites(2);
  const results = await mod.ensureSavedFolders([SHIP.id, BOB.id], {
    accountOrigins: { [SHIP.id]: "created", [BOB.id]: "created" }
  });
  assert.match(results[0].error, /storage write failed: Error: quota/);
  assert.equal(results[1].created, true);
  assert.deepEqual(calls.foldersCreate.map((c) => c.rootFolderId), ["root-ship", "root-bob"]);
  assert.deepEqual(mod.savedFolderNamesByAccount(results), { [BOB.id]: "Saved" });
});

// #222: a marker write that fails after the folder was created.
test("Saved marker: a retry after a failed marker write marks the folder it created, never a second one", async () => {
  for (const origin of ["created", "reused"]) {
    const { mod, calls, storage } = await savedMarkerFixture({ accounts: [SHIP] });
    failStorageWrites(2);
    const first = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: origin } });
    assert.match(first[0].error, /storage write failed/, origin);
    assert.deepEqual(storage.oceanmailSavedFolderPending, { [SHIP.id]: { path: "/Saved" } }, origin);
    const second = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: origin } });
    assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "Saved" }], `${origin}: one folder`);
    assert.equal(second[0].recovered, true);
    assert.equal(second[0].name, "Saved");
    assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
    assert.deepEqual(storage.oceanmailSavedFolderPending, {});
    const third = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: origin } });
    assert.equal(third[0].created, false);
    assert.equal(calls.foldersCreate.length, 1);
  }
});

test("Saved marker: beside a user's Saved, a retry marks OceanMail Saved and leaves the user's folder alone", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({
    accounts: [SHIP],
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] }
  });
  failStorageWrites(2);
  await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "reused" } });
  const second = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "reused" } });
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "OceanMail Saved" }]);
  assert.equal(second[0].name, "OceanMail Saved");
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_OWN_KEY]: true });
});

test("Saved marker: if the pending write fails, nothing is created on that start", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({ accounts: [SHIP, BOB] });
  failStorageWrites(1);
  const results = await mod.ensureSavedFolders([SHIP.id, BOB.id], {
    accountOrigins: { [SHIP.id]: "created", [BOB.id]: "created" }
  });
  assert.match(results[0].error, /quota/);
  assert.equal(results[1].created, true);
  assert.deepEqual(calls.foldersCreate.map((c) => c.rootFolderId), ["root-bob"]);
  const retry = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.equal(retry[0].created, true);
  assert.equal(Object.keys(storage.oceanmailSavedFolderPending).length, 0);
});

test("Saved marker: a pending path whose create failed is dropped and the folder is created", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({
    accounts: [SHIP],
    storage: { oceanmailSavedFolderPending: { [SHIP.id]: { path: "/Saved" } } }
  });
  const results = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.equal(results[0].created, true);
  assert.equal(results[0].recovered, undefined);
  assert.equal(calls.foldersCreate.length, 1);
  assert.deepEqual(storage.oceanmailSavedFolderPending, {});
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
});

// #244: the server puts the new folder below the root (`INBOX.` namespace).
const SHIP_INBOX_KEY = JSON.stringify([SHIP.id, "/INBOX/Saved"]);

test("Saved marker: a folder created below the root is recovered after a failed marker write", async () => {
  const { mod, calls, storage } = await savedMarkerFixture({ accounts: [SHIP], createPrefix: "/INBOX" });
  // Write 1 stores the path asked for, write 2 the path returned, write 3 the marker.
  failStorageWrites(3);
  const first = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.match(first[0].error, /storage write failed/);
  assert.deepEqual(storage.oceanmailSavedFolderPending, { [SHIP.id]: { path: "/INBOX/Saved", returned: true } });
  const second = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "Saved" }], "one folder");
  assert.equal(second[0].recovered, true);
  assert.equal(second[0].path, "/INBOX/Saved");
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_INBOX_KEY]: true });
  assert.deepEqual(storage.oceanmailSavedFolderPending, {});
});

test("Saved marker: a folder created below the root is marked on the first start when writes pass", async () => {
  const { mod, storage } = await savedMarkerFixture({ accounts: [SHIP], createPrefix: "/INBOX" });
  const results = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.equal(results[0].path, "/INBOX/Saved");
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_INBOX_KEY]: true });
  assert.deepEqual(storage.oceanmailSavedFolderPending, {});
});

test("Saved marker: a pending path asked for at the root never adopts a user's nested Saved", async () => {
  // The create failed, or its returned path was never written: only the
  // root path is on record, and a user's own /Archive/Saved is not OceanMail's.
  const { mod, calls, storage } = await savedMarkerFixture({
    accounts: [SHIP],
    foldersByAccount: { [SHIP.id]: [{ name: "Archive", path: "/Archive" }, { name: "Saved", path: "/Archive/Saved" }] },
    storage: { oceanmailSavedFolderPending: { [SHIP.id]: { path: "/Archive/Saved" } } }
  });
  const results = await mod.ensureSavedFolders([SHIP.id], { accountOrigins: { [SHIP.id]: "created" } });
  assert.equal(results[0].recovered, undefined);
  assert.equal(results[0].path, "/Saved");
  assert.equal(calls.foldersCreate.length, 1);
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_SAVED_KEY]: true });
});

test("startup: in accounts that existed before OceanMail first ran, a user's Saved is left alone", async () => {
  const { calls, storage } = installBrowserMock({
    existingAccounts: [SHIP],
    accountCreated: false,
    foldersByAccount: { [SHIP.id]: [{ name: "Saved", path: "/Saved" }] }
  });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.deepEqual(calls.foldersCreate, [{ rootFolderId: "root-ship", name: "OceanMail Saved" }]);
  assert.equal(storage.oceanmailAccountOrigins[SHIP.id], "reused");
  assert.deepEqual(storage.oceanmailSavedFolderMarkers, { [SHIP_OWN_KEY]: true });
  assert.deepEqual(calls.syncFolderNames, [{ [SHIP.id]: "OceanMail Saved" }]);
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
  assert.equal("oceanmailThemeDefaultApplied" in theme.store, false, "nothing remembered for the theme");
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

test("#264: a failed title update is retried on the next refresh, and the badge it skipped is set then", async () => {
  const state = installEstimateMock({ identityAccountId: "acct-ship@station.test", body: "Hello" });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const setTitle = globalThis.browser.composeAction.setTitle;
  let failNext = true;
  globalThis.browser.composeAction.setTitle = async (arg) => {
    if (failNext) {
      failNext = false;
      throw new Error("injected title failure");
    }
    return setTitle(arg);
  };
  const quiet = console.error;
  console.error = () => {};
  try {
    await state.listeners.stateChanged({ id: 7 });
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    console.error = quiet;
  }
  assert.equal(state.titles.length, 0, "the injected failure set no title");
  assert.equal(state.badges.length, 0, "the badge after the failed title was skipped");
  const icons = state.icons.length;

  // Same compose state: the next refresh retries the title and sets the badge.
  await state.listeners.stateChanged({ id: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(state.titles.at(-1).title, /^Mark Important\nSize estimate/);
  assert.match(state.badges.at(-1).text, /^≈\d+B$/);
  assert.equal(state.icons.length, icons, "the icon that was set is not set again");

  // Nothing changed after that: no more toolbar calls.
  const counts = [state.icons.length, state.titles.length, state.badges.length];
  await state.listeners.stateChanged({ id: 7 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([state.icons.length, state.titles.length, state.badges.length], counts);
});

test("#263: an HTML compose counts its HTML part, and more markup with the same text raises the badge", async () => {
  const state = installEstimateMock({ identityAccountId: "acct-ship@station.test", body: "Hello" });
  state.details.isPlainText = false;
  state.details.body = "<p>Hello</p>";
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const badge = async () => {
    await state.listeners.stateChanged({ id: 7 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return Number(state.badges.at(-1).text.slice(1, -1));
  };
  const before = await badge();
  state.details.body = "<p><b>Hello</b></p>";
  assert.equal(await badge() - before, 7, "the plain text is the same; only the markup grew");
  // Switched to plain text: the HTML part is no longer counted.
  state.details.isPlainText = true;
  assert.ok(await badge() < before);
});

test("#278: changing the delivery format of an HTML compose changes the badge", async () => {
  const state = installEstimateMock({ identityAccountId: "acct-ship@station.test", body: "Hello" });
  state.details.isPlainText = false;
  state.details.body = "<p>Hello</p>";
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const badge = async (format) => {
    state.details.deliveryFormat = format;
    await state.listeners.stateChanged({ id: 7 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return Number(state.badges.at(-1).text.slice(1, -1));
  };
  const both = await badge("both");
  assert.equal(await badge("auto"), both);
  const plain = await badge("plaintext");
  const html = await badge("html");
  assert.ok(plain < both && html < both, `plaintext ${plain}, html ${html}, both ${both}`);
  assert.equal(html - plain, "<p>Hello</p>".length - "Hello".length);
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

// #233 (from #13): Important is display metadata. Marking a message
// Important changes the button's icon and title, never its size estimate.
test("Compose estimate: Important does not change the byte estimate", async () => {
  const state = installEstimateMock({
    identityAccountId: "acct-ship@station.test",
    body: "Bientôt ⛵",
    attachments: [{ name: "chart.grb", size: 4000 }]
  });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const sizeLine = () => state.titles.at(-1).title.split("\n").slice(1).join("\n");
  const read = async (priority) => {
    state.details.priority = priority;
    await state.listeners.stateChanged({ id: 7 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { badge: state.badges.at(-1).text, size: sizeLine(), title: state.titles.at(-1).title };
  };
  const ordinary = await read("normal");
  assert.match(ordinary.size, /^Size estimate: /);
  for (const priority of ["high", "highest"]) {
    const important = await read(priority);
    assert.match(important.title, /^Important \(click to unmark\)\n/, priority);
    assert.equal(important.badge, ordinary.badge, priority);
    assert.equal(important.size, ordinary.size, priority);
  }
});

// #31: the 2 s timer and the compose events can refresh one tab at once. An
// older read that finishes last must not put back its stale badge or title.
async function untilTrue(check, what) {
  for (let i = 0; i < 50; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail(`timed out waiting: ${what}`);
}

test("Compose estimate (#31): an older refresh that finishes last does not overwrite a newer estimate", async () => {
  const state = installEstimateMock({ identityAccountId: "acct-ship@station.test", body: "Hello" });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  // The first refresh still sees a large attachment and its read is slow;
  // the attachment is then removed, and a second refresh reads none.
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let listCalls = 0;
  globalThis.browser.compose.listAttachments = async () => {
    listCalls += 1;
    if (listCalls === 1) {
      await firstGate;
      return [{ name: "chart.png", size: 50_000 }];
    }
    return [];
  };

  state.listeners.stateChanged({ id: 7 });
  await untilTrue(() => listCalls === 1, "the first refresh is reading attachments");
  state.listeners.stateChanged({ id: 7 });
  await untilTrue(() => state.badges.length > 0, "the second refresh set its badge");
  const newBadge = state.badges.at(-1);
  const newTitle = state.titles.at(-1);
  assert.match(newBadge.text, /^≈\d+B$/, "the newer estimate has no attachment");
  const toolbarCalls = state.badges.length + state.titles.length + state.icons.length;

  releaseFirst();
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(state.badges.at(-1), newBadge, "the stale badge is dropped");
  assert.deepEqual(state.titles.at(-1), newTitle, "the stale tooltip is dropped");
  assert.equal(state.badges.length + state.titles.length + state.icons.length, toolbarCalls,
    "the stale refresh makes no toolbar call at all");
});

test("Compose estimate (#31): toolbar updates for one tab run one at a time", async () => {
  const state = installEstimateMock({ identityAccountId: "acct-ship@station.test", body: "Hello" });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  // A slow setTitle: a second refresh must not start its toolbar calls
  // until the first update's calls have finished.
  let inFlight = 0;
  let overlapped = false;
  let releaseTitle;
  let titleGate = new Promise((resolve) => { releaseTitle = resolve; });
  globalThis.browser.composeAction.setTitle = async (arg) => {
    inFlight += 1;
    if (inFlight > 1) overlapped = true;
    await titleGate;
    state.titles.push(arg);
    inFlight -= 1;
  };
  const setBadgeText = globalThis.browser.composeAction.setBadgeText;
  globalThis.browser.composeAction.setBadgeText = async (arg) => {
    if (inFlight > 0) overlapped = true;
    return setBadgeText(arg);
  };

  state.listeners.stateChanged({ id: 7 });
  await untilTrue(() => inFlight === 1, "the first update is in setTitle");
  state.details.plainTextBody += " and more";
  state.listeners.stateChanged({ id: 7 });
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(overlapped, false, "the second update waits for the first");

  releaseTitle();
  titleGate = Promise.resolve();
  await untilTrue(() => state.titles.length === 2 && inFlight === 0, "both updates finished");
  assert.equal(overlapped, false);
  assert.match(state.titles.at(-1).title, /^Mark Important\n/);
});

// One To recipient (#101, owner decision D1): for an OceanMail account a send
// with several To recipients keeps the first in To, moves the rest to Cc,
// is stopped, and opens a window that says so. Cc and Bcc have no limit.
test("one To: one or no To recipient changes nothing", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { limitToOneRecipient } = await freshImport();
  assert.equal(limitToOneRecipient({ to: ["a@station.test"], cc: ["c@x.test"] }), null);
  assert.equal(limitToOneRecipient({ to: [], cc: ["c@x.test"] }), null);
  assert.equal(limitToOneRecipient({}), null);
  assert.equal(limitToOneRecipient({ to: ['"Doe, Jane" <jane@station.test>'] }), null);
  assert.equal(limitToOneRecipient({ to: [{ id: "c1", type: "contact" }] }), null);
});

test("one To: a second To address moves to the end of Cc", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { limitToOneRecipient } = await freshImport();
  assert.deepEqual(limitToOneRecipient({ to: ["a@station.test", "B <b@station.test>"], cc: ["c@x.test"] }), {
    to: ["a@station.test"],
    cc: ["c@x.test", "B <b@station.test>"],
    moved: ["B <b@station.test>"],
    dropped: []
  });
});

test("one To: many To addresses keep their order in Cc; one already in Cc or To is not added twice", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { limitToOneRecipient } = await freshImport();
  const result = limitToOneRecipient({
    to: ["a@s.test", "b@s.test", "C <c@S.TEST>", "d@s.test", "e@s.test", "A <a@s.Test>"],
    cc: ["c@s.test", "f@s.test"]
  });
  assert.deepEqual(result.to, ["a@s.test"]);
  assert.deepEqual(result.cc, ["c@s.test", "f@s.test", "b@s.test", "d@s.test", "e@s.test"]);
  // #326: only what really went to Cc is "moved"; the two already there are "dropped".
  assert.deepEqual(result.moved, ["b@s.test", "d@s.test", "e@s.test"]);
  assert.deepEqual(result.dropped, ["C <c@S.TEST>", "A <a@s.Test>"]);
  assert.ok(!("bcc" in result), "Bcc is not part of the result");
});

test("#326: addresses that differ only in the local part's case are two recipients", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { limitToOneRecipient, recipientKey } = await freshImport();
  assert.notEqual(recipientKey("A@x.test"), recipientKey("a@x.test"));
  assert.equal(recipientKey("Ann <Ann@X.Test>"), "Ann@x.test");
  assert.equal(recipientKey("Ann@x.TEST"), recipientKey("Ann <Ann@X.test>"));
  assert.equal(recipientKey("no-at-sign"), "no-at-sign");
  assert.equal(recipientKey('"a@b" <Q@R.test>'), "Q@r.test");
  assert.deepEqual(limitToOneRecipient({ to: ["A@x.test", "a@x.test"] }), {
    to: ["A@x.test"],
    cc: ["a@x.test"],
    moved: ["a@x.test"],
    dropped: []
  });
});

test("#326: an exact duplicate in To is left out and not listed as moved", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { limitToOneRecipient } = await freshImport();
  assert.deepEqual(limitToOneRecipient({ to: ["a@x.test", "a@X.test"] }), {
    to: ["a@x.test"],
    cc: [],
    moved: [],
    dropped: ["a@X.test"]
  });
});

test("one To: a string with several addresses counts each; a quoted comma does not split", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { limitToOneRecipient, splitRecipientString } = await freshImport();
  assert.deepEqual(splitRecipientString('"Doe, Jane" <jane@s.test>, b@s.test ,, "x \\" , y" <x@s.test>'), [
    '"Doe, Jane" <jane@s.test>',
    "b@s.test",
    '"x \\" , y" <x@s.test>'
  ]);
  assert.deepEqual(limitToOneRecipient({ to: "a@s.test, b@s.test", cc: "c@s.test" }), {
    to: ["a@s.test"],
    cc: ["c@s.test", "b@s.test"],
    moved: ["b@s.test"],
    dropped: []
  });
});

test("one To: a mailing list is never the one To recipient", async () => {
  installBrowserMock({ existingAccounts: [] });
  const { limitToOneRecipient } = await freshImport();
  const list = { id: "l1", type: "mailingList" };
  const contact = { id: "c1", type: "contact" };
  assert.deepEqual(limitToOneRecipient({ to: [list, contact] }), { to: [contact], cc: [list], moved: [list], dropped: [] });
  assert.deepEqual(limitToOneRecipient({ to: [list] }), { to: [], cc: [list], moved: [list], dropped: [] });
});

function installOneToMock({ identityAccountId = "acct-ship@station.test", setFails = false } = {}) {
  installBrowserMock({ existingAccounts: [] });
  const state = { set: [], windows: [], beforeSend: null };
  globalThis.browser.compose.setComposeDetails = async (tabId, details) => {
    if (setFails) throw new Error("tab gone");
    state.set.push({ tabId, ...details });
  };
  globalThis.browser.compose.onBeforeSend = { addListener(fn) { state.beforeSend = fn; } };
  globalThis.browser.identities = { async get(id) { return { id, accountId: identityAccountId }; } };
  globalThis.browser.windows = { async create(arg) { state.windows.push(arg); return { id: 3 }; } };
  globalThis.browser.runtime.getURL = (path) => `moz-extension://oceanmail/${path}`;
  return state;
}

function noticeParams(window) {
  const url = new URL(window.url);
  assert.equal(url.pathname, "/compose-notice/one-to.html");
  return url.searchParams;
}

test("one To: sending from an OceanMail account with two To moves one to Cc, stops the send and explains", async () => {
  const state = installOneToMock();
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.equal(state.beforeSend, mod.enforceOneToRecipient, "registered on compose.onBeforeSend");

  const result = await state.beforeSend(
    { id: 7 },
    { identityId: "id-1", to: ["a@station.test", "b@station.test"], cc: [], bcc: ["hidden@station.test"] }
  );
  assert.deepEqual(result, { cancel: true });
  assert.deepEqual(state.set, [{ tabId: 7, to: ["a@station.test"], cc: ["b@station.test"] }]);
  assert.ok(!("bcc" in state.set[0]), "Bcc is not changed");
  assert.equal(state.windows.length, 1);
  assert.equal(state.windows[0].type, "popup");
  const params = noticeParams(state.windows[0]);
  assert.deepEqual(params.getAll("moved"), ["b@station.test"]);
  assert.equal(params.get("result"), null);
});

test("one To: many To addresses all move to Cc and the notice lists each", async () => {
  const state = installOneToMock();
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const to = ["a@s.test", "b@s.test", "c@s.test", "d@s.test", "e@s.test"];
  const result = await state.beforeSend({ id: 7 }, { identityId: "id-1", to, cc: ["x@s.test"], bcc: [] });
  assert.deepEqual(result, { cancel: true });
  assert.deepEqual(state.set, [{ tabId: 7, to: ["a@s.test"], cc: ["x@s.test", "b@s.test", "c@s.test", "d@s.test", "e@s.test"] }]);
  assert.deepEqual(noticeParams(state.windows[0]).getAll("moved"), ["b@s.test", "c@s.test", "d@s.test", "e@s.test"]);
});

test("#326: when every To entry is a mailing list, the notice is told To is empty", async () => {
  const state = installOneToMock();
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const lists = [{ id: "l1", type: "mailingList" }, { id: "l2", type: "mailingList" }];
  const result = await state.beforeSend({ id: 7 }, { identityId: "id-1", to: lists, cc: [] });
  assert.deepEqual(result, { cancel: true });
  assert.deepEqual(state.set, [{ tabId: 7, to: [], cc: lists }]);
  const params = noticeParams(state.windows[0]);
  assert.equal(params.get("to"), "empty");
  assert.deepEqual(params.getAll("moved"), ["a mailing list", "a mailing list"]);
});

test("#326: a duplicate left out goes to the notice as dropped, not moved", async () => {
  const state = installOneToMock();
  const mod = await freshImport();
  await mod.initializeOceanMail();
  await state.beforeSend({ id: 7 }, { identityId: "id-1", to: ["a@s.test", "b@s.test", "b@S.test"], cc: [] });
  const params = noticeParams(state.windows[0]);
  assert.deepEqual(params.getAll("moved"), ["b@s.test"]);
  assert.deepEqual(params.getAll("dropped"), ["b@S.test"]);
  assert.equal(params.get("to"), null);
});

test("one To: one To recipient with any Cc and Bcc sends unchanged", async () => {
  const state = installOneToMock();
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const many = Array.from({ length: 30 }, (_, i) => `r${i}@s.test`);
  const result = await state.beforeSend({ id: 7 }, { identityId: "id-1", to: ["a@s.test"], cc: many, bcc: many });
  assert.equal(result, undefined);
  assert.deepEqual(state.set, []);
  assert.deepEqual(state.windows, []);
});

test("one To: another account's compose is left alone, however many To", async () => {
  const state = installOneToMock({ identityAccountId: "acct-gmail" });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const result = await state.beforeSend({ id: 7 }, { identityId: "id-1", to: ["a@x.test", "b@x.test", "c@x.test"] });
  assert.equal(result, undefined);
  assert.deepEqual(state.set, []);
  assert.deepEqual(state.windows, []);
});

test("one To: if the recipients cannot be moved, the send is still stopped and the notice says so", async () => {
  const state = installOneToMock({ setFails: true });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const quiet = console.error;
  console.error = () => {};
  let result;
  try {
    result = await state.beforeSend({ id: 7 }, { identityId: "id-1", to: ["a@s.test", "b@s.test"] });
  } finally {
    console.error = quiet;
  }
  assert.deepEqual(result, { cancel: true });
  const params = noticeParams(state.windows[0]);
  assert.equal(params.get("result"), "not-moved");
  assert.deepEqual(params.getAll("moved"), ["b@s.test"]);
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

// DT-14 (UI-57): notifyNotice() is the one path for OceanMail notices, and
// none of them reaches browser.notifications. Desktop shows no Emergency
// notice (#340).
test("notifyNotice: an ordinary arrival raises no system notification", async () => {
  installBrowserMock({ existingAccounts: [] });
  const created = [];
  globalThis.browser.notifications = { async create(id, options) { created.push({ id, options }); return id; } };
  const { notifyNotice } = await freshImport();
  const result = await notifyNotice({ kind: "arrival", title: "New mail", message: "From Alice" });
  assert.deepEqual(result, { kept: true });
  assert.deepEqual(created, []);
});

test("notifyNotice: a notice that calls itself Emergency raises no system notification (#340)", async () => {
  installBrowserMock({ existingAccounts: [] });
  const created = [];
  globalThis.browser.notifications = { async create(id, options) { created.push({ id, options }); return id; } };
  const { notifyNotice } = await freshImport();
  const result = await notifyNotice({ kind: "emergency", title: "Emergency from Windward", message: "Man overboard" });
  assert.deepEqual(result, { kept: true });
  assert.deepEqual(created, []);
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
  assert.deepEqual(on, { kept: true });
});

test("manifest no longer asks for the notifications permission, which only Emergency used (#340)", async () => {
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(new URL("./manifest.json", import.meta.url), "utf8"));
  assert.ok(!manifest.permissions.includes("notifications"));
  assert.doesNotMatch(manifest.description, /emergency/i);
});

test("both OceanMail profiles turn off Thunderbird's new-mail alert and sound", async () => {
  const { readFile } = await import("node:fs/promises");
  // dev-launch.sh copies this same file (#255, pinned in oceanmail-user.test.js).
  for (const file of ["../packaging/common/oceanmail-user.js"]) {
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

// SHIP and BOB are declared with the Saved marker tests above (#97).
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

// A few of Thunderbird's own columns, as `getDefaultColumns()` gives them.
const DEFAULT_COLUMNS = [
  { id: "subjectCol", ordinal: 5 },
  { id: "dateCol", ordinal: 13 },
  { id: "priorityCol", ordinal: 16, hidden: true },
  { id: "sizeCol", ordinal: 18, hidden: true },
  { id: "oceanmailStatus", ordinal: 23, hidden: true } // as registered
];

function folderWithColumns(name, { isServer = false, flags = 0, columnStates = {} } = {}) {
  const properties = { columnStates: JSON.stringify(columnStates) };
  return {
    name,
    isServer,
    getFlag: (flag) => (flags & flag) !== 0,
    msgDatabase: { dBFolderInfo: {
      getCharProperty: (key) => properties[key] || "",
      setCharProperty: (key, value) => { properties[key] = value; }
    } },
    get columnStates() { return JSON.parse(properties.columnStates); },
    set columnStates(states) { properties.columnStates = JSON.stringify(states); }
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
    incomingServer: { key: serverKey, username: key, prettyName: email, rootFolder: folders.root },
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

  const columns = { added: [], removed: [], refreshed: [], defs: {} };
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
      addCustomColumn: (id, def) => { columns.added.push(id); columns.defs[id] = def; },
      refreshCustomColumn: (id) => columns.refreshed.push(id),
      removeCustomColumn: (id) => columns.removed.push(id),
      getDefaultColumns: () => DEFAULT_COLUMNS.map((c) => ({ ...c }))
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

  // Ship's Saved carries OceanMail's marker, so background.js names it (#97).
  const savedFolderNames = { [ship.account.key]: "Saved" };
  const result = await api.syncFolders([ship.account.key], savedFolderNames);
  assert.equal(result.docErrors.length, 0, result.docErrors.join("\n"));
  assert.equal(result.accountCount, 1);
  assert.equal(result.rowsInserted, 1);
  // A second pass is idempotent.
  assert.equal((await api.syncFolders([ship.account.key], savedFolderNames)).rowsInserted, 0);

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

test("Experiment columns: a folder with no saved layout keeps Thunderbird's default columns (#365)", async () => {
  const { api, ship } = loadMailFoldersExperiment();
  await api.syncFolders([ship.account.key]);
  const inbox = ship.folders.inbox.columnStates;
  assert.equal(inbox.subjectCol.visible, true, "the subject is shown");
  assert.equal(inbox.dateCol.visible, true, "the date is shown");
  assert.equal(inbox.sizeCol.visible, false, "a column hidden by default stays hidden");
  assert.equal(inbox.priorityCol.visible, true, "the priority is shown");
  assert.equal(inbox.priorityCol.ordinal, 16, "in Thunderbird's own place");
  assert.equal("oceanmailStatus" in inbox, false, "no status column in the Inbox");
});

test("Experiment columns: a layout damaged before #365 is repaired", async () => {
  const { api, ship } = loadMailFoldersExperiment();
  ship.folders.sent.columnStates = {
    oceanmailStatus: { visible: true, ordinal: 90 }, priorityCol: { visible: true, ordinal: 90 }
  };
  await api.syncFolders([ship.account.key]);
  const sent = ship.folders.sent.columnStates;
  for (const id of ["subjectCol", "dateCol", "priorityCol", "oceanmailStatus"]) {
    assert.equal(sent[id].visible, true, `${id} is shown`);
  }
});

test("Experiment columns: a column the user hides stays hidden, also after a restart (#365)", async () => {
  const { api, experiment, ship } = loadMailFoldersExperiment();
  await api.syncFolders([ship.account.key]);
  for (const [name, id] of [["inbox", "priorityCol"], ["sent", "oceanmailStatus"]]) {
    const states = ship.folders[name].columnStates;
    states[id].visible = false;
    ship.folders[name].columnStates = states;
  }
  await api.syncFolders([ship.account.key]);
  assert.equal(ship.folders.inbox.columnStates.priorityCol.visible, false);
  assert.equal(ship.folders.sent.columnStates.oceanmailStatus.visible, false);

  experiment.onShutdown(false);
  assert.equal("oceanmailStatus" in ship.folders.sent.columnStates, false, "no entry is left behind");
  await api.syncFolders([ship.account.key]);
  assert.notEqual(ship.folders.sent.columnStates.oceanmailStatus?.visible, true, "still hidden");
});

test("Experiment columns: the status column comes back when OceanMail is enabled again", async () => {
  const { api, experiment, ship } = loadMailFoldersExperiment();
  await api.syncFolders([ship.account.key]);
  experiment.onShutdown(false);
  await api.syncFolders([ship.account.key]);
  assert.equal(ship.folders.sent.columnStates.oceanmailStatus.visible, true);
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

// #247 (from #13): the native Sent column reads only the map it was given,
// only for the given accounts, and nothing survives a shutdown.
test("Experiment Sent column: only the given account's own status, and nothing after shutdown", async () => {
  const { api, experiment, ship, gmail, columns } = loadMailFoldersExperiment();
  const header = (account, messageId) => ({
    messageId,
    folder: Object.assign(Object.create(account.folders.sent), { server: { key: account.account.incomingServer.key } })
  });
  const status = {
    ship: { "m1@ship.test": "Queued at Station" },
    // Status listed under a login that is not an OceanMail account here.
    someone: { "m2@gmail.example": "Left local queue — downstream unconfirmed" }
  };
  await api.syncFolders([ship.account.key], {}, status);
  const text = (h) => columns.defs.oceanmailStatus.textCallback(h);
  assert.equal(text(header(ship, "<m1@ship.test>")), "Queued at Station");
  assert.equal(text(header(ship, "m2@gmail.example")), "Not reported by the Station", "another login's rows are never used");
  assert.equal(text(header(gmail, "m2@gmail.example")), "", "an unrelated account's Sent stays blank");
  // A later sync without a status map drops the old one: no older read is kept.
  await api.syncFolders([ship.account.key], {});
  assert.equal(text(header(ship, "m1@ship.test")), "Status unavailable — no Station message correlation");

  await api.syncFolders([ship.account.key], {}, status);
  const heldCallback = columns.defs.oceanmailStatus.textCallback;
  experiment.onShutdown(false); // disable, reload or uninstall
  assert.deepEqual(columns.removed, ["oceanmailStatus"]);
  // A callback Thunderbird still holds after disable/reload/uninstall shows nothing.
  assert.equal(heldCallback(header(ship, "m1@ship.test")), "");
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

// Desktop #221: the native Sent column's per-account Station reads.
const sentRead = (accountId, messageId) => ({
  account_id: accountId,
  messages: [{
    observation_id: "obs-1",
    message_id: messageId,
    strongest_recorded_step: "left_postfix_queue",
    currently_present_in_postfix: false
  }]
});

test("refreshSentColumnStatus reads each OceanMail login and passes the result to the folder sync", async () => {
  const { calls } = installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.deepEqual(calls.syncSentStatus, [{}], "nothing is shown before a read");
  const asked = [];
  const client = {
    async accountSent(login) {
      asked.push(login);
      if (login === "bob") throw Object.assign(new Error("refused"), { code: "forbidden" });
      return sentRead(login, "<m1@ship.test>");
    }
  };
  const next = await mod.refreshSentColumnStatus({ getClient: async () => client });
  assert.deepEqual(asked, ["ship", "bob"]);
  assert.deepEqual(next, { ship: { "m1@ship.test": "Left local queue — downstream unconfirmed" } },
    "a refused read leaves that account out, so its column says unavailable");
  await mod.syncMailFolders();
  assert.deepEqual(calls.syncSentStatus.at(-1), next);
});

test("refreshSentColumnStatus drops everything without a paired client, and never keeps an older read", async () => {
  const { calls } = installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const client = { accountSent: async (login) => sentRead(login, "m@x.test") };
  assert.equal(Object.keys(await mod.refreshSentColumnStatus({ getClient: async () => client })).length, 2);
  assert.deepEqual(await mod.refreshSentColumnStatus({ getClient: async () => null }), {});
  assert.deepEqual(
    await mod.refreshSentColumnStatus({ getClient: async () => { throw new Error("no pairing"); } }),
    {}
  );
  await mod.syncMailFolders();
  assert.deepEqual(calls.syncSentStatus.at(-1), {});
});

test("refreshSentColumnStatus ignores a read that names another account", async () => {
  installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  const client = { accountSent: async () => sentRead("someone-else", "m@x.test") };
  assert.deepEqual(await mod.refreshSentColumnStatus({ getClient: async () => client }), {});
});

test("refreshSentColumnStatus asks nothing before the accounts exist", async () => {
  installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const mod = await freshImport();
  let asked = false;
  const next = await mod.refreshSentColumnStatus({
    getClient: async () => { asked = true; return null; }
  });
  assert.deepEqual(next, {});
  assert.equal(asked, false);
  await mod.initializeOceanMail();
});

// #237: the column's first read at start, on a pairing change, and only
// the newest of two overlapping reads.
async function settle(check, what) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail(`timed out waiting: ${what}`);
}

const shipClient = (messageId) => ({
  accountSent: async (login) => sentRead(login, messageId)
});

test("Sent column (#237): the first Station read runs at start and reaches a folder sync", async () => {
  const { calls } = installBrowserMock({ existingAccounts: [SHIP, BOB] });
  // Hold startup until the test has chosen the client.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const query = globalThis.browser.spaces.query;
  globalThis.browser.spaces.query = async (...args) => { await gate; return query(...args); };
  const mod = await freshImport();
  mod.sentColumnDeps.getClient = async () => shipClient("start@ship.test");
  release();
  await mod.initializeOceanMail();
  await settle(() => calls.syncSentStatus.some((s) => s?.ship), "a sync with the first read");
  assert.deepEqual(calls.syncSentStatus.at(-1).ship, { "start@ship.test": "Left local queue — downstream unconfirmed" });
});

test("Sent column (#237): an unchanged read does not run an extra folder sync", async () => {
  const { calls } = installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  await settle(() => calls.syncFolders.length >= 1, "startup sync");
  const before = calls.syncFolders.length;
  assert.deepEqual(await mod.refreshSentColumnAndSync({ getClient: async () => null }), {});
  assert.equal(calls.syncFolders.length, before);
});

test("Sent column (#237): a pairing change in local storage reads the Station again at once", async () => {
  const { calls } = installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const listeners = [];
  globalThis.browser.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  const mod = await freshImport();
  await mod.initializeOceanMail();
  assert.equal(listeners.length, 1);
  let reads = 0;
  mod.sentColumnDeps.getClient = async () => { reads += 1; return shipClient("paired@ship.test"); };
  listeners[0]({ oceanmailWelcomeShown: { newValue: true } }, "local");
  listeners[0]({ oceanmailStationPairing: { newValue: {} } }, "sync");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reads, 0, "other keys and other areas are ignored");
  listeners[0]({ oceanmailStationPairing: { newValue: {} } }, "local");
  await settle(() => calls.syncSentStatus.at(-1)?.ship, "a sync after the pairing change");
  assert.equal(reads, 1);
  // Forgetting the pairing clears the column at once too.
  mod.sentColumnDeps.getClient = async () => null;
  listeners[0]({ oceanmailStationPairing: { oldValue: {} } }, "local");
  await settle(() => Object.keys(calls.syncSentStatus.at(-1) || { x: 1 }).length === 0, "a sync with no status");
});

test("Sent column (#237): an older read that finishes last is dropped", async () => {
  const { calls } = installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  let finishOld;
  const oldClient = {
    accountSent: (login) => new Promise((resolve) => { finishOld = () => resolve(sentRead(login, "old@ship.test")); })
  };
  const older = mod.refreshSentColumnStatus({ getClient: async () => oldClient });
  await settle(() => typeof finishOld === "function", "the old read to start");
  const newer = await mod.refreshSentColumnStatus({ getClient: async () => shipClient("new@ship.test") });
  assert.ok(newer.ship["new@ship.test"]);
  // The old read's remaining account reads finish now.
  const finishAll = () => { if (finishOld) { const f = finishOld; finishOld = null; f(); } };
  const timer = setInterval(finishAll, 0);
  try {
    assert.equal(await older, null);
  } finally {
    clearInterval(timer);
  }
  await mod.syncMailFolders();
  assert.deepEqual(calls.syncSentStatus.at(-1), newer, "the newer read stands");
});

// #250: the background's log line for the Sent column carries the login
// and the reason code only.
test("Sent column (#250): a failed read is logged once with login and code, and recovery once", async () => {
  installBrowserMock({ existingAccounts: [SHIP, BOB] });
  const mod = await freshImport();
  await mod.initializeOceanMail();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const warns = [];
  const infos = [];
  const { warn, info } = console;
  console.warn = (...args) => warns.push(args.join(" "));
  console.info = (...args) => infos.push(args.join(" "));
  try {
    const secretish = Object.assign(new Error("token abc123 at https://10.0.0.1 <m@x.test>"), { code: "forbidden" });
    const failing = { accountSent: async () => { throw secretish; } };
    await mod.refreshSentColumnStatus({ getClient: async () => failing });
    await mod.refreshSentColumnStatus({ getClient: async () => failing });
    // The start read (no pairing here) may log "no_client" first; only the
    // forbidden lines are this test's.
    assert.deepEqual(warns.filter((line) => !line.endsWith(": no_client")), [
      "[OceanMail] Sent column: no Station status for ship: forbidden",
      "[OceanMail] Sent column: no Station status for bob: forbidden"
    ]);
    for (const line of warns) assert.doesNotMatch(line, /abc123|10\.0\.0\.1|m@x\.test/);
    await mod.refreshSentColumnStatus({ getClient: async () => shipClient("m@ship.test") });
    assert.deepEqual(infos, [
      "[OceanMail] Sent column: Station status for ship again (was forbidden)",
      "[OceanMail] Sent column: Station status for bob again (was forbidden)"
    ]);
  } finally {
    console.warn = warn;
    console.info = info;
  }
});
