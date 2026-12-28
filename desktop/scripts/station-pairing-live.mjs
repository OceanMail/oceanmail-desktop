#!/usr/bin/env node
// LIVE check (lab, no radio, no vessel network): the Station page's pairing
// card worked in the pinned Thunderbird, against a real, built Station over
// its TLS LAN listener on 127.0.0.1.
//
//   OCEANMAIL_STATION_BINARY=.../oceanmail-station \
//   OCEANMAIL_DEVICE_PAIRING_BINARY=.../oceanmail-device-pairing \
//   OCEANMAIL_THUNDERBIRD_BIN=.../thunderbird \
//   node scripts/station-pairing-live.mjs
//
// OCEANMAIL_EXTENSION_DIR names another copy of the extension, if needed.
//
// The other two scripts stop short of this one: station-pairing-integration
// runs the pairing client in Node, and station-trust-live runs one Experiment
// file without the extension. This one installs the extension, opens the
// Station page and presses its buttons: a wrong CA fingerprint, Thunderbird's
// own permission prompt, asking for access, approval on the Station's
// console, revocation, forgetting, and a refusal.
//
// Buttons are pressed from inside the page with Gecko's "handling user input"
// flag set, as a mouse click sets it, because the permission prompt needs it.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { connect } from "./marionette-client.mjs";

const need = (name) => {
  if (!process.env[name]) throw new Error(`Set ${name}`);
  return resolve(process.env[name]);
};
const stationBinary = need("OCEANMAIL_STATION_BINARY");
const pairingBinary = need("OCEANMAIL_DEVICE_PAIRING_BINARY");
const thunderbird = need("OCEANMAIL_THUNDERBIRD_BIN");
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extension = resolve(process.env.OCEANMAIL_EXTENSION_DIR || join(desktop, "extension"));
// The card looks again every 30 s while it waits.
const SEEN_MS = 45_000;
const pass = (words) => console.log(`PASS ${words}`);

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  return port;
}

