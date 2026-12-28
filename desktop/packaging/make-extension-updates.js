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
// --version must equal extension/manifest.json's version, and the package's
// own manifest.json (read from inside the .xpi) must carry that version and
// the same add-on ID (#353): the script refuses a manifest that would offer a
// package under the wrong version, such as an older build. The link is
// <base-url><xpi file name>; the base URL defaults to the directory of the
// manifest's update_url, so the package sits next to updates.json.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = /^\d+\.\d+\.\d+$/;

/** Lower-case hex SHA-256 of a byte buffer. */
export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// A .xpi is a zip archive. Only what is needed to read its top-level
// manifest.json is implemented: the central directory, stored or deflated
// entries, no ZIP64, no encryption. Anything else is refused, not guessed.
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function notZip(why) {
  return new Error(`the .xpi is not a readable zip archive (${why})`);
}

/**
 * The parsed manifest.json at the top of a .xpi package.
 * @param {Uint8Array} xpiBytes
 * @returns {object}
 */
export function readXpiManifest(xpiBytes) {
  const bytes = Buffer.from(xpiBytes.buffer, xpiBytes.byteOffset, xpiBytes.byteLength);
  let eocd = -1;
  for (let at = bytes.length - 22; at >= 0 && at >= bytes.length - 22 - 0xffff; at--) {
    if (bytes.readUInt32LE(at) === EOCD) { eocd = at; break; }
  }
  if (eocd < 0) throw notZip("no end of central directory");
  const entries = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff || cdOffset + cdSize > eocd) throw notZip("ZIP64 or a bad central directory");
  const found = [];
  for (let at = cdOffset, i = 0; i < entries; i++) {
    if (at + 46 > eocd || bytes.readUInt32LE(at) !== CENTRAL) throw notZip("bad central directory entry");
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    if (name === "manifest.json") {
      found.push({
        flags: bytes.readUInt16LE(at + 8), method: bytes.readUInt16LE(at + 10),
        size: bytes.readUInt32LE(at + 20), length: bytes.readUInt32LE(at + 24), local: bytes.readUInt32LE(at + 42)
      });
    }
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  if (found.length === 0) throw new Error("the .xpi has no manifest.json at its top level");
  if (found.length > 1) throw new Error("the .xpi has more than one manifest.json at its top level");
  const [entry] = found;
  if (entry.flags & 1) throw notZip("manifest.json is encrypted");
  const at = entry.local;
  if (at + 30 > cdOffset || bytes.readUInt32LE(at) !== LOCAL) throw notZip("bad local header");
  const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
  if (start + entry.size > cdOffset) throw notZip("manifest.json runs past its data");
  const stored = bytes.subarray(start, start + entry.size);
  let data;
  if (entry.method === 0) data = stored;
  else if (entry.method === 8) {
    try { data = inflateRawSync(stored); } catch { throw notZip("manifest.json does not inflate"); }
  } else throw notZip(`manifest.json uses compression method ${entry.method}`);
  if (data.length !== entry.length) throw notZip("manifest.json has the wrong size");
  try {
    return JSON.parse(data.toString("utf8"));
  } catch {
    throw new Error("manifest.json in the .xpi is not JSON");
  }
}

/**
 * The update manifest object for one package.
 * @param {object} input
 * @param {object} input.manifest - parsed extension/manifest.json
 * @param {object} input.packageManifest - the manifest.json inside the .xpi
 * @param {string} input.version - the version this package is offered as
 * @param {Uint8Array} input.xpiBytes - the package's bytes
 * @param {string} input.xpiName - the package's file name
 * @param {string} [input.baseUrl] - HTTPS directory URL the package is served from
 */
export function buildUpdatesJson({ manifest, packageManifest, version, xpiBytes, xpiName, baseUrl }) {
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
  // #353: the package itself must be the build it is offered as.
  if (!packageManifest || typeof packageManifest !== "object") {
    throw new Error("the .xpi's own manifest.json is missing");
  }
  if (packageManifest.version !== version) {
    throw new Error(`the .xpi's manifest.json has version ${JSON.stringify(packageManifest.version)}, not ${version}`);
  }
  const packageId = packageManifest.browser_specific_settings?.gecko?.id;
  if (packageId !== gecko.id) {
    throw new Error(`the .xpi's manifest.json has add-on ID ${JSON.stringify(packageId)}, not ${gecko.id}`);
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
  const xpiBytes = readFileSync(args.xpi);
  const updates = buildUpdatesJson({
    manifest,
    packageManifest: readXpiManifest(xpiBytes),
    version: args.version,
    xpiBytes,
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
