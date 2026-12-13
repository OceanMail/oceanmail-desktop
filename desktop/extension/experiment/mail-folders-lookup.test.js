import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// STATIC / UNIT (#96): execute the real folder-row lookup helpers from
// mail-folders.js against a fake folder-pane child list and a fake
// MailServices.folderLookup, without loading the privileged Experiment.
const source = readFileSync(new URL("./mail-folders.js", import.meta.url), "utf8");
function extract(name) {
  const fn = source.match(new RegExp(`function ${name}\\([^)]*\\)\\s*{[\\s\\S]*?\\n}`))?.[0];
  assert.ok(fn, `${name} function not found`);
  return fn;
}
const sandbox = {};
runInNewContext(
  [
    extract("resolveRowFolder"),
    extract("findFolderRowByFlag"),
    extract("findFolderRowByName"),
    "this.api = { resolveRowFolder, findFolderRowByFlag, findFolderRowByName };"
  ].join("\n"),
  sandbox
);
const { resolveRowFolder, findFolderRowByFlag, findFolderRowByName } = sandbox.api;

// nsMsgFolderFlags values used by the tests.
const INBOX = 0x1000;
const SENT = 0x200;
const TRASH = 0x100;

const base = "imap://crew%40boat.test@station.lan";

// A folder as MailServices.folderLookup.getFolderForURL returns it.
function folder(name, { isServer = false, flags = 0 } = {}) {
  return { name, isServer, getFlag: (f) => (flags & f) !== 0 };
}

