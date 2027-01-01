// CI-only: starts the pinned Thunderbird, headless, with a throwaway profile
// and OceanMail Desktop's own settings, for the live checks that then install
// the extension and work it through Marionette.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { connect } from "./marionette-client.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const need = (name) => {
  if (!process.env[name]) throw new Error(`Set ${name}`);
  return resolve(process.env[name]);
};

export async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  return port;
}

// A child on Windows needs these to open sockets, find its temporary folder
// and load system libraries (#367). Elsewhere they are not set.
const WINDOWS_ENV = ["SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PATHEXT", "ComSpec"];

export const systemEnv = () => Object.fromEntries(WINDOWS_ENV.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));

export function start(command, args, env) {
  const child = spawn(command, args, { env: { ...systemEnv(), PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  // The tail, for an error message; all of it, for a check that reads the
  // whole log (the pairing code never appears in the Station's).
  child.log = () => log.slice(-4000);
  child.fullLog = () => log;
  return child;
}

export async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, "exit");
  child.kill("SIGTERM");
  // A child that ignores SIGTERM is killed after 10 s. Either way this returns
  // only once it has exited, so a restart can take its port and files.
  await Promise.race([gone, delay(10_000).then(() => { child.kill("SIGKILL"); return gone; })]);
}

/**
 * Starts `thunderbird` with its profile under `root`. The returned
 * `connect()` gives a Marionette client in the chrome context.
 */
export async function startThunderbird({ thunderbird, root }) {
  const profile = join(root, "profile");
  await mkdir(profile);
  const port = await freePort();
  await writeFile(join(profile, "user.js"),
    `${await readFile(join(desktop, "packaging/common/oceanmail-user.js"), "utf8")}\nuser_pref("marionette.port", ${port});\n`);
  const child = start(thunderbird, ["--headless", "--no-remote", "--profile", profile, "-marionette", "-remote-allow-system-access"],
    { HOME: root, ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) });
  return {
    child,
    async connect() {
      const client = await connect({ port, timeoutMs: 90_000 });
      const { capabilities = {} } = await client.newSession();
      await client.setContext("chrome");
      return { client, version: `${capabilities.browserName ?? "Thunderbird"} ${capabilities.browserVersion ?? ""}` };
    },
    stop: () => stop(child)
  };
}

/** Installs the extension, or another copy of it named in OCEANMAIL_EXTENSION_DIR. */
export const installExtension = (client) => client.send("Addon:Install", {
  path: resolve(process.env.OCEANMAIL_EXTENSION_DIR || join(desktop, "extension")), temporary: true
});
