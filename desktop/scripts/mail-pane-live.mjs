#!/usr/bin/env node
// LIVE check (lab, no radio, no vessel network): what the extension does to
// Thunderbird's own mail pane, in the pinned Thunderbird, against a throwaway
// Dovecot on 127.0.0.1:2143 (the lab port the extension's accounts use).
//
//   OCEANMAIL_THUNDERBIRD_BIN=.../thunderbird node scripts/mail-pane-live.mjs
//
// OCEANMAIL_EXTENSION_DIR names another copy of the extension, if needed.
// It needs `dovecot` 2.3 (Debian and Ubuntu: dovecot-imapd).
//
// An account that isn't OceanMail's is there before the extension: nothing
// may change for it. Then the check opens folders as a user does, by a click
// on their row, and looks at Table view, where a wrong column layout shows.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { LAB_PASSWORD, startLabImap } from "./lab-imap.mjs";
import { installExtension, need, startThunderbird } from "./live-desktop.mjs";

const thunderbird = need("OCEANMAIL_THUNDERBIRD_BIN");
const IMAP_PORT = 2143;
const pass = (words) => console.log(`PASS ${words}`);

// Common to every script below. A script is the body of an async function.
const COMMON = `
const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const win = Services.wm.getMostRecentWindow("mail:3pane");
const pane = win.document.getElementById("tabmail").tabInfo[0].chromeBrowser.contentWindow;
const doc = pane.document;
const $ = (id) => doc.getElementById(id);
const wait = (ms) => new Promise((r) => win.setTimeout(r, ms));
const accountRow = (login) => [...doc.querySelectorAll("#folderTree li[data-server-key]")]
  .find((li) => MailServices.accounts.getIncomingServer(li.dataset.serverKey)?.username === login && li.querySelector("ul")?.children.length);
const topFolders = (login) => [...(accountRow(login)?.querySelector("ul").children || [])];
`;

const ADD_OTHER_ACCOUNT = `
const [port, password] = args;
Services.prefs.setIntPref("mail.threadpane.listview", 1); // Table view
const server = MailServices.accounts.createIncomingServer("eve", "127.0.0.1", "imap");
server.port = port;
server.authMethod = Ci.nsMsgAuthMethod.passwordCleartext;
server.socketType = Ci.nsMsgSocketType.plain;
const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
login.init("imap://127.0.0.1", null, "imap://127.0.0.1", "eve", password, "", "");
await Services.logins.addLoginAsync(login);
const account = MailServices.accounts.createAccount();
account.incomingServer = server;
const identity = MailServices.accounts.createIdentity();
identity.email = "eve@elsewhere.test";
account.addIdentity(identity);
server.performBiff(win.msgWindow);`;

const TREE = `
return Object.fromEntries(["ship", "bob", "eve"].map((login) => [login, topFolders(login).map((li) => li.name || li.innerText.trim())]));`;

const PANE = `
return {
  rows: doc.querySelectorAll("[data-oceanmail-pseudo]").length,
  leftovers: ["oceanmailOverlay", "oceanmailSentBanner", "oceanmail-pseudo-style"].filter((id) => $(id)),
  localFoldersHidden: pane.folderPane.hideLocalFolders === true,
  columns: MailServices.accounts.accounts.filter((a) => a.incomingServer.type === "imap").flatMap((a) =>
    ["Inbox", "SentMail"].map((flag) => {
      const folder = a.incomingServer.rootFolder.getFolderWithFlags(Ci.nsMsgFolderFlags[flag]);
      return [a.incomingServer.username + " " + flag, folder?.msgDatabase.dBFolderInfo.getCharProperty("columnStates") || ""];
    }))
};`;

