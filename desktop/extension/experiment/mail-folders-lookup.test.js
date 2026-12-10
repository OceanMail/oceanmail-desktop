import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// STATIC / UNIT: run the real folder-lookup helpers from mail-folders.js
// against a fake folder-pane child list and a fake MailServices, without
// loading the rest of the privileged Thunderbird Experiment (#96).
const source = readFileSync(new URL("./mail-folders.js", import.meta.url), "utf8");
function extract(name) {
  const fn = source.match(new RegExp(`function ${name}\\([^)]*\\)\\s*{[\\s\\S]*?\\n}`))?.[0];
  assert.ok(fn, `${name} function not found`);
  return fn;
}
const sandbox = {};
runInNewContext(
  [extract("resolveRowFolder"), extract("findFolderRowByFlag"), extract("findFolderRowByName"),
    "this.api = { resolveRowFolder, findFolderRowByFlag, findFolderRowByName };"].join("\n"),
  sandbox
);
const { resolveRowFolder, findFolderRowByFlag, findFolderRowByName } = sandbox.api;

const TRASH = 0x100;
const SENT = 0x200;

// A folder as MailServices.folderLookup returns it.
function folder(name, { isServer = false, flags = 0 } = {}) {
  return { name, isServer, getFlag: (f) => (flags & f) !== 0 };
}

// Rows of one server's child list, plus the lookup that resolves their URIs.
// Each entry: { uri, folder } for a real folder row, { uri, throws: true } for
// a URI the lookup refuses, { pseudo: "available", uri?, folder? } for an
// OceanMail pseudo row (given a resolvable URI, it proves the skip happens
// before any lookup), or { } for a row with no URI.
function pane(entries) {
  const byUri = new Map();
  const children = entries.map((e, i) => {
    const li = { id: `row-${i}`, uri: e.uri, dataset: e.pseudo ? { oceanmailPseudo: e.pseudo } : {} };
    if (e.uri) byUri.set(e.uri, e);
    return li;
  });
  const lookups = [];
  const MailServices = {
    folderLookup: {
      getFolderForURL(uri) {
        lookups.push(uri);
        const e = byUri.get(uri);
        if (!e || e.throws) throw new Error(`no folder for ${uri}`);
        return e.folder;
      }
    }
  };
  return { childList: { children }, MailServices, lookups };
}

const base = "imap://crew%40boat.test@station.lan";

test("findFolderRowByName returns the row whose folder name matches exactly", () => {
  const { childList, MailServices } = pane([
    { uri: `${base}/INBOX`, folder: folder("Inbox") },
    { uri: `${base}/Saved`, folder: folder("Saved") },
    { uri: `${base}/Sent`, folder: folder("Sent") }
  ]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved")?.id, "row-1");
  assert.equal(findFolderRowByName(childList, MailServices, "Inbox")?.id, "row-0");
});

test("findFolderRowByName is case-sensitive and does not match prefixes or suffixes", () => {
  const { childList, MailServices } = pane([
    { uri: `${base}/saved`, folder: folder("saved") },
    { uri: `${base}/SAVED`, folder: folder("SAVED") },
    { uri: `${base}/Saved%20old`, folder: folder("Saved old") },
    { uri: `${base}/My%20Saved`, folder: folder("My Saved") }
  ]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved"), null);
  assert.equal(findFolderRowByName(childList, MailServices, "saved")?.id, "row-0");
});

test("findFolderRowByName matches the folder name, not its path or URI", () => {
  const { childList, MailServices } = pane([
    // A top-level row for a nested folder: its leaf name is what counts.
    { uri: `${base}/Archive/Saved`, folder: folder("Saved") }
  ]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved")?.id, "row-0");
  assert.equal(findFolderRowByName(childList, MailServices, "Archive/Saved"), null);
  assert.equal(findFolderRowByName(childList, MailServices, `${base}/Archive/Saved`), null);
});

test("findFolderRowByName looks only at the given list, not inside nested child lists", () => {
  const { childList, MailServices } = pane([{ uri: `${base}/Archive`, folder: folder("Archive") }]);
  // A "Saved" row nested under Archive lives in Archive's own child list.
  childList.children[0].childList = { children: [{ id: "nested", uri: `${base}/Archive/Saved`, dataset: {} }] };
  assert.equal(findFolderRowByName(childList, MailServices, "Saved"), null);
});

test("findFolderRowByName returns null for a missing folder or an empty list", () => {
  const { childList, MailServices } = pane([{ uri: `${base}/INBOX`, folder: folder("Inbox") }]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved"), null);
  const empty = pane([]);
  assert.equal(findFolderRowByName(empty.childList, empty.MailServices, "Saved"), null);
});

test("findFolderRowByName skips pseudo rows, rows without a URI, refused URIs and server folders", () => {
  const { childList, MailServices, lookups } = pane([
    // A pseudo row whose URI would resolve to a matching folder: still skipped.
    { pseudo: "available", uri: `${base}/Saved-pseudo`, folder: folder("Saved") },
    {},
    { uri: `${base}/gone`, throws: true },
    { uri: base, folder: folder("Saved", { isServer: true }) },
    { uri: `${base}/Saved`, folder: folder("Saved") }
  ]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved")?.id, "row-4");
  // The pseudo row and the URI-less row are never looked up.
  assert.deepEqual(lookups, [`${base}/gone`, base, `${base}/Saved`]);
});

test("findFolderRowByName returns the first match when two rows share a name", () => {
  const { childList, MailServices } = pane([
    { uri: `${base}/Saved`, folder: folder("Saved") },
    { uri: `${base}/Saved-1`, folder: folder("Saved") }
  ]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved")?.id, "row-0");
});

test("findFolderRowByFlag finds the first real folder row with the flag", () => {
  const { childList, MailServices, lookups } = pane([
    // A pseudo row whose URI would resolve to a Sent folder: still skipped.
    { pseudo: "available", uri: `${base}/Sent-pseudo`, folder: folder("x", { flags: SENT }) },
    { uri: `${base}/INBOX`, folder: folder("Inbox") },
    { uri: `${base}/gone`, throws: true },
    { uri: `${base}/Sent`, folder: folder("Sent", { flags: SENT }) },
    { uri: `${base}/Sent2`, folder: folder("Sent2", { flags: SENT }) }
  ]);
  assert.equal(findFolderRowByFlag(childList, MailServices, SENT)?.id, "row-3");
  assert.deepEqual(lookups, [`${base}/INBOX`, `${base}/gone`, `${base}/Sent`]);
  assert.equal(findFolderRowByFlag(childList, MailServices, TRASH), null);
});

test("findFolderRowByFlag does not check isServer (unlike findFolderRowByName)", () => {
  // Recorded as current behaviour for #97: a server row carrying the flag matches.
  const { childList, MailServices } = pane([
    { uri: base, folder: folder("station", { isServer: true, flags: SENT }) }
  ]);
  assert.equal(findFolderRowByFlag(childList, MailServices, SENT)?.id, "row-0");
});

test("resolveRowFolder returns null without a URI or when the lookup throws", () => {
  const { MailServices } = pane([{ uri: `${base}/INBOX`, folder: folder("Inbox") }, { uri: `${base}/x`, throws: true }]);
  assert.equal(resolveRowFolder({}, MailServices), null);
  assert.equal(resolveRowFolder({ uri: "" }, MailServices), null);
  assert.equal(resolveRowFolder({ uri: `${base}/x` }, MailServices), null);
  assert.equal(resolveRowFolder({ uri: `${base}/INBOX` }, MailServices)?.name, "Inbox");
});
