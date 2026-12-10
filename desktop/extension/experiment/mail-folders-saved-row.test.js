import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Saved folder ownership marker (#97), folder-tree side: the experiment
// positions only the row of the folder background.js names from its marker,
// never a folder merely named "Saved". Runs the real helpers from
// mail-folders.js against a small folder-tree model, without loading the
// rest of the privileged Thunderbird Experiment.
const source = readFileSync(new URL("./mail-folders.js", import.meta.url), "utf8");
function extract(name) {
  const fn = source.match(new RegExp(`function ${name}\\([^)]*\\)\\s*{[\\s\\S]*?\\n}`))?.[0];
  assert.ok(fn, `${name} function not found`);
  return fn;
}
const helpers = [
  "resolveRowFolder",
  "findFolderRowByFlag",
  "findFolderRowByName",
  "positionAvailableAndSaved",
  "savedFolderNameFor"
].map(extract).join("\n");

const INBOX_FLAG = 0x1000;
const context = { Ci: { nsMsgFolderFlags: { Inbox: INBOX_FLAG } } };
runInNewContext(
  `${helpers}\nthis.positionAvailableAndSaved = positionAvailableAndSaved; this.savedFolderNameFor = savedFolderNameFor;`,
  context
);
const { positionAvailableAndSaved, savedFolderNameFor } = context;

// A server row's child list: rows keep their order in an array, and
// `after()`/`nextElementSibling`/`parentElement` follow it.
function folderTree(names) {
  const folders = new Map();
  const childList = { rows: [] };
  Object.defineProperty(childList, "children", { get: () => childList.rows.slice() });
  childList.appendChild = (row) => {
    childList.rows = childList.rows.filter((r) => r !== row);
    childList.rows.push(row);
  };
  function makeRow(props) {
    const row = { dataset: {}, ...props };
    Object.defineProperty(row, "nextElementSibling", {
      get: () => childList.rows[childList.rows.indexOf(row) + 1] ?? null
    });
    Object.defineProperty(row, "parentElement", {
      get: () => (childList.rows.includes(row) ? childList : null)
    });
    row.after = (other) => {
      childList.rows = childList.rows.filter((r) => r !== other);
      childList.rows.splice(childList.rows.indexOf(row) + 1, 0, other);
    };
    return row;
  }
  for (const name of names) {
    const uri = `imap://ship@127.0.0.1/${encodeURIComponent(name)}`;
    folders.set(uri, {
      name,
      isServer: false,
      getFlag: (flag) => name === "Inbox" && flag === INBOX_FLAG
    });
    childList.rows.push(makeRow({ uri, label: name }));
  }
  const available = makeRow({ label: "Available" });
  available.dataset.oceanmailPseudo = "available";
  const MailServices = { folderLookup: { getFolderForURL: (uri) => folders.get(uri) ?? null } };
  return {
    serverRow: { childList },
    available,
    MailServices,
    order: () => childList.rows.map((r) => r.label)
  };
}

test("the marked Saved row sits right after Available", () => {
  const tree = folderTree(["Inbox", "Drafts", "Sent", "Saved"]);
  positionAvailableAndSaved(null, tree.serverRow, tree.available, tree.MailServices, "Saved");
  assert.deepEqual(tree.order(), ["Inbox", "Available", "Saved", "Drafts", "Sent"]);
});

test("with an unmarked user Saved, only the marked OceanMail Saved row moves", () => {
  const tree = folderTree(["Inbox", "Saved", "Drafts", "Sent", "OceanMail Saved"]);
  positionAvailableAndSaved(null, tree.serverRow, tree.available, tree.MailServices, "OceanMail Saved");
  assert.deepEqual(tree.order(), ["Inbox", "Available", "OceanMail Saved", "Saved", "Drafts", "Sent"]);
});

test("without a marked Saved name, a folder named Saved is not moved", () => {
  const tree = folderTree(["Inbox", "Drafts", "Sent", "Saved"]);
  positionAvailableAndSaved(null, tree.serverRow, tree.available, tree.MailServices, null);
  assert.deepEqual(tree.order(), ["Inbox", "Available", "Drafts", "Sent", "Saved"]);
});

test("a second pass moves nothing", () => {
  const tree = folderTree(["Inbox", "Drafts", "Saved"]);
  assert.equal(positionAvailableAndSaved(null, tree.serverRow, tree.available, tree.MailServices, "Saved"), true);
  assert.equal(positionAvailableAndSaved(null, tree.serverRow, tree.available, tree.MailServices, "Saved"), false);
});

test("savedFolderNameFor reads only own string entries", () => {
  assert.equal(savedFolderNameFor({ "account1": "OceanMail Saved" }, "account1"), "OceanMail Saved");
  assert.equal(savedFolderNameFor({ "account1": "Saved" }, "account2"), null);
  assert.equal(savedFolderNameFor({}, "constructor"), null);
  assert.equal(savedFolderNameFor({ "account1": "" }, "account1"), null);
  assert.equal(savedFolderNameFor({ "account1": 7 }, "account1"), null);
  assert.equal(savedFolderNameFor(undefined, "account1"), null);
});
