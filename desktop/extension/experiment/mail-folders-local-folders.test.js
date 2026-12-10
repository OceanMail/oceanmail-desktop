import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Execute the actual helper with a profile-local XULStore mock, without
// loading the rest of the privileged Thunderbird Experiment.
const source = readFileSync(new URL("./mail-folders.js", import.meta.url), "utf8");
const helper = source.match(/function ensureLocalFoldersHidden\([^)]*\)\s*{[\s\S]*?\n}/)?.[0];
assert.ok(helper, "ensureLocalFoldersHidden function not found");
const restoreHelper = source.match(/function restoreLocalFoldersVisibility\([^)]*\)\s*{[\s\S]*?\n}/)?.[0];
assert.ok(restoreHelper, "restoreLocalFoldersVisibility function not found");
const absent = source.match(/const LOCAL_FOLDERS_ABSENT = "([^"]+)";/)?.[1];
assert.ok(absent, "LOCAL_FOLDERS_ABSENT not found");

function profile(initialValue) {
  // One profile's XULStore: the Local Folders entry plus OceanMail's own
  // record of the value it replaced.
  const store = new Map();
  if (initialValue !== undefined) {
    store.set("folderPaneLocalFolders|hidden", initialValue);
  }
  let writes = 0;
  const keyOf = (uri, id, attribute) => {
    assert.equal(uri, "chrome://messenger/content/messenger.xhtml");
    assert.ok(
      (id === "folderPaneLocalFolders" && attribute === "hidden") ||
        (id === "oceanmailLocalFolders" && attribute === "originalHidden"),
      `unexpected XULStore key ${id}/${attribute}`
    );
    return `${id}|${attribute}`;
  };
  const xulStore = {
    hasValue(...key) {
      return store.has(keyOf(...key));
    },
    getValue(...key) {
      return store.get(keyOf(...key)) ?? "";
    },
    setValue(uri, id, attribute, next) {
      const key = keyOf(uri, id, attribute);
      if (key === "folderPaneLocalFolders|hidden") {
        writes++;
      }
      store.set(key, next);
    },
    removeValue(...key) {
      store.delete(keyOf(...key));
    }
  };
  const context = { Services: { xulStore }, LOCAL_FOLDERS_ABSENT: absent };
  return {
    ensure: runInNewContext(`(${helper})`, context),
    restore: runInNewContext(`(${restoreHelper})`, context),
    get value() { return store.get("folderPaneLocalFolders|hidden"); },
    get hasValue() { return store.has("folderPaneLocalFolders|hidden"); },
    get recorded() { return store.has("oceanmailLocalFolders|originalHidden"); },
    get writes() { return writes; }
  };
}

test("Local Folders updates the live tree without reading the cache-changing getter", () => {
  for (const initialValue of [undefined, "false", "true", ""]) {
    const current = profile(initialValue);
    const stock = profile("false");
    let cachedHidden = false;
    let getterReads = 0;
    let setterCalls = 0;
    let rebuilds = 0;
    const folderPane = {
      get hideLocalFolders() {
        getterReads++;
        cachedHidden = ["true", ""].includes(current.value);
        return cachedHidden;
      },
      set hideLocalFolders(hidden) {
        assert.ok(["true", ""].includes(current.value), "persist before updating the live pane");
        assert.equal(hidden, true);
        setterCalls++;
        if (cachedHidden !== hidden) {
          cachedHidden = hidden;
          rebuilds++;
        }
      }
    };
    const needsWrite = !["true", ""].includes(initialValue);
    assert.equal(current.ensure({ folderPane }), needsWrite);
    assert.equal(rebuilds, 1, "the currently visible tree must rebuild");
    assert.equal(current.ensure({ folderPane }), false);
    assert.equal(getterReads, 0);
    assert.equal(setterCalls, 2);
    assert.equal(rebuilds, 1, "repeated calls leave the pane hidden");
    assert.equal(current.writes, Number(needsWrite));
    assert.equal(stock.value, "false");
    assert.equal(stock.writes, 0);
  }
});

test("Local Folders persists without a live pane and updates a pane available later", () => {
  const current = profile();
  assert.equal(current.ensure(), true);
  assert.equal(current.ensure({}), false);
  const folderPane = {};
  assert.equal(current.ensure({ folderPane }), false);
  assert.equal(folderPane.hideLocalFolders, true);
  assert.equal(current.value, "true");
  assert.equal(current.writes, 1);
});

test("Local Folders persistence survives a failing live setter", () => {
  const current = profile();
  const folderPane = {
    set hideLocalFolders(_hidden) {
      throw new Error("pane unavailable");
    }
  };
  assert.equal(current.ensure({ folderPane }), true);
  assert.equal(current.value, "true");
  assert.equal(current.writes, 1);
});

