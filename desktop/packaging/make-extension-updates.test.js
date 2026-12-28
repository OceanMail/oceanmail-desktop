// Desktop #102: the extension updates.json (ADR-018). The hash is checked
// against a fixed fixture file whose SHA-256 was computed independently
// (sha256sum), so a manifest without the hash, or with a wrong one, fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { buildUpdatesJson, readXpiManifest, sha256Hex } from "./make-extension-updates.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/fixture.xpi", import.meta.url));
const FIXTURE_SHA256 = "340c0ead1ab15bc52c0f3cfaac562f664dda447e3bae869782fbdab7770ab9ae";
const SCRIPT = fileURLToPath(new URL("./make-extension-updates.js", import.meta.url));
const MANIFEST = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const ID = MANIFEST.browser_specific_settings.gecko.id;

const build = (patch = {}) => buildUpdatesJson({
  manifest: MANIFEST, packageManifest: MANIFEST, version: MANIFEST.version, xpiBytes: readFileSync(FIXTURE),
  xpiName: "oceanmail.xpi", ...patch
});

// #353: a small zip writer for test packages. Each entry is { name, data,
// deflate }; deflated entries use bit 3 (sizes in a data descriptor after
// the data), as zip tools that stream do, so the reader must take sizes
// from the central directory.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, deflate = false } of entries) {
    const raw = Buffer.from(data);
    const body = deflate ? deflateRawSync(raw) : raw;
    const nameBytes = Buffer.from(name);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflate ? 8 : 0, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    if (!deflate) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(raw.length, 22);
    }
    local.writeUInt16LE(nameBytes.length, 26);
    const descriptor = Buffer.alloc(deflate ? 16 : 0);
    if (deflate) {
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(body.length, 8);
      descriptor.writeUInt32LE(raw.length, 12);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(deflate ? 8 : 0, 8);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body, descriptor);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + body.length + descriptor.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}
const manifestText = (patch = {}) => JSON.stringify({ ...MANIFEST, ...patch });
const withGeckoId = (id) => ({
  browser_specific_settings: { gecko: { ...MANIFEST.browser_specific_settings.gecko, id } }
});
// A package as web-ext builds it: other files around a deflated manifest.json.
const packageOf = (text, { deflate = true } = {}) => zip([
  { name: "background.js", data: "// background\n", deflate: true },
  { name: "manifest.json", data: text, deflate },
  { name: "space/index.html", data: "<!doctype html>\n" }
]);

test("fixture hash: sha256 of the fixture file matches the independently computed value", () => {
  assert.equal(sha256Hex(readFileSync(FIXTURE)), FIXTURE_SHA256);
});