function start(command, args, env) {
  const child = spawn(command, args, { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  child.log = () => log.slice(-4000);
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, "exit");
  child.kill("SIGTERM");
  await Promise.race([gone, delay(10_000).then(() => child.kill("SIGKILL"))]);
}

// Runs in the page's own process, with chrome rights. One message is one act;
// the reply is the visible text of the pairing card and of the page.
const FRAME_SCRIPT = `
addMessageListener("oceanmail:act", ({ data }) => {
  const reply = { id: data.id };
  try {
    const doc = content.document;
    const card = doc.querySelector(".pairing-card");
    const labelled = (words) => [...(card?.querySelectorAll("label") || [])]
      .find((l) => l.textContent.trim() === words)?.querySelector("input");
    const press = (node) => {
      if (!node) throw new Error("not on the page: " + data.on);
      if (node.disabled) throw new Error("disabled: " + data.on);
      const input = content.windowUtils.setHandlingUserInput(true);
      try { node.click(); } finally { input.destruct(); }
    };
    if (data.act === "fill") {
      const input = labelled(data.on);
      if (!input) throw new Error("not on the page: " + data.on);
      input.value = data.value;
    } else if (data.act === "tick") {
      press(labelled(data.on));
    } else if (data.act === "press") {
      press([...(card?.querySelectorAll("button") || [])].find((b) => b.textContent === data.on));
    }
    reply.card = card?.innerText || "";
    reply.page = doc.body?.innerText || "";
  } catch (err) { reply.error = String(err); }
  sendAsyncMessage("oceanmail:done", reply);
});`;

const OPEN_STATION = `
const tabmail = Services.wm.getMostRecentWindow("mail:3pane").document.getElementById("tabmail");
const { WebExtensionPolicy } = Cu.getGlobalForObject(Services);
const policy = WebExtensionPolicy.getByID("oceanmail@oceanmail.dev");
tabmail.openTab("contentTab", { url: policy.getURL("space/index.html?page=station"),
  linkHandler: "single-page", userContextId: 0,
  triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(policy.getURL("")), {}) });
return "opened";`;

const ACT = `
const [data, frameScript, resolve] = arguments;
const tabmail = Services.wm.getMostRecentWindow("mail:3pane").document.getElementById("tabmail");
const browser = tabmail.selectedBrowser;
const mm = browser.messageManager;
if (!browser.oceanmailLive) {
  browser.oceanmailLive = true;
  mm.loadFrameScript("data:application/javascript;charset=utf-8," + encodeURIComponent(frameScript), false);
}
const onDone = ({ data: reply }) => {
  if (reply.id !== data.id) return;
  mm.removeMessageListener("oceanmail:done", onDone);
  resolve(JSON.stringify(reply));
};
mm.addMessageListener("oceanmail:done", onDone);
mm.sendAsyncMessage("oceanmail:act", data);`;

// Thunderbird's prompt for the Station's address. Returns its words.
const ALLOW = `
const doc = Services.wm.getMostRecentWindow("mail:3pane").document;
const prompt = doc.getElementById("addon-webext-permissions-notification");
if (!prompt?.button) return "";
const words = prompt.textContent + " " + (prompt.getAttribute("label") || "");
prompt.button.click();
return words || "allowed";`;

const root = await mkdtemp(join(tmpdir(), "oceanmail-pairing-live-"));
const stateDb = join(root, "station.db");
const onConsole = (...args) => JSON.parse(execFileSync(pairingBinary, [...args, "--state-db", stateDb], { encoding: "utf8" }));
let station;
let desktopApp;
let client;
try {
  await writeFile(join(root, "postqueue"), "#!/bin/sh\nexit 0\n");
  await chmod(join(root, "postqueue"), 0o700);
  const [httpPort, tlsPort, marionettePort] = [await freePort(), await freePort(), await freePort()];
  station = start(stationBinary, [], {
    HOME: root,
    OCEANMAIL_BIND: `127.0.0.1:${httpPort}`,
    OCEANMAIL_LAN_TLS_BIND: `127.0.0.1:${tlsPort}`,
    OCEANMAIL_TLS_SANS: "127.0.0.1",
    OCEANMAIL_STATE_DB: stateDb,
    OCEANMAIL_POSTQUEUE: join(root, "postqueue")
  });

  const profile = join(root, "profile");
  await mkdir(profile);
  await writeFile(join(profile, "user.js"),
    `${await readFile(join(desktop, "packaging/common/oceanmail-user.js"), "utf8")}\nuser_pref("marionette.port", ${marionettePort});\n`);
  desktopApp = start(thunderbird, ["--headless", "--no-remote", "--profile", profile, "-marionette", "-remote-allow-system-access"],
    { HOME: root, ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) });
  client = await connect({ port: marionettePort, timeoutMs: 90_000 });
  const session = await client.newSession();
  await client.send("Addon:Install", { path: extension, temporary: true });
  await client.setContext("chrome");
  pass(`the extension installs in ${session.capabilities?.browserName ?? "Thunderbird"} ${session.capabilities?.browserVersion ?? ""}`);
  await delay(3_000);
  await client.executeScript(OPEN_STATION);

  let id = 0;
  const act = async (what, on, value) => {
    const reply = await client.send("WebDriver:ExecuteAsyncScript", { script: ACT, args: [{ id: ++id, act: what, on, value }, FRAME_SCRIPT] });
    const seen = JSON.parse(reply.value);
    if (seen.error) throw new Error(seen.error);
    return seen;
  };
  // Waits until the page shows `words`, in the card or in `where`. The style
  // sheet turns some words into capitals, so case doesn't count.
  const shows = async (words, { where = "card", within = 15_000 } = {}) => {
    const until = Date.now() + within;
    let seen;
    for (;;) {
      seen = await act("look");
      if (seen[where].toLowerCase().includes(words.toLowerCase())) return seen;
      if (Date.now() > until) assert.fail(`never showed "${words}". It shows:\n${seen[where]}`);
      await delay(500);
    }
  };
  const allow = async () => {
    for (let i = 0; i < 40; i++) {
      const words = await client.executeScript(ALLOW);
      if (words) return;
      await delay(250);
    }
    assert.fail(`Thunderbird never asked for permission. The card shows:\n${(await act("look")).card}`);
  };
  const enter = async (code, fingerprint) => {
    await shows("Pair with your Station");
    await act("fill", "Station address", `127.0.0.1:${tlsPort}`);
    await act("fill", "Pairing code", code);
    await act("fill", "CA fingerprint", fingerprint);
    await act("press", "Pair");
  };

  await shows("Pair with your Station");
  const first = onConsole("start");
  const wrong = first.ca_sha256.replace(/./, (c) => (c === "0" ? "1" : "0"));
  await enter(first.code, wrong);
  await allow();
  await shows("different certificate authority");
  assert.deepEqual(onConsole("waiting"), []);
  pass("a wrong fingerprint is refused, and the Station got no pairing");

  await act("fill", "CA fingerprint", first.ca_sha256);
  await act("press", "Pair");
  await allow();
  await shows("Waiting for approval");
  pass("the same code still pairs with the right fingerprint, and the card waits");

  await act("tick", "See the Station's status: link, radio and queue");
  await act("tick", "Read this computer's own permissions");
  await act("press", "Ask for this access");
  await shows("Waiting for a Station admin to approve this computer.");
  const [waiting] = onConsole("waiting");
  assert.deepEqual([...waiting.requested_permissions].sort(), ["auth_context_read", "station_status_read"]);
  pass("the Station's console shows what the user asked for");

  onConsole("approve", "--device-id", waiting.device_id, "--permission", "auth_context_read", "--permission", "station_status_read");
  await shows("Permissions granted by the Station: auth_context_read, station_status_read.", { within: SEEN_MS });
  await shows("Station: answering", { where: "page", within: SEEN_MS });
  pass("approval shows on its own, and the status bar says the Station answers");

  onConsole("revoke", "--device-id", waiting.device_id);
  await act("press", "Check permissions");
  await shows("It may have been revoked. Forget this Station");
  await shows("Needs attention");
  assert.doesNotMatch((await act("look")).page, /Station: answering/i);
  await act("press", "Forget this Station");
  await shows("Pair with your Station");
  pass("a revoked computer is told so, and can forget the Station");

  const second = onConsole("start");
  await enter(second.code, second.ca_sha256);
  await allow();
  await shows("Ask for this access");
  onConsole("refuse", "--device-id", onConsole("waiting")[0].device_id);
  await shows("A Station admin refused or removed it.", { within: SEEN_MS });
  pass("a refused computer is told so on its own");

  await client.deleteSession().catch(() => {});
} catch (err) {
  console.error(`Thunderbird log:\n${desktopApp?.log()}\nStation log:\n${station?.log()}`);
  throw err;
} finally {
  client?.close();
  await stop(desktopApp);
  await stop(station);
  await rm(root, { recursive: true, force: true });
}
