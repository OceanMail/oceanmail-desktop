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
function installBrowserMock({
  existingAccounts = [],
  foldersByAccount = {},
  storage = {},
  accountCreated = true,
  existingSpaceNames = []
} = {}) {
  const calls = {
    spacesQuery: 0,
    spacesCreate: [],
    spacesRemove: [],
    ensureAccount: [],
    foldersQuery: [],
    foldersCreate: [],
    syncFolders: [],
    syncFolderNames: []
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
        const folder = { name, path: `/${name}` };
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
    oceanmailMailFolders: {
      async syncFolders(ids, savedFolderNames) {
        calls.syncFolders.push(ids);
        calls.syncFolderNames.push(savedFolderNames);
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
async function savedMarkerFixture({ accounts = [SHIP], foldersByAccount = {}, storage = {} } = {}) {
  const existingAccounts = [];
  const seed = structuredClone(storage);
  const mock = installBrowserMock({ existingAccounts, foldersByAccount });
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

test("recordAccountOrigins: created, created-legacy or reused, and the first answer stands", async () => {
  const { mod, storage } = await savedMarkerFixture({ accounts: [] });
  const first = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: true },
      { accountId: "b", created: false }
    ],
    { priorOceanMailRun: false }
  );
  assert.deepEqual(first, { a: "created", b: "reused" });
  const later = await mod.recordAccountOrigins(
    [
      { accountId: "a", created: false },
      { accountId: "b", created: false },
      { accountId: "c", created: false }
    ],
    { priorOceanMailRun: true }
  );
  assert.deepEqual(later, { a: "created", b: "reused", c: "created-legacy" });
  assert.deepEqual(storage.oceanmailAccountOrigins, later);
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
  assert.deepEqual(storage.oceanmailAccountOrigins, { a: "created" });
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
  assert.equal(mock.calls.spacesCreate.length, 2, "Spaces created on the next start");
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
  assert.equal(mock.calls.spacesCreate.length, 2);
  assert.deepEqual(mock.storage.oceanmailAccountOrigins, { [SHIP.id]: "reused", [BOB.id]: "reused" });
});

test("Saved marker: a failed storage write is reported for that account and the others go on", async () => {
  const { mod, calls } = await savedMarkerFixture({ accounts: [SHIP, BOB] });
  const set = globalThis.browser.storage.local.set;
  let failNext = true;
  globalThis.browser.storage.local.set = async (values) => {
    if (failNext) {
      failNext = false;
      throw new Error("quota");
    }
    return set(values);
  };
  const results = await mod.ensureSavedFolders([SHIP.id, BOB.id], {
    accountOrigins: { [SHIP.id]: "created", [BOB.id]: "created" }
  });
  assert.match(results[0].error, /storage write failed: Error: quota/);
  assert.equal(results[1].created, true);
  assert.deepEqual(calls.foldersCreate.map((c) => c.rootFolderId), ["root-ship", "root-bob"]);
  assert.deepEqual(mod.savedFolderNamesByAccount(results), { [BOB.id]: "Saved" });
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