// One server row's child list plus a lookup that resolves its row URIs and
// records every URI it was asked for. Each entry is one of:
//   { uri, folder }        a real folder row
//   { uri, throws: true }  a row whose URI the lookup refuses
//   { pseudo, uri?, folder? } an OceanMail pseudo row (e.g. Available); a
//                          resolvable URI proves the skip happens before lookup
//   {}                     a row with no URI
function pane(entries) {
  const byUri = new Map();
  const children = entries.map((e, i) => {
    if (e.uri) byUri.set(e.uri, e);
    return { id: `row-${i}`, uri: e.uri, dataset: e.pseudo ? { oceanmailPseudo: e.pseudo } : {} };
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

// resolveRowFolder

test("resolveRowFolder returns the folder for a resolvable row URI", () => {
  const { MailServices } = pane([{ uri: `${base}/INBOX`, folder: folder("Inbox") }]);
  assert.equal(resolveRowFolder({ uri: `${base}/INBOX` }, MailServices)?.name, "Inbox");
});

test("resolveRowFolder returns null without calling the lookup when the row has no URI", () => {
  const { MailServices, lookups } = pane([]);
  assert.equal(resolveRowFolder({}, MailServices), null);
  assert.equal(resolveRowFolder({ uri: "" }, MailServices), null);
  assert.equal(resolveRowFolder({ uri: undefined }, MailServices), null);
  assert.deepEqual(lookups, []);
});

test("resolveRowFolder returns null instead of throwing when the lookup refuses the URI", () => {
  const { MailServices } = pane([{ uri: `${base}/gone`, throws: true }]);
  assert.equal(resolveRowFolder({ uri: `${base}/gone` }, MailServices), null);
  assert.equal(resolveRowFolder({ uri: `${base}/never-listed` }, MailServices), null);
});

// findFolderRowByFlag

test("findFolderRowByFlag returns the first real folder row carrying the flag and stops there", () => {
  const { childList, MailServices, lookups } = pane([
    { uri: `${base}/INBOX`, folder: folder("Inbox", { flags: INBOX }) },
    { uri: `${base}/Sent`, folder: folder("Sent", { flags: SENT }) },
    { uri: `${base}/Sent2`, folder: folder("Sent2", { flags: SENT }) }
  ]);
  assert.equal(findFolderRowByFlag(childList, MailServices, SENT)?.id, "row-1");
  assert.deepEqual(lookups, [`${base}/INBOX`, `${base}/Sent`]);
});

test("findFolderRowByFlag matches on the flag bit, not on the folder name", () => {
  const { childList, MailServices } = pane([
    { uri: `${base}/Sent`, folder: folder("Sent") },
    { uri: `${base}/Gesendet`, folder: folder("Gesendet", { flags: SENT | INBOX }) }
  ]);
  assert.equal(findFolderRowByFlag(childList, MailServices, SENT)?.id, "row-1");
  assert.equal(findFolderRowByFlag(childList, MailServices, INBOX)?.id, "row-1");
});

test("findFolderRowByFlag skips pseudo rows before lookup, URI-less rows and refused URIs", () => {
  const { childList, MailServices, lookups } = pane([
    { pseudo: "available", uri: `${base}/pseudo`, folder: folder("x", { flags: SENT }) },
    {},
    { uri: `${base}/gone`, throws: true },
    { uri: `${base}/Sent`, folder: folder("Sent", { flags: SENT }) }
  ]);
  assert.equal(findFolderRowByFlag(childList, MailServices, SENT)?.id, "row-3");
  assert.deepEqual(lookups, [`${base}/gone`, `${base}/Sent`]);
});

test("findFolderRowByFlag returns null when no row has the flag or the list is empty", () => {
  const { childList, MailServices } = pane([{ uri: `${base}/INBOX`, folder: folder("Inbox", { flags: INBOX }) }]);
  assert.equal(findFolderRowByFlag(childList, MailServices, TRASH), null);
  const empty = pane([]);
  assert.equal(findFolderRowByFlag(empty.childList, empty.MailServices, INBOX), null);
});

test("findFolderRowByFlag does not exclude server folders (current behaviour, unlike ByName)", () => {
  const { childList, MailServices } = pane([{ uri: base, folder: folder("station", { isServer: true, flags: SENT }) }]);
  assert.equal(findFolderRowByFlag(childList, MailServices, SENT)?.id, "row-0");
});

// findFolderRowByName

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

test("findFolderRowByName compares the folder name, not the row URI or path", () => {
  const { childList, MailServices } = pane([{ uri: `${base}/Archive/Saved`, folder: folder("Saved") }]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved")?.id, "row-0");
  assert.equal(findFolderRowByName(childList, MailServices, "Archive/Saved"), null);
  assert.equal(findFolderRowByName(childList, MailServices, `${base}/Archive/Saved`), null);
});

test("findFolderRowByName searches only the given list, not nested child lists", () => {
  const { childList, MailServices } = pane([{ uri: `${base}/Archive`, folder: folder("Archive") }]);
  childList.children[0].childList = {
    children: [{ id: "nested", uri: `${base}/Archive/Saved`, dataset: {} }]
  };
  assert.equal(findFolderRowByName(childList, MailServices, "Saved"), null);
});

test("findFolderRowByName skips pseudo rows before lookup, URI-less rows, refused URIs and server folders", () => {
  const { childList, MailServices, lookups } = pane([
    { pseudo: "available", uri: `${base}/pseudo`, folder: folder("Saved") },
    {},
    { uri: `${base}/gone`, throws: true },
    { uri: base, folder: folder("Saved", { isServer: true }) },
    { uri: `${base}/Saved`, folder: folder("Saved") }
  ]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved")?.id, "row-4");
  assert.deepEqual(lookups, [`${base}/gone`, base, `${base}/Saved`]);
});

test("findFolderRowByName returns the first match when two rows share a name", () => {
  const { childList, MailServices } = pane([
    { uri: `${base}/Saved`, folder: folder("Saved") },
    { uri: `${base}/Saved-1`, folder: folder("Saved") }
  ]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved")?.id, "row-0");
});

test("findFolderRowByName returns null for a missing name or an empty list", () => {
  const { childList, MailServices } = pane([{ uri: `${base}/INBOX`, folder: folder("Inbox") }]);
  assert.equal(findFolderRowByName(childList, MailServices, "Saved"), null);
  const empty = pane([]);
  assert.equal(findFolderRowByName(empty.childList, empty.MailServices, "Saved"), null);
});