// Opens a folder by a click on its row and says what the mail pane shows.
const OPEN = `
const [login, name] = args;
const row = topFolders(login).find((li) => (li.name || li.innerText.trim()) === name);
if (!row) throw new Error("no " + name + " under " + login);
row.querySelector(".container").click();
await wait(1500);
const hit = (node) => {
  const box = node.getBoundingClientRect();
  const top = doc.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return node.contains(top) || top?.id || top?.localName;
};
const overlay = $("oceanmailOverlay");
const banner = $("oceanmailSentBanner");
const central = $("accountCentralBrowser");
return {
  overlay: !!overlay && !overlay.hidden,
  onTop: overlay && !overlay.hidden ? hit($("oceanmailCloseButton")) : null,
  accountCentral: !!central && central.getClientRects().length > 0,
  url: $("oceanmailPseudoBrowser")?.currentURI?.spec || "",
  banner: !!banner && !banner.hidden,
  columns: [...doc.querySelectorAll("#threadTree th")].filter((th) => !th.hidden).map((th) => th.id)
};`;

const SENT_DETAILS = `
$("oceanmailSentBanner").querySelector("button").click();
await wait(1500);
const url = $("oceanmailPseudoBrowser").currentURI.spec;
$("oceanmailCloseButton").click();
await wait(300);
return { url, closed: $("oceanmailOverlay").hidden };`;

// The user hides a column with Thunderbird's own column menu, which saves the
// folder's layout.
const HIDE_COLUMN = `
pane.threadPane.onColumnsVisibilityChanged({ value: args[0], target: { hasAttribute: () => false } });
await wait(300);`;

const SAVED_LOGINS = `
return (await Services.logins.getAllLogins()).map((l) => [l.hostname, l.username, l.password].join(" ")).sort();`;

const SET_ENABLED = `
const addon = await AddonManager.getAddonByID("oceanmail@oceanmail.dev");
await (args[0] ? addon.enable() : addon.disable());`;

