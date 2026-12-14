#!/usr/bin/env node
// Writes the Thunderbird updater's update.xml for one ESR step (Desktop #103;
// ADR-018 §1-2). Tooling only: the update server (Desktop #45) is still an
// open decision, and this script makes no network call and uploads nothing.
//
// ADR-018: the packaged Thunderbird keeps Mozilla's updater, unchanged, and
// `AppUpdateURL` points it at the OceanMail update server, which answers with
// Mozilla's own update description naming Mozilla's signed MARs (relayed or
// mirrored, never rebuilt). The updater checks Mozilla's MAR signature with
// keys built into the program, so this file cannot make it run other code.
//
// Format: what Mozilla's update server (Balrog, "apprelease" v4+ blobs) sends
// and what the updater parses (toolkit/mozapps/update/UpdateService.sys.mjs):
//
//   <?xml version="1.0"?>
//   <updates>
//     <update type="minor" displayVersion="153.9.0esr" appVersion="153.9.0"
//             platformVersion="153.9.0" buildID="20261201000000" detailsURL="...">
//       <patch type="complete" URL="..." hashFunction="sha512" hashValue="..." size="..."/>
//       <patch type="partial" URL="..." hashFunction="sha512" hashValue="..." size="..."/>
//     </update>
//   </updates>
//
// The root must be <updates>; an <update> needs at least one <patch>; a patch
// of size 0 is dropped by the updater, so it is refused here. A partial MAR
// applies only to the one build it was made from (`--from`), so one file is
// written per source version.
//
// Usage (from desktop/):
//   node packaging/make-update-xml.js --from 153.8.0esr --to 153.9.0esr \
//     --build-id 20261201000000 \
//     --complete-url <https://...complete.mar> --complete-size <bytes> --complete-sha512 <hex> \
//     [--partial-url <https://...partial.mar> --partial-size <bytes> --partial-sha512 <hex>] \
//     [--details-url <https://...>] [--out update.xml]
//
// --to must be the ESR version packaging pins (scripts/fetch-thunderbird.sh
// VERSION), so the file never offers a build the extension was not tested on.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const ESR = /^(\d+)\.(\d+)\.(\d+)esr$/;
const BUILD_ID = /^\d{14}$/;
const SHA512 = /^[0-9a-f]{128}$/;

/** The ESR version packaging downloads (scripts/fetch-thunderbird.sh). */
export function pinnedEsrVersion(text = readFileSync(join(DESKTOP, "scripts", "fetch-thunderbird.sh"), "utf8")) {
  const m = /^VERSION="([^"]+)"$/m.exec(text);
  if (!m || !ESR.test(m[1])) throw new Error("scripts/fetch-thunderbird.sh has no VERSION=\"x.y.zesr\" line");
  return m[1];
}

function esrParts(name, value) {
  const m = ESR.exec(value ?? "");
  if (!m) throw new Error(`${name} must be an ESR version like 153.9.0esr, got ${JSON.stringify(value)}`);
  return m.slice(1).map(Number);
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

const escapeAttr = (v) => String(v)
  .replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function httpsUrl(name, value) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} is not a URL`); }
  if (url.protocol !== "https:") throw new Error(`${name} must be HTTPS`);
  return url.href;
}

function patch(type, p) {
  if (!p) return null;
  // Decimal digits only: Number() would also take "0x10", "1e3" or " 16 ".
  const sizeText = String(p.size);
  const size = Number(sizeText);
  if (!/^[1-9]\d*$/.test(sizeText) || !Number.isSafeInteger(size)) {
    throw new Error(`${type} size must be a positive whole number of bytes in decimal digits`);
  }
  const hash = String(p.sha512 ?? "").toLowerCase();
  if (!SHA512.test(hash)) throw new Error(`${type} sha512 must be 128 hex characters`);
  return { type, URL: httpsUrl(`${type} URL`, p.url), hashFunction: "sha512", hashValue: hash, size: String(size) };
}

/**
 * update.xml text for one step from `from` to `to`.
 * @param {object} input
 * @param {string} input.from - the build the partial applies to, e.g. 153.8.0esr
 * @param {string} input.to - the offered build; must equal `pinned`
 * @param {string} input.pinned - the ESR version packaging pins
 * @param {string} input.buildID - the offered build's 14-digit build ID
 * @param {{url: string, size: number|string, sha512: string}} input.complete
 * @param {{url: string, size: number|string, sha512: string}} [input.partial]
 * @param {string} [input.detailsURL]
 */
export function buildUpdateXml({ from, to, pinned, buildID, complete, partial, detailsURL }) {
  const fromParts = esrParts("from", from);
  const toParts = esrParts("to", to);
  if (to !== pinned) throw new Error(`to ${to} is not the pinned ESR ${pinned}`);
  if (compare(toParts, fromParts) <= 0) throw new Error(`to ${to} must be newer than from ${from}`);
  if (!BUILD_ID.test(buildID ?? "")) throw new Error("buildID must be 14 digits");
  if (!complete) throw new Error("a complete MAR is required");
  const patches = [patch("complete", complete), patch("partial", partial)].filter(Boolean);
  const appVersion = to.replace(/esr$/, "");
  const update = [
    ["type", toParts[0] === fromParts[0] ? "minor" : "major"],
    ["displayVersion", to],
    ["appVersion", appVersion],
    ["platformVersion", appVersion],
    ["buildID", buildID]
  ];
  if (detailsURL !== undefined) update.push(["detailsURL", httpsUrl("detailsURL", detailsURL)]);
  const attrs = (pairs) => pairs.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join("");
  return [
    '<?xml version="1.0"?>',
    "<updates>",
    `  <update${attrs(update)}>`,
    ...patches.map((p) => `    <patch${attrs(Object.entries(p))}/>`),
    "  </update>",
    "</updates>",
    ""
  ].join("\n");
}

const FLAGS = {
  "--from": "from", "--to": "to", "--build-id": "buildID", "--details-url": "detailsURL", "--out": "out",
  "--complete-url": "complete.url", "--complete-size": "complete.size", "--complete-sha512": "complete.sha512",
  "--partial-url": "partial.url", "--partial-size": "partial.size", "--partial-sha512": "partial.sha512"
};

export function parseArgs(argv) {
  const args = {};
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 2) {
    const key = FLAGS[argv[i]];
    if (!key || argv[i + 1] === undefined) throw new Error(`unknown or incomplete argument: ${argv[i]}`);
    if (seen.has(argv[i])) throw new Error(`${argv[i]} is given more than once`);
    seen.add(argv[i]);
    const [head, tail] = key.split(".");
    if (tail) (args[head] ??= {})[tail] = argv[i + 1];
    else args[head] = argv[i + 1];
  }
  for (const group of ["complete", "partial"]) {
    if (args[group] && Object.keys(args[group]).length !== 3) {
      throw new Error(`--${group}-url, --${group}-size and --${group}-sha512 go together`);
    }
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const { out = "update.xml", ...args } = parseArgs(argv);
  writeFileSync(out, buildUpdateXml({ ...args, pinned: pinnedEsrVersion() }));
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    console.log(`wrote ${main()}`);
  } catch (err) {
    console.error(`make-update-xml: ${err.message}`);
    process.exit(1);
  }
}