test("updates.json names the extension ID, version, HTTPS link and sha256: hash", () => {
  const json = build();
  assert.deepEqual(Object.keys(json.addons), [ID]);
  const [update] = json.addons[ID].updates;
  assert.equal(json.addons[ID].updates.length, 1);
  assert.equal(update.version, MANIFEST.version);
  assert.equal(update.update_hash, `sha256:${FIXTURE_SHA256}`);
  // Default link: next to updates.json at the manifest's update_url.
  assert.equal(update.update_link, new URL("oceanmail.xpi", MANIFEST.browser_specific_settings.gecko.update_url).href);
  assert.match(update.update_link, /^https:\/\//);
  assert.equal(update.applications.gecko.strict_min_version, MANIFEST.browser_specific_settings.gecko.strict_min_version);
});

test("a different package gives a different hash: the hash is of the bytes given", () => {
  const other = build({ xpiBytes: new TextEncoder().encode("another package") });
  assert.notEqual(other.addons[ID].updates[0].update_hash, `sha256:${FIXTURE_SHA256}`);
});

test("refuses a version that disagrees with extension/manifest.json", () => {
  assert.throws(() => build({ version: "9.9.9" }), /disagrees with extension\/manifest\.json/);
  assert.throws(() => build({ version: "0.3" }), /x\.y\.z/);
});

test("refuses an empty package, a non-HTTPS link and an odd file name", () => {
  assert.throws(() => build({ xpiBytes: new Uint8Array() }), /empty/);
  assert.throws(() => build({ baseUrl: "http://updates.example/extension/" }), /HTTPS/);
  assert.throws(() => build({ xpiName: "../x.xpi" }), /plain \*\.xpi/);
  assert.throws(() => build({ manifest: { version: MANIFEST.version } }), /gecko\.id/);
});

test("a base URL without a trailing slash still links inside that folder", () => {
  const json = build({ baseUrl: "https://updates.example/extension" });
  assert.equal(json.addons[ID].updates[0].update_link, "https://updates.example/extension/oceanmail.xpi");
});

test("CLI writes updates.json next to a package of this version and exits non-zero on a version mismatch", () => {
  const dir = mkdtempSync(join(tmpdir(), "om-updates-"));
  try {
    // #353: the CLI reads the package's own manifest, so it needs a real zip.
    const bytes = packageOf(manifestText());
    const xpi = join(dir, `oceanmail-${MANIFEST.version}.xpi`);
    writeFileSync(xpi, bytes);
    execFileSync(process.execPath, [SCRIPT, "--xpi", xpi, "--version", MANIFEST.version], { stdio: "pipe" });
    const written = JSON.parse(readFileSync(join(dir, "updates.json"), "utf8"));
    assert.equal(written.addons[ID].updates[0].update_hash, `sha256:${sha256Hex(bytes)}`);
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--xpi", xpi, "--version", "9.9.9", "--out", join(dir, "bad.json")],
        { stdio: "pipe" }),
      (err) => err.status === 1 && /disagrees/.test(String(err.stderr))
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- #353: the package's own manifest.json -------------------------------

test("reads the top-level manifest.json of a package, deflated or stored", () => {
  assert.deepEqual(readXpiManifest(packageOf(manifestText())), MANIFEST);
  assert.deepEqual(readXpiManifest(packageOf(manifestText(), { deflate: false })), MANIFEST);
});

test("refuses an older package offered under the current version", () => {
  const older = readXpiManifest(packageOf(manifestText({ version: "0.0.1" })));
  assert.throws(() => build({ packageManifest: older }),
    new RegExp(`manifest\\.json has version "0\\.0\\.1", not ${MANIFEST.version.replaceAll(".", "\\.")}`));
});

test("refuses a package with another add-on ID, or none", () => {
  const other = readXpiManifest(packageOf(manifestText(withGeckoId("someone-else@example.org"))));
  assert.throws(() => build({ packageManifest: other }), /add-on ID "someone-else@example\.org", not /);
  const { browser_specific_settings: _ignored, ...noId } = MANIFEST;
  assert.throws(() => build({ packageManifest: noId }), /add-on ID undefined, not /);
});

test("refuses a package without a top-level manifest.json, and a build without its manifest", () => {
  const nested = zip([{ name: "extension/manifest.json", data: manifestText() }, { name: "background.js", data: "x" }]);
  assert.throws(() => readXpiManifest(nested), /no manifest\.json at its top level/);
  assert.throws(() => readXpiManifest(zip([{ name: "background.js", data: "x" }])), /no manifest\.json/);
  assert.throws(() => build({ packageManifest: undefined }), /own manifest\.json is missing/);
});

test("refuses bytes that are not a zip, a manifest that is not JSON, and two manifests", () => {
  assert.throws(() => readXpiManifest(readFileSync(FIXTURE)), /not a readable zip archive/);
  assert.throws(() => readXpiManifest(packageOf("{ not json")), /not JSON/);
  const twice = zip([{ name: "manifest.json", data: manifestText() }, { name: "manifest.json", data: manifestText() }]);
  assert.throws(() => readXpiManifest(twice), /more than one manifest\.json/);
});

test("CLI refuses an older package and writes nothing for it", () => {
  const dir = mkdtempSync(join(tmpdir(), "om-updates-"));
  try {
    const xpi = join(dir, "oceanmail-old.xpi");
    writeFileSync(xpi, packageOf(manifestText({ version: "0.0.1" })));
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--xpi", xpi, "--version", MANIFEST.version], { stdio: "pipe" }),
      (err) => err.status === 1 && /has version "0\.0\.1"/.test(String(err.stderr))
    );
    assert.equal(existsSync(join(dir, "updates.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
