#!/usr/bin/env node
// LIVE check (lab, no radio, no vessel network): one mail account's Sent
// status and its Available page, in Thunderbird, against a real, built
// Station on 127.0.0.1 and a throwaway Dovecot.
//
//   OCEANMAIL_STATION_BINARY=.../oceanmail-station \
//   OCEANMAIL_DEVICE_PAIRING_BINARY=.../oceanmail-device-pairing \
//   OCEANMAIL_OCP_BINARY=.../oceanmail-ocp \
//   OCEANMAIL_THUNDERBIRD_BIN=.../thunderbird \
//   node scripts/account-status-live.mjs
//
// OCEANMAIL_EXTENSION_DIR names another copy of the extension, and
// OCEANMAIL_SCREENSHOT_DIR a folder for pictures, if wanted. It needs
// `dovecot` 2.3 and a Station with station #891 (message_id in /sent).
//
// Real: the pairing, the account sign-in against Dovecot, the Station's queue
// observer, its submission policy socket, `oceanmail-ocp enqueue`, and every
// answer that Desktop shows. Stood in for: Postfix (a `postqueue` that prints a
// file, and the one policy request Postfix would send), the next hop (its
// custody record is written by hand) and the notice of incoming mail (a row in
// the approval table, because no notice came over a link).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, chmod, chown, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { connect as dial } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { LAB_PASSWORD, startLabImap } from "./lab-imap.mjs";
import { freePort, installExtension, need, start, startThunderbird, stop } from "./live-desktop.mjs";

const stationBinary = need("OCEANMAIL_STATION_BINARY");
const pairingBinary = need("OCEANMAIL_DEVICE_PAIRING_BINARY");
const ocpBinary = need("OCEANMAIL_OCP_BINARY");
const thunderbird = need("OCEANMAIL_THUNDERBIRD_BIN");
const IMAP_PORT = 2143; // the lab port that the extension's accounts use
const pass = (words) => console.log(`PASS ${words}`);

// Runs in a page's own process, with chrome rights: one message, one act.
const FRAME_SCRIPT = `
addMessageListener("oceanmail:act", ({ data }) => {
  const reply = { id: data.id };
  try {
    const doc = content.document;
    const press = (node) => {
      if (!node) throw new Error("not on the page: " + data.on);
      if (node.disabled) throw new Error("disabled: " + data.on);
      const input = content.windowUtils.setHandlingUserInput(true);
      try { node.click(); } finally { input.destruct(); }
    };
    const labelled = (words) => [...doc.querySelectorAll("label")]
      .find((l) => l.textContent.trim() === words)?.querySelector("input");
    if (data.act === "fill") {
      const input = labelled(data.on);
      if (!input) throw new Error("not on the page: " + data.on);
      input.value = data.value;
    } else if (data.act === "tick") press(labelled(data.on));
    else if (data.act === "press") press([...doc.querySelectorAll("button")].find((b) => b.textContent === data.on));
    reply.page = doc.body?.innerText || "";
    reply.url = doc.location.href;
  } catch (err) { reply.error = String(err); }
  sendAsyncMessage("oceanmail:done", reply);
});`;

const COMMON = `
const win = Services.wm.getMostRecentWindow("mail:3pane");
const tabmail = win.document.getElementById("tabmail");
const pane = tabmail.tabInfo[0].chromeBrowser.contentWindow;
const doc = pane.document;
const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
const wait = (ms) => new Promise((r) => win.setTimeout(r, ms));`;

// Works the Station tab, or the account page inside the mail pane.
const ACT = `
const [data, frameScript, where] = args;
const browser = where === "station" ? tabmail.selectedBrowser : doc.getElementById("oceanmailPseudoBrowser");
const mm = browser.messageManager;
if (browser.oceanmailLive !== mm) {
  browser.oceanmailLive = mm;
  mm.loadFrameScript("data:application/javascript;charset=utf-8," + encodeURIComponent(frameScript), false);
}
return new Promise((resolve) => {
  const onDone = ({ data: reply }) => {
    if (reply.id !== data.id) return;
    mm.removeMessageListener("oceanmail:done", onDone);
    resolve(reply);
  };
  mm.addMessageListener("oceanmail:done", onDone);
  mm.sendAsyncMessage("oceanmail:act", data);
});`;

const OPEN_STATION = `
const policy = Cu.getGlobalForObject(Services).WebExtensionPolicy.getByID("oceanmail@oceanmail.dev");
tabmail.openTab("contentTab", { url: policy.getURL("space/index.html?page=station"), linkHandler: "single-page", userContextId: 0,
  triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(policy.getURL("")), {}) });`;

