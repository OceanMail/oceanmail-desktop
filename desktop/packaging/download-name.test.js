// Run through bash: Windows cannot execute a .sh file directly (EFTYPE).
// Download file names: X.Y.Z.BUILD.YYMMDD-HHMM before 1.0.0, X.Y.Z.BUILD after.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./common/download-name.sh", import.meta.url));
const run = (version, env) =>
  execFileSync("bash", [SCRIPT, version], { env: { ...process.env, ...env }, encoding: "utf8" }).trim();

test("pre-1.0 names carry build and date", () => {
  assert.equal(run("0.3.6", { OCEANMAIL_BUILD: "842", OCEANMAIL_BUILD_DATE: "261221-1113" }), "0.3.6.842.261221-1113");
});

test("pre-1.0 date defaults to a YYMMDD-HHMM stamp", () => {
  assert.match(run("0.3.6", { OCEANMAIL_BUILD: "7", OCEANMAIL_BUILD_DATE: "" }), /^0\.3\.6\.7\.\d{6}-\d{4}$/);
});

test("1.0 and later drop the date", () => {
  assert.equal(run("1.0.0", { OCEANMAIL_BUILD: "900", OCEANMAIL_BUILD_DATE: "261221-1113" }), "1.0.0.900");
});

test("bad build number or date is refused", () => {
  for (const env of [{ OCEANMAIL_BUILD: "x" }, { OCEANMAIL_BUILD: "1", OCEANMAIL_BUILD_DATE: "2026-12-21" }]) {
    const r = spawnSync("bash", [SCRIPT, "0.3.6"], { env: { ...process.env, ...env } });
    assert.notEqual(r.status, 0);
  }
});
