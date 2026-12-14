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
const policyHelper = source.match(/function applyLocalFoldersPolicy\([^)]*\)\s*{[\s\S]*?\n}/)?.[0];
assert.ok(policyHelper, "applyLocalFoldersPolicy function not found");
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
  const ensure = runInNewContext(`(${helper})`, context);
  const restore = runInNewContext(`(${restoreHelper})`, context);
  context.ensureLocalFoldersHidden = ensure;
  context.restoreLocalFoldersVisibility = restore;
  return {
    ensure,
    restore,
    policy: runInNewContext(`(${policyHelper})`, context),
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

// --- #11: scope to profiles with OceanMail accounts -------------------------
test("processDocument applies the account-scoped policy, never the bare hide", () => {
  const processDocument = source.match(/function processDocument\([^)]*\)\s*{[\s\S]*?\n}/)?.[0];
  assert.ok(processDocument, "processDocument not found");
  assert.match(processDocument, /applyLocalFoldersPolicy\(win, accounts\.length\)/);
  assert.doesNotMatch(processDocument, /ensureLocalFoldersHidden\(/);
});

test("no OceanMail account: Local Folders is left as the user has it", () => {
  for (const initialValue of [undefined, "false", "true", ""]) {
    const current = profile(initialValue);
    const folderPane = {};
    for (const count of [0, undefined, Number.NaN]) {
      assert.equal(current.policy({ folderPane }, count), false);
    }
    assert.equal(current.hasValue, initialValue !== undefined);
    assert.equal(current.value, initialValue);
    assert.equal(current.recorded, false);
    assert.equal(current.writes, 0);
    assert.deepEqual(folderPane, {}, "the open pane is not touched");
  }
});

test("with an OceanMail account it hides once; an empty list later changes nothing", () => {
  const current = profile("false");
  const folderPane = {};
  assert.equal(current.policy({ folderPane }, 1), true);
  assert.equal(current.value, "true");
  assert.equal(folderPane.hideLocalFolders, true);
  assert.equal(current.policy({ folderPane }, 2), false);
  // The background timer can pass an empty list before its accounts are
  // known: no flash of Local Folders, and the original value stays recorded
  // for onShutdown to give back.
  assert.equal(current.policy({ folderPane }, 0), false);
  assert.equal(current.value, "true");
  assert.equal(current.recorded, true);
  assert.equal(current.writes, 1);
  assert.equal(current.restore([{ folderPane }]), true);
  assert.equal(current.value, "false");
  assert.equal(folderPane.hideLocalFolders, false);
});

test("two windows: one record, both panes hidden, and both panes shown again on restore", () => {
  const current = profile("false");
  const first = { folderPane: {} };
  const second = { folderPane: {} };
  // processDocument runs once per about:3pane document, window by window.
  assert.equal(current.policy(first, 1), true);
  assert.equal(current.policy(second, 1), false);
  assert.equal(first.folderPane.hideLocalFolders, true);
  assert.equal(second.folderPane.hideLocalFolders, true);
  assert.equal(current.writes, 1, "the profile value is written once");
  // Disable or reload: onShutdown restores with every open window.
  assert.equal(current.restore([first, second]), true);
  assert.equal(first.folderPane.hideLocalFolders, false);
  assert.equal(second.folderPane.hideLocalFolders, false);
  assert.equal(current.value, "false");
  assert.equal(current.recorded, false);
});

test("two windows, user had hidden it: neither pane is shown on restore", () => {
  const current = profile("true");
  const first = { folderPane: { hideLocalFolders: true } };
  const second = { folderPane: { hideLocalFolders: true } };
  current.policy(first, 1);
  current.policy(second, 1);
  assert.equal(current.restore([first, second]), false);
  assert.equal(first.folderPane.hideLocalFolders, true);
  assert.equal(second.folderPane.hideLocalFolders, true);
  assert.equal(current.value, "true");
});

test("onShutdown restores Local Folders on disable or reload, not on app shutdown", () => {
  const onShutdown = source.match(/onShutdown\(isAppShutdown\)\s*{[\s\S]*?\n  }/)?.[0];
  assert.ok(onShutdown, "onShutdown not found");
  assert.match(onShutdown, /if \(isAppShutdown\) {\s*return;\s*}/);
  assert.match(onShutdown, /restoreLocalFoldersVisibility\(paneWindows\)/);
});