const ALLOW = `
const prompt = win.document.getElementById("addon-webext-permissions-notification");
if (!prompt?.button) return false;
prompt.button.click();
return true;`;

// Opens a folder of the account "ship" by a click on its row.
const OPEN_FOLDER = `
tabmail.switchToTab(0);
const row = [...doc.querySelectorAll("#folderTree li[data-server-key]")]
  .filter((li) => MailServices.accounts.getIncomingServer(li.dataset.serverKey)?.username === "ship")
  .flatMap((li) => [...li.querySelector("ul")?.children || []]).find((li) => (li.name || li.innerText.trim()) === args[0]);
if (!row) return false;
row.querySelector(".container").click();
await wait(1500);
return true;`;

const COLUMN = `
const view = pane.gDBView;
const handler = view && [...Array(view.rowCount).keys()].map((i) => {
  const hdr = view.getMsgHdrAt(i);
  return [hdr.mime2DecodedSubject, view.cellTextForColumn(i, "oceanmailStatus")];
});
return Object.fromEntries(handler || []);`;

const root = await mkdtemp(join(tmpdir(), "oceanmail-account-live-"));
await chmod(root, 0o711); // run by root, Dovecot's own accounts must get in
const stateDb = join(root, "station.db");
const spool = join(root, "ocp");
const queueFile = join(root, "queue.json");
const policySocket = join(root, "policy.sock");
const onConsole = (...args) => JSON.parse(execFileSync(pairingBinary, [...args, "--state-db", stateDb], { encoding: "utf8" }));
let imap;
let station;
let desktopApp;
let client;

const SENT = [
  { subject: "Position report", id: "position@ship.test", queueId: "4bQ1zX0abcz1" },
  { subject: "Parts order", id: "parts@ship.test", queueId: "4bQ1zX0abcz2" }
];
const eml = ({ subject, id }) => `From: ship@station.test\r\nTo: agent@example.test\r\nSubject: ${subject}\r\n` +
  `Message-ID: <${id}>\r\nDate: ${new Date().toUTCString()}\r\n\r\nLab message.\r\n`;

// Postfix's mail queue as the Station's observer reads it.
const arrival = Math.floor(Date.now() / 1000);
const setQueue = (messages) => writeFile(queueFile, messages.map((m) => `${JSON.stringify({ queue_name: "active", queue_id: m.queueId,
  arrival_time: arrival, message_size: 400, sender: "ship@station.test", recipients: [{ address: "agent@example.test" }] })}\n`).join(""));

// What Postfix tells the policy service when `login` ends a message.
function submitted(login, queueId) {
  return new Promise((resolve, reject) => {
    const socket = dial(policySocket, () => socket.write(
      `request=smtpd_access_policy\nprotocol_state=END-OF-MESSAGE\nqueue_id=${queueId}\nsasl_username=${login}\nsasl_method=PLAIN\n\n`));
    socket.once("data", (d) => { socket.end(); resolve(String(d)); });
    socket.once("error", reject);
  });
}

