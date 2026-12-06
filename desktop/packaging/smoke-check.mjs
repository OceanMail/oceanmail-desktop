#!/usr/bin/env node
// Post-launch check for a packaged OceanMail Desktop smoke run (CI).
// Usage: node smoke-check.mjs <profile dir>
// INTEGRATION evidence only: proves the packaged launcher created the
// OceanMail profile, Thunderbird registered and enabled the bundled
// extension, and (if present) that the extension's background script ran
// account provisioning. It does not prove UI rendering or mail flow.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const profile = process.argv[2];
const ID = "oceanmail@oceanmail.dev";
const THEME_ID = "oceanmail-theme@oceanmail.dev";
let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};

check(existsSync(join(profile, "user.js")), "launcher wrote user.js into the OceanMail profile");
check(existsSync(join(profile, "extensions", ID)), "launcher wrote the extension proxy file");
check(existsSync(join(profile, "extensions", THEME_ID)), "launcher wrote the theme proxy file");

const extJson = join(profile, "extensions.json");
check(existsSync(extJson), "Thunderbird created extensions.json");
if (existsSync(extJson)) {
  const addon = JSON.parse(readFileSync(extJson, "utf8")).addons.find((a) => a.id === ID);
  check(Boolean(addon), `extension ${ID} is registered`);
  if (addon) {
    console.log(`     version=${addon.version} active=${addon.active} appDisabled=${addon.appDisabled} userDisabled=${addon.userDisabled}`);
    check(addon.active === true && !addon.appDisabled, "extension is active and not app-disabled");
  }
  const theme = JSON.parse(readFileSync(extJson, "utf8")).addons.find((a) => a.id === THEME_ID);
  if (theme) {
    console.log(`     theme active=${theme.active} userDisabled=${theme.userDisabled} appDisabled=${theme.appDisabled} location=${theme.location}`);
  }
  check(Boolean(theme) && theme.active === true, `OceanMail theme ${THEME_ID} is registered and active`);
}

const prefs = join(profile, "prefs.js");
if (existsSync(prefs)) {
  const text = readFileSync(prefs, "utf8");
  const provisioned = text.includes("ship@station.test");
  console.log(`${provisioned ? "INFO" : "WARN"} lab account provisioning by the extension ${provisioned ? "observed" : "not observed"} in prefs.js`);
}

process.exit(failed ? 1 : 0);
