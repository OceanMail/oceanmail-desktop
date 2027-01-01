#!/usr/bin/env node
// LIVE check (lab, no radio, no vessel network): the OceanMail theme in the
// pinned Thunderbird, by day and by night. Opens a message from a throwaway
// Dovecot on 127.0.0.1:2143 and measures the contrast of the text a user
// reads around it. Needs `dovecot` 2.3, as mail-pane-live.mjs does.
//
//   OCEANMAIL_THUNDERBIRD_BIN=.../thunderbird node scripts/theme-live.mjs

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile, chown } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { startLabImap } from "./lab-imap.mjs";
import { installExtension, need, startThunderbird } from "./live-desktop.mjs";

const thunderbird = need("OCEANMAIL_THUNDERBIRD_BIN");
const theme = resolve(dirname(fileURLToPath(import.meta.url)), "../packaging/theme");
const IMAP_PORT = 2143;
const MIN_CONTRAST = 4.5; // WCAG AA, normal text

const MESSAGE = `From: Anna <anna@boat2.test>
To: ship@station.test
Subject: Hello from Boat 2
Date: Tue, 29 Dec 2026 07:52:00 -0900
Message-ID: <theme-live@boat2.test>
Content-Type: text/plain

This is Boat 2.
`.replaceAll("\n", "\r\n");

async function deliver(userDir) {
  const { uid, gid } = await stat(userDir);
  for (const name of ["new", "cur", "tmp"]) {
    await mkdir(join(userDir, name), { recursive: true });
    await chown(join(userDir, name), uid, gid);
  }
  const file = join(userDir, "new", "1.theme-live.lab");
  await writeFile(file, MESSAGE);
  await chown(file, uid, gid);
}

const COMMON = `
const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
const win = Services.wm.getMostRecentWindow("mail:3pane");
const tabmail = win.document.getElementById("tabmail");
const pane = tabmail.tabInfo[0].chromeBrowser.contentWindow;
const wait = (ms) => new Promise((r) => win.setTimeout(r, ms));
`;

const OPEN_MESSAGE = `
tabmail.switchToTab(0);
const server = MailServices.accounts.accounts.map((a) => a.incomingServer).find((s) => s.username === "ship");
pane.displayFolder(server.rootFolder.getFolderWithFlags(Ci.nsMsgFolderFlags.Inbox));
await wait(1000);
pane.threadTree.selectedIndex = 0;
await wait(1000);
return pane.messageBrowser.contentDocument.getElementById("expandedsubjectBox").textContent;`;

// The text's colour and the first painted background behind it, through the
// frames up to the window.
const COLOURS = `
Services.prefs.setIntPref("ui.systemUsesDarkTheme", args[0]);
await wait(1500);
const canvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
const rgba = (css) => {
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = css;
  canvas.fillRect(0, 0, 1, 1);
  return [...canvas.getImageData(0, 0, 1, 1).data];
};
const background = (node) => {
  for (let n = node; n; n = n.parentElement || n.ownerDocument.defaultView.browsingContext.embedderElement) {
    const colour = rgba(n.ownerDocument.defaultView.getComputedStyle(n).backgroundColor);
    if (colour[3] === 255) return colour;
  }
  return null;
};
const message = pane.messageBrowser.contentDocument;
const look = (doc, selector) => {
  const node = doc.querySelector(selector);
  if (!node) throw new Error("no " + selector);
  return [selector, { text: rgba(doc.defaultView.getComputedStyle(node).color), background: background(node) }];
};
return {
  toolbar: win.document.documentElement.getAttribute("lwt-toolbar"),
  colours: Object.fromEntries([
    look(message, "#expandedfromBox .recipient-multi-line, #expandedfromBox .recipient-single-line"),
    look(message, "#expandedsubjectBox"),
    look(message, "#dateLabel"),
    look(message, "#hdrReplyButton"),
    look(pane.document, "#threadTree .card-layout .subject, #threadTree .subject-line"),
    look(win.document, ".tabmail-tab:not([selected]) .tab-label")
  ])
};`;

function contrast(a, b) {
  const light = ([r, g, b_]) => [r, g, b_]
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const root = await mkdtemp(join(tmpdir(), "oceanmail-theme-live-"));
await chmod(root, 0o711); // run by root, Dovecot's own accounts must get in
let imap;
let app;
let client;
try {
  imap = await startLabImap({ dir: join(root, "imap"), port: IMAP_PORT, users: ["ship", "bob"] });
  await deliver(join(root, "imap/mail/ship"));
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

  await client.send("Addon:Install", { path: theme, temporary: true });
  await installExtension(client);
  const end = Date.now() + 60_000;
  for (;;) {
    const subject = await run(OPEN_MESSAGE).catch((err) => String(err));
    if (/Hello from Boat 2/.test(subject)) break;
    if (Date.now() > end) assert.fail(`the message never opened: ${subject}`);
    await delay(500);
  }

  for (const [name, dark] of [["light", 0], ["dark", 1]]) {
    const seen = await run(COLOURS, dark);
    assert.equal(seen.toolbar, name, `the ${name} theme is on`);
    for (const [what, { text, background }] of Object.entries(seen.colours)) {
      const ratio = contrast(text, background);
      console.log(`     ${name}: ${what} ${ratio.toFixed(1)}:1`);
      assert.ok(ratio >= MIN_CONTRAST, `${name}: ${what} is ${ratio.toFixed(1)}:1, text ${text} on ${background}`);
    }
    console.log(`PASS the ${name} theme is readable around an open message in ${version}`);
  }
  await client.deleteSession().catch(() => {});
} catch (err) {
  console.error(`Thunderbird log:\n${app?.child.log()}`);
  throw err;
} finally {
  client?.close();
  await app?.stop();
  await imap?.stop();
  await rm(root, { recursive: true, force: true });
}
