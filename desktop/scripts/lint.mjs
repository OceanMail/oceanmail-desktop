#!/usr/bin/env node
// Wraps `web-ext lint` to tolerate exactly two documented false positives.
// (1) MANIFEST_FIELD_PRIVILEGED on /experiment_apis. web-ext's addons-linter
// treats any `experiment_apis` manifest key as requiring AMO privileged
// signing, which is correct for extensions distributed through
// addons.mozilla.org but not for OceanMail Desktop's mandatory,
// self-distributed extension — this Thunderbird build allows experiment_apis
// unsigned because extensions.experiments.enabled defaults true (see
// docs/THUNDERBIRD_BASELINE.md).
// (2) MANIFEST_UPDATE_URL in manifest.json: AMO-hosted add-ons may not set
// gecko.update_url, but the OceanMail extension is self-distributed and
// updates from the OceanMail update server by design (ADR-018, decision 5).
// All other errors still fail the build.
//
// Passing --privileged to web-ext instead of this wrapper trades this one
// tolerated error for two different ones (PRIVILEGED_FEATURES_REQUIRED,
// MOZILLA_ADDONS_PERMISSION_REQUIRED) that are about AMO submission, which
// doesn't apply here either — confirmed by testing both paths.
//
// Warnings are ratcheted against scripts/lint-baseline.json: the accepted
// count of each (code, file) pair. Lint fails if any pair exceeds its
// baseline count or a new pair appears, so new UNSAFE_VAR_ASSIGNMENT
// (innerHTML) or other warnings cannot slip in silently. When warnings are
// removed, run `npm run lint -- --update-baseline` to lower the baseline.
//
// Unit-test files (*.test.js) and their helpers in test-support/ folders live
// beside the code under extension/ but are test-only; they are excluded from
// addon linting and from the packages.

import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const WEB_EXT_BIN = fileURLToPath(new URL("../node_modules/web-ext/bin/web-ext.js", import.meta.url));

const TOLERATED_ERRORS = [
  { code: "MANIFEST_FIELD_PRIVILEGED", instancePath: "/experiment_apis" },
  { code: "MANIFEST_UPDATE_URL", file: "manifest.json" }
];
const isTolerated = (e) =>
  TOLERATED_ERRORS.some((t) => Object.entries(t).every(([key, value]) => e[key] === value));

let stdout;
try {
  // Run web-ext's own entry point with this Node rather than `npx`: on
  // Windows `npx` is a .cmd shim that execFile cannot start without a shell.
  ({ stdout } = await execFileAsync(
    process.execPath,
    [WEB_EXT_BIN, "lint", "--source-dir=extension", "--ignore-files=**/*.test.js", "--ignore-files=**/test-support/**", "--output=json"],
    { cwd: new URL("..", import.meta.url), maxBuffer: 10 * 1024 * 1024 }
  ));
} catch (err) {
  // web-ext exits non-zero whenever there are any errors; the JSON report
  // is still on stdout, so recover it before deciding whether to fail.
  stdout = err.stdout;
  if (!stdout) {
    console.error(err.stderr || err.message);
    process.exit(1);
  }
}

const report = JSON.parse(stdout);
const untoleratedErrors = report.errors.filter(
  (e) => !isTolerated(e)
);

for (const w of report.warnings) {
  console.log(`WARNING ${w.code}: ${w.message}`);
}
for (const e of report.errors) {
  const tolerated = isTolerated(e);
  console.log(`${tolerated ? "TOLERATED ERROR" : "ERROR"} ${e.code}: ${e.message}`);
}

console.log(
  `\n${report.errors.length} error(s) (${untoleratedErrors.length} untolerated), ${report.warnings.length} warning(s).`
);

const BASELINE_URL = new URL("./lint-baseline.json", import.meta.url);
const counts = {};
for (const w of report.warnings) {
  const key = `${w.code} ${w.file ?? "(none)"}`;
  counts[key] = (counts[key] ?? 0) + 1;
}
const sortedCounts = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));

if (process.argv.includes("--update-baseline")) {
  await writeFile(BASELINE_URL, JSON.stringify({ warnings: sortedCounts }, null, 2) + "\n");
  console.log("Wrote scripts/lint-baseline.json.");
} else {
  const baseline = JSON.parse(await readFile(BASELINE_URL, "utf8")).warnings;
  const regressions = Object.entries(sortedCounts).filter(([key, n]) => n > (baseline[key] ?? 0));
  const improvements = Object.entries(baseline).filter(([key, n]) => (sortedCounts[key] ?? 0) < n);
  for (const [key, n] of regressions) {
    console.log(`NEW WARNING(S) ${key}: ${n} (baseline ${baseline[key] ?? 0})`);
  }
  if (improvements.length > 0) {
    console.log("Warnings below baseline; run `npm run lint -- --update-baseline` to lower it:");
    for (const [key, n] of improvements) console.log(`  ${key}: ${sortedCounts[key] ?? 0} (baseline ${n})`);
  }
  if (regressions.length > 0) {
    console.log("\nLint failed: warnings above scripts/lint-baseline.json.");
    process.exitCode = 1;
  }
}

if (untoleratedErrors.length > 0) {
  process.exit(1);
}
