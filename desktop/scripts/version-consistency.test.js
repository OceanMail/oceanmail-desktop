// Version consistency (#70). The Desktop version is written in five places
// that nothing derives from each other: package.json, package-lock.json (its
// root and its packages[""] entry), the MailExtension manifest, the theme
// manifest and the newest released CHANGELOG heading. They drifted once
// (package-lock.json kept 0.1.0 after 0.3.6). This test fails when any of
// them disagrees with package.json.
//
// The CHANGELOG check reads the first `## [x.y.z]` heading and skips
// `## [Unreleased]`. Windows resource versions are derived at build time and
// are not checked here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path) => JSON.parse(readFileSync(join(desktop, path), "utf8"));

/**
 * The version of the newest released section: the first `## [x.y.z]`
 * heading, skipping `## [Unreleased]`. Null when there is none.
 * @param {string} text
 */
export function newestReleasedVersion(text) {
  for (const line of text.split(/\r?\n/)) {
    const m = /^## \[([^\]]+)\]/.exec(line);
    if (!m || m[1].toLowerCase() === "unreleased") continue;
    return m[1];
  }
  return null;
}

/**
 * Every place that states the Desktop version, by name.
 * @returns {Record<string, string|undefined>}
 */
export function statedVersions() {
  const lock = readJson("package-lock.json");
  return {
    "package.json": readJson("package.json").version,
    "package-lock.json (root)": lock.version,
    'package-lock.json (packages[""])': lock.packages?.[""]?.version,
    "extension/manifest.json": readJson("extension/manifest.json").version,
    "packaging/theme/manifest.json": readJson("packaging/theme/manifest.json").version,
    "CHANGELOG.md (newest release)": newestReleasedVersion(readFileSync(join(desktop, "..", "CHANGELOG.md"), "utf8"))
  };
}

test("package.json, package-lock.json, both manifests and the newest CHANGELOG release agree", () => {
  const versions = statedVersions();
  const expected = versions["package.json"];
  assert.match(expected, /^\d+\.\d+\.\d+$/, "package.json version is x.y.z");
  const disagree = Object.entries(versions).filter(([, v]) => v !== expected);
  assert.deepEqual(disagree, [], `every version must equal package.json's ${expected}`);
});

test("newest CHANGELOG release skips Unreleased and takes the first versioned heading", () => {
  const text = [
    "# Changelog", "", "## [Unreleased]", "", "- x", "",
    "## [1.2.3] — 2026-01-01", "", "## [1.2.2] — 2025-12-01"
  ].join("\n");
  assert.equal(newestReleasedVersion(text), "1.2.3");
  assert.equal(newestReleasedVersion("## [Unreleased]\n"), null);
  assert.equal(newestReleasedVersion("### [9.9.9]\n## [0.1.0]\n"), "0.1.0");
});