try {
  const sentDir = join(root, "imap/mail/ship/.Sent");
  for (const part of ["cur", "new", "tmp"]) await mkdir(join(sentDir, part), { recursive: true });
  for (const [i, m] of SENT.entries()) await writeFile(join(sentDir, "cur", `170000000${i}.M${i}.lab:2,S`), eml(m));
  if (process.getuid() === 0) {
    for (const path of [sentDir, ...(await readdir(sentDir, { recursive: true })).map((p) => join(sentDir, p))]) await chown(path, 65534, 65534);
  }
  imap = await startLabImap({ dir: join(root, "imap"), port: IMAP_PORT, users: ["ship", "bob"] });

  await writeFile(join(root, "postqueue"), `#!/bin/sh\nexec cat '${queueFile}'\n`);
  await chmod(join(root, "postqueue"), 0o700);
  await setQueue(SENT);
  await mkdir(join(spool, "state"), { recursive: true });
  const [httpPort, tlsPort] = [await freePort(), await freePort()];
  station = start(stationBinary, [], {
    HOME: root,
    OCEANMAIL_BIND: `127.0.0.1:${httpPort}`,
    OCEANMAIL_LAN_TLS_BIND: `127.0.0.1:${tlsPort}`,
    OCEANMAIL_TLS_SANS: "127.0.0.1",
    OCEANMAIL_STATE_DB: stateDb,
    OCEANMAIL_POSTQUEUE: join(root, "postqueue"),
    OCEANMAIL_QUEUE_POLL_SECONDS: "1",
    OCEANMAIL_IMAP_VERIFY_ADDR: `127.0.0.1:${IMAP_PORT}`,
    OCEANMAIL_SUBMISSION_POLICY_SOCKET: policySocket,
    OCEANMAIL_POSTFIX_UID: String(process.getuid()),
    OCEANMAIL_OCP_STATE_DIR: join(spool, "state"),
    OCEANMAIL_STATION_CONF: join(root, "none.conf")
  });
  await delay(1_500);
  for (const m of SENT) assert.match(await submitted("ship", m.queueId), /action=DUNNO/);

  const db = new DatabaseSync(stateDb);
  db.exec("PRAGMA busy_timeout = 5000");
  const notice = (n, sender, bytes, attachments) => {
    const fingerprint = String(n).repeat(32);
    db.prepare("INSERT INTO delivery_approval_items (account_id, fingerprint, record_json) VALUES ('ship', ?, ?)").run(fingerprint,
      JSON.stringify({ notice: { sender, message_bytes: bytes, attachment_bytes: attachments }, history: [{ state: "notice_received" }] }));
    db.prepare("INSERT INTO delivery_approval_evidence (account_id, fingerprint, to_state, at_unix) VALUES ('ship', ?, 'notice_received', ?)")
      .run(fingerprint, arrival);
  };

  desktopApp = await startThunderbird({ thunderbird, root });
  let version;
  ({ client, version } = await desktopApp.connect());
  await installExtension(client);
  pass(`the extension installs in ${version}`);
  await delay(3_000);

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
  let id = 0;
  const act = async (where, what, on, value) => {
    const seen = await run(ACT, { id: ++id, act: what, on, value }, FRAME_SCRIPT, where);
    if (seen.error) throw new Error(seen.error);
    return seen;
  };
  const until = async (what, look, good, within = 30_000) => {
    const end = Date.now() + within;
    for (;;) {
      const seen = await look().catch((err) => String(err));
      if (good(seen)) return seen;
      if (Date.now() > end) assert.fail(`${what} never happened. Seen last: ${JSON.stringify(seen, null, 1)}`);
      await delay(500);
    }
  };
  // The style sheet turns some words into capitals, so case doesn't count.
  const shows = (where, words, within) => until(`"${words}" on the ${where} page`, () => act(where, "look"),
    (seen) => seen.page?.toLowerCase().includes(words.toLowerCase()), within);
  const picture = async (name) => {
    if (!process.env.OCEANMAIL_SCREENSHOT_DIR) return;
    await mkdir(process.env.OCEANMAIL_SCREENSHOT_DIR, { recursive: true });
    const { value } = await client.send("WebDriver:TakeScreenshot", { full: false });
    await writeFile(join(process.env.OCEANMAIL_SCREENSHOT_DIR, `${name}.png`), Buffer.from(value, "base64"));
  };
  const openFolder = (name) => until(`the folder ${name}`, () => run(OPEN_FOLDER, name), (ok) => ok === true, 60_000);
  const column = (good, within) => until("the Sent column", () => run(COLUMN), good, within);

  await openFolder("Available");
  await shows("account", "not paired with a Station");
  await picture("1-available-not-paired");
  pass("Available before pairing says why it is empty, with no sample mail");

  await run(OPEN_STATION);
  const code = onConsole("start");
  await shows("station", "Pair with your Station");
  await act("station", "fill", "Station address", `127.0.0.1:${tlsPort}`);
  await act("station", "fill", "Pairing code", code.code);
  await act("station", "fill", "CA fingerprint", code.ca_sha256);
  await act("station", "press", "Pair");
  await until("Thunderbird's permission prompt", () => run(ALLOW), (ok) => ok === true);
  await shows("station", "Ask for this access");
  await act("station", "tick", "Read this computer's own permissions");
  await act("station", "press", "Ask for this access");
  await shows("station", "Waiting for a Station admin to approve this computer.");
  onConsole("approve", "--device-id", onConsole("waiting")[0].device_id, "--permission", "auth_context_read");
  await shows("station", "Permissions granted by the Station", 45_000);
  pass("the computer pairs, and a Station admin approves it");

  await openFolder("Sent");
  await column((c) => /No access at the Station/.test(c["Position report"]), 90_000);
  await picture("2-sent-not-signed-in");
  await openFolder("Available");
  await shows("account", "not signed in to the Station yet");
  await picture("3-available-sign-in");
  await act("account", "fill", "Mail password", "wrong-password");
  await act("account", "press", "Sign in");
  await shows("account", "did not accept that password");
  await act("account", "fill", "Mail password", LAB_PASSWORD);
  await act("account", "press", "Sign in");
  await shows("account", "lists no mail for this account here");
  // The Station makes the approval tables on the first read.
  notice(1, "harbor@example.test", 4200, []);
  notice(2, "family@example.test", 58_000, [51_000]);
  await act("account", "press", "Refresh");
  const list = (await shows("account", "harbor@example.test")).page;
  assert.match(list, /family@example\.test/);
  assert.doesNotMatch(list, /demo|sample/i);
  await picture("4-available-list");
  pass("a wrong mail password is refused; the right one shows the account's waiting mail");

  await act("account", "press", "Download");
  await shows("account", "The Station will download the mail from");
  const states = () => db.prepare("SELECT to_state FROM delivery_approval_evidence WHERE account_id = 'ship' ORDER BY seq").all().map((r) => r.to_state);
  assert.deepEqual(states(), ["notice_received", "notice_received", "approved"]);
  await act("account", "press", "Decline");
  await act("account", "press", "Decline for good");
  await shows("account", "is declined.");
  await picture("5-available-chosen");
  pass("Download and Decline reach the Station's own record");

  await openFolder("Sent");
  await column((c) => c["Position report"] === "Not reported by the Station", 90_000);
  // Postfix hands both to the link: they wait for the radio.
  for (const m of SENT) {
    execFileSync(ocpBinary, ["enqueue", "--queue-id", m.queueId, spool, "wkrp", "ship@station.test", "agent@example.test"], { input: eml(m) });
  }
  await setQueue([]);
  const queued = await column((c) => c["Position report"] === "Queued", 90_000);
  assert.equal(queued["Parts order"], "Queued");
  await picture("6-sent-queued");
  pass("mail that waits for the radio link reads Queued beside the message");

  // The next hop stores the first one.
  const out = join(spool, "out/wkrp");
  const marker = (await Promise.all((await readdir(out)).filter((n) => n.endsWith(".qid"))
    .map(async (n) => [n, (await readFile(join(out, n), "utf8")).trim()]))).find(([, q]) => q === SENT[0].queueId)[0];
  const name = marker.slice(1, -".qid".length);
  await mkdir(join(spool, "sent/wkrp"), { recursive: true });
  await appendFile(join(spool, "state/custody-received.jsonl"), `${JSON.stringify({ peer: "wkrp", name, fp: "ab".repeat(16), status: 0,
    message_id: `<${SENT[0].id}>`, queue_id: SENT[0].queueId, enqueued_at_unix: Math.floor(Number(name.split("-")[0]) / 1000), ts: Date.now() / 1000 })}\n`);
  await rename(join(out, name), join(spool, "sent/wkrp", name));
  await rm(join(out, marker));
  const moved = await column((c) => c["Position report"] === "In Transit", 90_000);
  assert.equal(moved["Parts order"], "Queued");
  await picture("7-sent-in-transit");
  pass("once the next hop stored it, the message reads In Transit; the other stays Queued");

  await run(`doc.getElementById("oceanmailSentBanner").querySelector("button").click(); await wait(1500);`);
  const page = (await shows("account", "At the Station (1)")).page;
  assert.match(page, /In Transit/i);
  assert.match(page, /position@ship\.test/);
  assert.doesNotMatch(page, /demo|sample|delivered/i);
  await picture("8-sent-status-page");
  pass("the Sent status page lists the same two messages and nothing else");

  await act("account", "press", "Sign this account out of the Station");
  await shows("account", "not signed in to the Station yet");
  pass("signing the account out takes its mail information away");
  assert.ok(!station.log().includes(LAB_PASSWORD) && !desktopApp.child.log().includes(LAB_PASSWORD), "no password in a log");
  const stored = await readFile(stateDb, "latin1");
  assert.ok(!stored.includes(LAB_PASSWORD), "no password in the Station's database");
  pass("the mail password is in neither log and not in the Station's database");

  await client.deleteSession().catch(() => {});
} catch (err) {
  console.error(`Thunderbird log:\n${desktopApp?.child.log()}\nStation log:\n${station?.log()}`);
  throw err;
} finally {
  client?.close();
  await desktopApp?.stop();
  await stop(station);
  await imap?.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
