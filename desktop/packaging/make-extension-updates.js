#!/usr/bin/env node
// Write the extension update manifest (updates.json) for one OceanMail
// Desktop build (ADR-018, desktop #102). The update server hosts the file at
// the manifest's `update_url`; hosting and upload are out of scope here.
//
// Usage (from desktop/):
//   node packaging/make-extension-updates.js --xpi <file.xpi> --version <x.y.z>
//     [--link <https URL of the .xpi>] [--manifest extension/manifest.json]
//     [--out updates.json]
//
// `--version` must equal `version` in the extension manifest, so a build
// can't publish an update manifest for a different version than it packed.
// Without `--link`, the .xpi is expected next to updates.json on the update
// server: `oceanmail-<version>.xpi` resolved against `update_url`.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Build the updates.json object for one .xpi.
 * @param {object} p
 * @param {Uint8Array} p.xpi - the packed extension, as served
 * @param {string} p.version - the version being published
 * @param {object} p.manifest - the parsed extension manifest.json
 * @param {string} [p.link] - https URL the .xpi will be served from
 * @returns {object} the updates.json content
 */
export function buildExtensionUpdates({ xpi, version, manifest, link }) {
  const gecko = manifest?.browser_specific_settings?.gecko;
  const id = gecko?.id;
  if (!id) throw new Error("manifest has no browser_specific_settings.gecko.id");
  if (typeof version !== "string" || version === "") throw new Error("version is required");
  if (version !== manifest.version) {
    throw new Error(`version ${version} does not match manifest.json version ${manifest.version}`);
  }
  if (!(xpi instanceof Uint8Array) || xpi.length === 0) throw new Error("xpi is empty");

  let updateLink = link;
  if (updateLink === undefined) {
    if (!gecko.update_url) throw new Error("no --link and no update_url in manifest.json");
    updateLink = new URL(`oceanmail-${version}.xpi`, gecko.update_url).href;
  }
  if (new URL(updateLink).protocol !== "https:") throw new Error(`update link must be https: ${updateLink}`);

  const update = {
    version,
    update_link: updateLink,
    update_hash: `sha256:${createHash("sha256").update(xpi).digest("hex")}`
  };
  if (gecko.strict_min_version) {
    update.applications = { gecko: { strict_min_version: gecko.strict_min_version } };
  }
  return { addons: { [id]: { updates: [update] } } };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!["--xpi", "--version", "--link", "--manifest", "--out"].includes(key) || value === undefined) {
      throw new Error(`unexpected argument ${key ?? ""}`);
    }
    out[key.slice(2)] = value;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.xpi || !args.version) {
    throw new Error("usage: make-extension-updates.js --xpi <file> --version <x.y.z> [--link URL] [--manifest file] [--out file]");
  }
  const manifestPath = args.manifest ?? fileURLToPath(new URL("../extension/manifest.json", import.meta.url));
  const updates = buildExtensionUpdates({
    xpi: readFileSync(args.xpi),
    version: args.version,
    manifest: JSON.parse(readFileSync(manifestPath, "utf8")),
    link: args.link
  });
  const out = args.out ?? "updates.json";
  writeFileSync(out, `${JSON.stringify(updates, null, 2)}\n`);
  const [entry] = Object.values(updates.addons)[0].updates;
  console.log(`wrote ${out}: ${entry.version} ${entry.update_hash}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (e) {
    console.error(`make-extension-updates: ${e.message}`);
    process.exit(1);
  }
}
