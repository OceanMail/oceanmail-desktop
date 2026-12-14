// Desktop #102: the extension updates.json (ADR-018). The hash is checked
// against a fixed fixture file whose SHA-256 was computed independently
// (sha256sum), so a manifest without the hash, or with a wrong one, fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildUpdatesJson, sha256Hex } from "./make-extension-updates.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/fixture.xpi", import.meta.url));
const FIXTURE_SHA256 = "340c0ead1ab15bc52c0f3cfaac562f664dda447e3bae869782fbdab7770ab9ae";
const SCRIPT = fileURLToPath(new URL("./make-extension-updates.js", import.meta.url));
const MANIFEST = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const ID = MANIFEST.browser_specific_settings.gecko.id;

const build = (patch = {}) => buildUpdatesJson({
  manifest: MANIFEST, version: MANIFEST.version, xpiBytes: readFileSync(FIXTURE), xpiName: "oceanmail.xpi",
  ...patch
});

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

test("CLI writes updates.json next to the package and exits non-zero on a version mismatch", () => {
  const dir = mkdtempSync(join(tmpdir(), "om-updates-"));
  try {
    const xpi = join(dir, `oceanmail-${MANIFEST.version}.xpi`);
    copyFileSync(FIXTURE, xpi);
    execFileSync(process.execPath, [SCRIPT, "--xpi", xpi, "--version", MANIFEST.version], { stdio: "pipe" });
    const written = JSON.parse(readFileSync(join(dir, "updates.json"), "utf8"));
    assert.equal(written.addons[ID].updates[0].update_hash, `sha256:${FIXTURE_SHA256}`);
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--xpi", xpi, "--version", "9.9.9", "--out", join(dir, "bad.json")],
        { stdio: "pipe" }),
      (err) => err.status === 1 && /disagrees/.test(String(err.stderr))
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