test("disabling OceanMail restores Local Folders to the profile's original state", () => {
  for (const initialValue of [undefined, "false"]) {
    const current = profile(initialValue);
    assert.equal(current.ensure(), true);
    assert.equal(current.ensure(), false, "a second pass keeps the first record");
    assert.equal(current.value, "true");
    assert.equal(current.recorded, true);
    const folderPane = {};
    assert.equal(current.restore([{ folderPane }, null, {}]), true);
    assert.equal(folderPane.hideLocalFolders, false, "the open pane shows Local Folders again");
    assert.equal(current.hasValue, initialValue !== undefined);
    assert.equal(current.value, initialValue);
    assert.equal(current.recorded, false);
    assert.equal(current.restore([{ folderPane }]), false, "nothing left to restore");
  }
});

test("a user's own hidden Local Folders stays hidden after disable", () => {
  for (const initialValue of ["true", ""]) {
    const current = profile(initialValue);
    assert.equal(current.ensure(), false);
    assert.equal(current.recorded, false);
    const folderPane = { hideLocalFolders: true };
    assert.equal(current.restore([{ folderPane }]), false);
    assert.equal(current.value, initialValue);
    assert.equal(folderPane.hideLocalFolders, true);
  }
});

test("re-enabling after a restore records the original value again", () => {
  const current = profile("false");
  current.ensure();
  current.restore([]);
  assert.equal(current.value, "false");
  assert.equal(current.ensure(), true);
  assert.equal(current.value, "true");
  current.restore([]);
  assert.equal(current.value, "false");
});

test("restore survives a failing live setter", () => {
  const current = profile();
  current.ensure();
  const folderPane = {
    set hideLocalFolders(_hidden) {
      throw new Error("pane unavailable");
    }
  };
  assert.equal(current.restore([{ folderPane }]), true);
  assert.equal(current.hasValue, false);
});

// ---------------------------------------------------------------------------
// onShutdown(): run the real Experiment class against fake Mail windows, to
// check that disabling or reloading OceanMail cleans every open about:3pane
// tab in every window and gives Local Folders back its original visibility
// once (#11).
const MESSENGER = "chrome://messenger/content/messenger.xhtml";
const HIDDEN = `${MESSENGER}|folderPaneLocalFolders|hidden`;
const ORIGINAL = `${MESSENGER}|oceanmailLocalFolders|originalHidden`;

// A fake about:3pane document holding one pseudo row, the overlay, the Sent
// banner, the style element and a wired folder tree.
function paneDocument({ failCleanup = false } = {}) {
  const removed = [];
  const node = (id) => ({ id, remove: () => removed.push(id) });
  const folderTree = {
    dataset: { oceanmailWired: "1" },
    _oceanmailSelectHandler: () => {},
    removeEventListener(type) {
      assert.equal(type, "select");
      if (failCleanup) {
        throw new Error("document is going away");
      }
    }
  };
  const elements = {
    folderTree,
    oceanmailOverlay: node("oceanmailOverlay"),
    oceanmailSentBanner: node("oceanmailSentBanner"),
    "oceanmail-pseudo-style": node("oceanmail-pseudo-style")
  };
  const bodyClasses = new Set(["oceanmail-pseudo-folder"]);
  return {
    removed,
    folderTree,
    bodyClasses,
    getElementById: (id) => elements[id] ?? null,
    querySelectorAll(selector) {
      assert.equal(selector, "[data-oceanmail-pseudo]");
      return [node("pseudo-row")];
    },
    body: { classList: { remove: (c) => bodyClasses.delete(c) } }
  };
}

// A Mail window whose tabmail holds the given tabs. A tab is either a
// 3-pane tab ({ doc, folderPane }) or another tab type ({ spec }).
function mailWindow(tabs) {
  const tabInfo = tabs.map((t) => ({
    chromeBrowser: {
      currentURI: { spec: t.spec ?? "about:3pane" },
      contentDocument: t.doc ?? null,
      contentWindow: { folderPane: t.folderPane }
    }
  }));
  return { document: { getElementById: (id) => (id === "tabmail" ? { tabInfo } : null) } };
}

function load({ windows, store }) {
  const errors = [];
  const context = {
    ExtensionAPI: class {},
    Ci: { nsMsgFolderFlags: { SentMail: 0x200, Inbox: 0x1000 } },
    ChromeUtils: {
      importESModule: () => {
        throw new Error("no column was registered, so nothing should be imported");
      }
    },
    console: { error: (...args) => errors.push(args.join(" ")) },
    Services: {
      wm: {
        getEnumerator(type) {
          assert.equal(type, "mail:3pane");
          return windows;
        }
      },
      xulStore: {
        hasValue: (...k) => store.has(k.join("|")),
        getValue: (...k) => store.get(k.join("|")) ?? "",
        setValue: (...k) => store.set(k.slice(0, 3).join("|"), k[3]),
        removeValue: (...k) => store.delete(k.join("|"))
      }
    }
  };
  runInNewContext(source, context);
  return { api: new context.oceanmailMailFolders(), errors };
}

