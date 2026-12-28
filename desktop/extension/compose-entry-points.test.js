// #13 (M-11 / DT-07): no OceanMail page opens, sends or saves a message
// through compose on its own. The one entry point there was, the Emergency
// view's ordinary-mail fallback, left with the Emergency view (#340,
// ADR-030). This test reads every product source file and allows no call
// that opens, sends or saves a message through compose. A new one (in a
// view, the background, or the privileged Experiments through
// Thunderbird's compose service) fails here and needs its own review.

import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));

// Ways to open, send or save a message through compose.
const COMPOSE_ENTRY = [
  /\bcompose\s*\.\s*(begin\w*|sendMessage|saveMessage)\b/g,
  /\[\s*["'](begin\w*|sendMessage|saveMessage)["']\s*\]/g,
  /\bOpenComposeWindow\w*\b/g,
  /\bmsgComposeService\b|\bnsIMsgComposeService\b|\bMailServices\s*\.\s*compose\b/g,
  /\bSendMessage\s*\(|\bsendMsg\s*\(/g
];

async function productFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "fixtures") continue;
      out.push(...await productFiles(path));
    } else if (/\.(m?js)$/.test(entry.name) && !entry.name.endsWith(".test.js")) {
      out.push(path);
    }
  }
  return out;
}

export function composeEntries(source) {
  const found = [];
  for (const pattern of COMPOSE_ENTRY) {
    for (const m of source.matchAll(pattern)) found.push(m[0].replace(/\s+/g, ""));
  }
  return found;
}

test("no product file opens, sends or saves a message through compose", async () => {
  const entries = [];
  for (const file of await productFiles(ROOT)) {
    for (const call of composeEntries(await readFile(file, "utf8"))) {
      entries.push(`${relative(ROOT, file).split(sep).join("/")}: ${call}`);
    }
  }
  assert.deepEqual(entries, []);
});

test("the scan finds the other ways to open or send compose", () => {
  assert.deepEqual(composeEntries("browser.compose.beginReply(1)"), ["compose.beginReply"]);
  assert.deepEqual(composeEntries("messenger.compose.sendMessage(tab.id)"), ["compose.sendMessage"]);
  assert.deepEqual(composeEntries('browser.compose["beginNew"]()'), ['["beginNew"]']);
  assert.deepEqual(composeEntries("MailServices.compose.OpenComposeWindowWithParams(null, p)"),
    ["OpenComposeWindowWithParams", "MailServices.compose"]);
  assert.deepEqual(composeEntries("const s = Cc[x].getService(Ci.nsIMsgComposeService);"), ["nsIMsgComposeService"]);
  assert.deepEqual(composeEntries("compose.getComposeDetails(tab.id)"), [], "reading a compose window is not opening one");
});
