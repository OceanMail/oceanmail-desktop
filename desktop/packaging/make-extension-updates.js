#!/usr/bin/env node
// Writes the extension update manifest (updates.json) for one OceanMail
// extension build (Desktop #102; ADR-018 §5 and resolution 3).
//
// Thunderbird checks the extension's `update_url`
// (extension/manifest.json browser_specific_settings.gecko.update_url) on
// its own channel, separate from Thunderbird updates and over real Internet
// only. Until an OceanMail release key exists, the update manifest carries a
// SHA-256 hash of the package (`update_hash: "sha256:<hex>"`) and is served
// over HTTPS; Thunderbird refuses a downloaded package whose hash differs.
//
// This script only writes the file. Hosting and upload are out of scope: the
// update server (updates.oceanmail.fyi) is static files, published elsewhere.
//
// Usage (from desktop/):
//   node packaging/make-extension-updates.js --xpi <package.xpi> --version <x.y.z>
//     [--out <updates.json>] [--base-url <https://.../extension/>]
//
// --version must equal extension/manifest.json's version: the script refuses
// a manifest that would offer a package under the wrong version. The link is
// <base-url><xpi file name>; the base URL defaults to the directory of the
// manifest's update_url, so the package sits next to updates.json.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = /^\d+\.\d+\.\d+$/;

/** Lower-case hex SHA-256 of a byte buffer. */
export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The update manifest object for one package.
 * @param {object} input
 * @param {object} input.manifest - parsed extension/manifest.json
 * @param {string} input.version - the version this package is offered as
 * @param {Uint8Array} input.xpiBytes - the package's bytes
 * @param {string} input.xpiName - the package's file name
 * @param {string} [input.baseUrl] - HTTPS directory URL the package is served from
 */
export function buildUpdatesJson({ manifest, version, xpiBytes, xpiName, baseUrl }) {
  const gecko = manifest?.browser_specific_settings?.gecko;
  if (!gecko || typeof gecko.id !== "string" || !gecko.id) {
    throw new Error("extension manifest has no browser_specific_settings.gecko.id");
  }
  if (typeof version !== "string" || !VERSION.test(version)) {
    throw new Error(`version must be x.y.z, got ${JSON.stringify(version)}`);
  }
  if (version !== manifest.version) {
    throw new Error(`version ${version} disagrees with extension/manifest.json version ${manifest.version}`);
  }
  if (!(xpiBytes instanceof Uint8Array) || xpiBytes.length === 0) {
    throw new Error("the .xpi is empty");
  }
  if (typeof xpiName !== "string" || !/^[A-Za-z0-9._-]+\.xpi$/.test(xpiName)) {
    throw new Error(`package file name must be a plain *.xpi name, got ${JSON.stringify(xpiName)}`);
  }
  const base = new URL(baseUrl ?? new URL(".", gecko.update_url).href);
  if (base.protocol !== "https:") {
    throw new Error(`the package link must be HTTPS, got ${base.protocol}`);
  }
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const update = {
    version,
    update_link: new URL(xpiName, base).href,
    update_hash: `sha256:${sha256Hex(xpiBytes)}`
  };
  if (typeof gecko.strict_min_version === "string") {
    update.applications = { gecko: { strict_min_version: gecko.strict_min_version } };
  }
  return { addons: { [gecko.id]: { updates: [update] } } };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!["--xpi", "--version", "--out", "--base-url"].includes(key) || value === undefined) {
      throw new Error(`unknown or incomplete argument: ${key}`);
    }
    args[key.slice(2)] = value;
  }
  if (!args.xpi || !args.version) throw new Error("--xpi and --version are required");
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const manifest = JSON.parse(readFileSync(join(DESKTOP, "extension", "manifest.json"), "utf8"));
  const updates = buildUpdatesJson({
    manifest,
    version: args.version,
    xpiBytes: readFileSync(args.xpi),
    xpiName: basename(args.xpi),
    baseUrl: args["base-url"]
  });
  const out = args.out ?? join(dirname(args.xpi), "updates.json");
  writeFileSync(out, `${JSON.stringify(updates, null, 2)}\n`);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    console.log(`wrote ${main()}`);
  } catch (err) {
    console.error(`make-extension-updates: ${err.message}`);
    process.exit(1);
  }
}