// The profile as OceanMail leaves it: Local Folders hidden, with the user's
// original value ("false", shown) recorded for restore.
function hiddenByOceanMail() {
  return new Map([
    [HIDDEN, "true"],
    [ORIGINAL, "false"]
  ]);
}

test("onShutdown restores Local Folders in every 3-pane tab of every Mail window", () => {
  const panes = [{}, {}, {}].map((p) => Object.assign(p, { hideLocalFolders: true }));
  const docs = [paneDocument(), paneDocument(), paneDocument()];
  const messageTab = { hideLocalFolders: true };
  const windows = [
    mailWindow([
      { doc: docs[0], folderPane: panes[0] },
      { spec: "about:message", folderPane: messageTab },
      { doc: docs[1], folderPane: panes[1] }
    ]),
    // A second Mail window, plus one still loading (no tabmail yet).
    mailWindow([{ doc: docs[2], folderPane: panes[2] }]),
    { document: { getElementById: () => null } }
  ];
  const store = hiddenByOceanMail();
  const { api, errors } = load({ windows, store });

  api.onShutdown(false);

  assert.deepEqual(errors, []);
  assert.equal(store.get(HIDDEN), "false", "the user's original value is back");
  assert.equal(store.has(ORIGINAL), false, "the record is used once and removed");
  for (const pane of panes) {
    assert.equal(pane.hideLocalFolders, false, "every open 3-pane shows Local Folders again");
  }
  assert.equal(messageTab.hideLocalFolders, true, "a non-3-pane tab is not touched");
  for (const doc of docs) {
    assert.deepEqual(doc.removed.sort(), ["oceanmail-pseudo-style", "oceanmailOverlay", "oceanmailSentBanner", "pseudo-row"]);
    assert.equal(doc.bodyClasses.size, 0);
    assert.equal(doc.folderTree.dataset.oceanmailWired, undefined);
  }

  // A second disable (or a reload's second shutdown) finds nothing to restore.
  panes[0].hideLocalFolders = true;
  api.onShutdown(false);
  assert.equal(store.get(HIDDEN), "false");
  assert.equal(panes[0].hideLocalFolders, true, "nothing recorded, so the pane is left alone");
});

test("onShutdown removes the Local Folders entry when the profile had none", () => {
  const pane = { hideLocalFolders: true };
  const store = new Map([
    [HIDDEN, "true"],
    [ORIGINAL, "oceanmail:absent"]
  ]);
  const { api } = load({ windows: [mailWindow([{ doc: paneDocument(), folderPane: pane }])], store });
  api.onShutdown(false);
  assert.equal(store.has(HIDDEN), false);
  assert.equal(store.has(ORIGINAL), false);
  assert.equal(pane.hideLocalFolders, false);
});

test("onShutdown leaves a user's own hidden Local Folders hidden", () => {
  const pane = { hideLocalFolders: true };
  const store = new Map([[HIDDEN, "true"]]); // hidden by the user, nothing recorded
  const { api } = load({ windows: [mailWindow([{ doc: paneDocument(), folderPane: pane }])], store });
  api.onShutdown(false);
  assert.equal(store.get(HIDDEN), "true");
  assert.equal(pane.hideLocalFolders, true);
});

test("app shutdown keeps Local Folders hidden and keeps the record for a later disable", () => {
  const pane = { hideLocalFolders: true };
  const doc = paneDocument();
  const store = hiddenByOceanMail();
  const { api } = load({ windows: [mailWindow([{ doc, folderPane: pane }])], store });
  api.onShutdown(true);
  assert.equal(store.get(HIDDEN), "true");
  assert.equal(store.get(ORIGINAL), "false");
  assert.equal(pane.hideLocalFolders, true);
  assert.deepEqual(doc.removed, []);
});

test("a document that fails cleanup does not stop the restore or the other windows", () => {
  const panes = [{ hideLocalFolders: true }, { hideLocalFolders: true }];
  const good = paneDocument();
  const windows = [
    mailWindow([{ doc: paneDocument({ failCleanup: true }), folderPane: panes[0] }]),
    mailWindow([{ doc: good, folderPane: panes[1] }])
  ];
  const store = hiddenByOceanMail();
  const { api, errors } = load({ windows, store });

  api.onShutdown(false);

  assert.equal(store.get(HIDDEN), "false");
  assert.equal(store.has(ORIGINAL), false);
  assert.deepEqual(panes.map((p) => p.hideLocalFolders), [false, false]);
  assert.ok(good.removed.includes("pseudo-row"), "the next window is still cleaned");
  assert.equal(errors.length, 1, "the failure is logged, not swallowed");
  assert.match(errors[0], /document is going away/);
});
