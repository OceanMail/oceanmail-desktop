// Desktop #70: every place that states the Desktop version must agree.
// package.json is the source; package-lock.json (root and packages[""]),
// the extension and theme manifests, and the newest released CHANGELOG
// heading (first `## [x.y.z]`, ignoring Unreleased) must match it.
// Windows resource versions are derived at build time and are not checked.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (relative) => JSON.parse(readFileSync(join(desktop, relative), "utf8"));

// The first `## [x.y.z]` heading; `## [Unreleased]` does not match.
export function newestReleasedVersion(changelog) {
  const match = changelog.match(/^## \[(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)\]/m);
  return match ? match[1] : null;
}

test("Desktop version is the same everywhere it is stated", () => {
  const expected = readJson("package.json").version;
  assert.match(expected, /^\d+\.\d+\.\d+/, "package.json must carry a SemVer version");

  const lock = readJson("package-lock.json");
  const stated = {
    "package-lock.json (root)": lock.version,
    'package-lock.json (packages[""])': lock.packages?.[""]?.version,
    "extension/manifest.json": readJson("extension/manifest.json").version,
    "packaging/theme/manifest.json": readJson("packaging/theme/manifest.json").version,
    "CHANGELOG.md (newest released heading)": newestReleasedVersion(
      readFileSync(join(desktop, "..", "CHANGELOG.md"), "utf8")
    )
  };
  for (const [where, version] of Object.entries(stated)) {
    assert.equal(version, expected, `${where} says ${version}, package.json says ${expected}`);
  }
});

test("newestReleasedVersion skips Unreleased and takes the first released heading", () => {
  const changelog = "# Changelog\n\n## [Unreleased]\n\n- x\n\n## [1.2.3] — 2026-01-01\n\n## [1.2.2]\n";
  assert.equal(newestReleasedVersion(changelog), "1.2.3");
  assert.equal(newestReleasedVersion("## [Unreleased]\n"), null);
  assert.equal(newestReleasedVersion("## [0.3.6] — baseline, 2026-12-07 (not tagged)\n"), "0.3.6");
});
