import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildExtensionUpdates } from "./make-extension-updates.js";

// STATIC / UNIT: the update manifest for one build (#102). The fixture .xpi
// is a few bytes of text; its SHA-256 below was computed independently with
// `sha256sum packaging/fixtures/extension-update-fixture.xpi`.
const FIXTURE = fileURLToPath(new URL("./fixtures/extension-update-fixture.xpi", import.meta.url));
const FIXTURE_SHA256 = "a7736378cef7e0f56179a777f201b9f7874e1eba20a14f9bf292423ddbf5a58d";
const SCRIPT = fileURLToPath(new URL("./make-extension-updates.js", import.meta.url));
const MANIFEST = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const ID = MANIFEST.browser_specific_settings.gecko.id;

test("updates.json names the extension, version, link and the .xpi's sha256", () => {
  const xpi = readFileSync(FIXTURE);
  const link = "https://updates.oceanmail.fyi/extension/oceanmail-test.xpi";
  const out = buildExtensionUpdates({ xpi, version: MANIFEST.version, manifest: MANIFEST, link });
  assert.deepEqual(Object.keys(out.addons), [ID]);
  const [update, ...rest] = out.addons[ID].updates;
  assert.equal(rest.length, 0);
  assert.equal(update.version, MANIFEST.version);
  assert.equal(update.update_link, link);
  assert.equal(update.update_hash, `sha256:${FIXTURE_SHA256}`);
  assert.deepEqual(update.applications, {
    gecko: { strict_min_version: MANIFEST.browser_specific_settings.gecko.strict_min_version }
  });
});

test("without a link, the .xpi is expected next to update_url", () => {
  const out = buildExtensionUpdates({ xpi: readFileSync(FIXTURE), version: MANIFEST.version, manifest: MANIFEST });
  const expected = new URL(`oceanmail-${MANIFEST.version}.xpi`, MANIFEST.browser_specific_settings.gecko.update_url).href;
  assert.equal(out.addons[ID].updates[0].update_link, expected);
  assert.ok(expected.startsWith("https://"));
});

test("a version that disagrees with manifest.json is refused", () => {
  const xpi = readFileSync(FIXTURE);
  for (const version of ["0.0.1", `${MANIFEST.version}.1`, `v${MANIFEST.version}`, ""]) {
    assert.throws(() => buildExtensionUpdates({ xpi, version, manifest: MANIFEST }), /version/, JSON.stringify(version));
  }
});

test("an empty .xpi, a non-https link or a manifest without an id is refused", () => {
  const xpi = readFileSync(FIXTURE);
  const version = MANIFEST.version;
  assert.throws(() => buildExtensionUpdates({ xpi: new Uint8Array(), version, manifest: MANIFEST }), /empty/);
  assert.throws(
    () => buildExtensionUpdates({ xpi, version, manifest: MANIFEST, link: "http://updates.oceanmail.fyi/x.xpi" }),
    /https/
  );
  assert.throws(() => buildExtensionUpdates({ xpi, version, manifest: { version } }), /gecko\.id/);
});

test("the command line writes updates.json and refuses a mismatched version", () => {
  const dir = mkdtempSync(join(tmpdir(), "om-ext-updates-"));
  try {
    const out = join(dir, "updates.json");
    execFileSync(process.execPath, [SCRIPT, "--xpi", FIXTURE, "--version", MANIFEST.version, "--out", out], {
      stdio: "pipe"
    });
    const written = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(written.addons[ID].updates[0].update_hash, `sha256:${FIXTURE_SHA256}`);

    assert.throws(
      () =>
        execFileSync(process.execPath, [SCRIPT, "--xpi", FIXTURE, "--version", "9.9.9", "--out", join(dir, "bad.json")], {
          stdio: "pipe"
        }),
      (e) => e.status === 1 && /does not match manifest\.json/.test(String(e.stderr))
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