const root = await mkdtemp(join(tmpdir(), "oceanmail-mail-pane-live-"));
await chmod(root, 0o711); // run by root, Dovecot's own accounts must get in
let imap;
let app;
let client;
try {
  imap = await startLabImap({ dir: join(root, "imap"), port: IMAP_PORT, users: ["ship", "bob", "eve"] });
  app = await startThunderbird({ thunderbird, root });
  let version;
  ({ client, version } = await app.connect());

  const run = async (body, ...args) => {
    const reply = await client.send("WebDriver:ExecuteAsyncScript", {
      script: `const args = arguments[0]; const done = arguments[arguments.length - 1];
        (async () => { ${COMMON} ${body} })().then((v) => done(JSON.stringify({ v })), (e) => done(JSON.stringify({ error: e + "\\n" + e.stack })));`,
      args: [args]
    });
    const { v, error } = JSON.parse(reply.value);
    if (error) throw new Error(error);
    return v;
  };
  // Runs a script until `good` holds for its answer.
  const until = async (what, good, body, within = 60_000) => {
    const end = Date.now() + within;
    for (;;) {
      const seen = await run(body).catch((err) => ({ error: String(err) }));
      if (!seen.error && good(seen)) return seen;
      if (Date.now() > end) assert.fail(`${what} never happened. Seen last: ${JSON.stringify(seen, null, 1)}`);
      await delay(500);
    }
  };
  const available = (names) => names.filter((n) => n === "Available").length;

  await delay(3_000);
  await run(ADD_OTHER_ACCOUNT, IMAP_PORT, LAB_PASSWORD);
  const eveBefore = await until("Eve's folder list", (t) => t.eve.includes("Sent"), TREE);
  const before = await run(PANE);
  const eveSent = await run(OPEN, "eve", "Sent");
  await installExtension(client);
  pass(`the extension installs in ${version}, next to an account that isn't OceanMail's`);

  const tree = await until("the folder tree with OceanMail's rows",
    (t) => ["ship", "bob"].every((a) => ["Inbox", "Available", "Saved", "Sent", "Drafts"].every((n) => t[a].includes(n))), TREE);
  for (const login of ["ship", "bob"]) {
    assert.equal(available(tree[login]), 1, `one Available row under ${login}`);
    assert.deepEqual(tree[login].slice(0, 3), ["Inbox", "Available", "Saved"], `the order under ${login}: ${tree[login]}`);
  }
  assert.deepEqual(tree.eve, eveBefore.eve, "Eve's folders are as they were");
  assert.equal((await run(PANE)).localFoldersHidden, true);
  pass("each OceanMail account shows Inbox, Available, Saved; the other account is unchanged");

  // Without these the next start stops at a password prompt.
  const logins = ["bob", "eve", "ship"].map((login) => `imap://127.0.0.1 ${login} ${LAB_PASSWORD}`);
  assert.deepEqual(await run(SAVED_LOGINS), logins);
  pass("the OceanMail accounts' passwords are saved for the next start");

  for (const login of ["ship", "bob"]) {
    const seen = await run(OPEN, login, "Available");
    assert.equal(seen.overlay, true);
    assert.match(seen.url, new RegExp(`account=[^&]*${login}`), seen.url);
    assert.equal(seen.accountCentral, false, "Account Central does not show through");
    assert.equal(seen.onTop, true, `the Close button is on top, not ${seen.onTop}`);
  }
  pass("Available opens for its own account, with nothing showing through");

  const inbox = await run(OPEN, "ship", "Inbox");
  assert.equal(inbox.overlay, false);
  for (const id of ["subjectCol", "dateCol", "priorityCol"]) {
    assert.ok(inbox.columns.includes(id), `the Inbox shows ${id}: ${inbox.columns}`);
  }
  assert.ok(!inbox.columns.includes("oceanmailStatus"));
  const sent = await run(OPEN, "ship", "Sent");
  for (const id of ["subjectCol", "dateCol", "priorityCol", "oceanmailStatus"]) {
    assert.ok(sent.columns.includes(id), `Sent shows ${id}: ${sent.columns}`);
  }
  assert.equal(sent.banner, true);
  const details = await run(SENT_DETAILS);
  assert.match(details.url, /accountLogin=ship/);
  assert.equal(details.closed, true);
  const other = await run(OPEN, "eve", "Sent");
  assert.equal(other.banner, false, "no banner in the other account's Sent");
  assert.deepEqual(other.columns, eveSent.columns, "the other account's columns are as they were");
  pass("Table view keeps Thunderbird's columns and adds OceanMail's in OceanMail's folders only");

  await run(OPEN, "ship", "Sent");
  await run(HIDE_COLUMN, "oceanmailStatus");
  await delay(12_000); // the folder sync runs every 10 s
  await run(OPEN, "ship", "Inbox");
  assert.ok(!(await run(OPEN, "ship", "Sent")).columns.includes("oceanmailStatus"), "a hidden column stays hidden");
  pass("a column the user hides stays hidden");

  await run(SET_ENABLED, false);
  const off = await until("a clean mail pane", (p) => p.rows === 0 && p.leftovers.length === 0, PANE);
  assert.equal(off.localFoldersHidden, before.localFoldersHidden, "Local Folders is back");
  assert.doesNotMatch(JSON.stringify(off.columns), /oceanmail/i, "no OceanMail column in any saved layout");
  assert.deepEqual((await run(TREE)).eve, eveBefore.eve);
  pass("turning the extension off leaves Thunderbird's mail pane as it was");

  await run(SET_ENABLED, true);
  await until("OceanMail's rows again", (p) => p.rows === 2, PANE);
  assert.deepEqual(await run(SAVED_LOGINS), logins, "no password is saved twice");
  const again = await run(TREE);
  for (const login of ["ship", "bob"]) {
    assert.deepEqual(again[login].slice(0, 3), ["Inbox", "Available", "Saved"], `the order under ${login}: ${again[login]}`);
    assert.equal(again[login].filter((n) => /Saved/.test(n)).length, 1, "no second Saved folder");
  }
  assert.ok((await run(OPEN, "bob", "Sent")).columns.includes("oceanmailStatus"), "the status column is back");
  assert.ok(!(await run(OPEN, "ship", "Sent")).columns.includes("oceanmailStatus"), "and stays hidden where the user hid it");
  pass("turning it on again gives one Available row and the same Saved folder per account");

  await client.deleteSession().catch(() => {});
} catch (err) {
  const imapLog = await readFile(join(root, "imap/dovecot.log"), "utf8").catch(() => "");
  console.error(`Thunderbird log:\n${app?.child.log()}\nDovecot log:\n${imapLog.slice(-2000)}`);
  throw err;
} finally {
  client?.close();
  await app?.stop();
  await imap?.stop();
  await rm(root, { recursive: true, force: true });
}
