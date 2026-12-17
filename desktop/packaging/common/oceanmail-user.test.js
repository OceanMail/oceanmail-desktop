// Unit tests for the packaged profile preferences (oceanmail-user.js), which
// the packaged launchers copy into the OceanMail profile as user.js on every
// start. Thunderbird skips a malformed line in user.js without telling
// anyone, and with a duplicate key the last line silently wins, so both are
// caught here before a package ships.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const PREFS_SOURCE = readFileSync(new URL("./oceanmail-user.js", import.meta.url), "utf8");
const DEV_LAUNCH_SOURCE = readFileSync(new URL("../../scripts/dev-launch.sh", import.meta.url), "utf8");

// One preference per line: user_pref("name", value); with value a boolean,
// an integer or a double-quoted string. Blank lines and // comments are
// allowed; anything else is a syntax error.
const USER_PREF_LINE = /^user_pref\(\s*("(?:[^"\\]|\\.)+")\s*,\s*(true|false|-?\d+|"(?:[^"\\]|\\.)*")\s*\);$/;

function parseUserPrefs(text) {
  const prefs = [];
  const seen = new Map();
  text.split(/\r?\n/).forEach((raw, index) => {
    const lineNo = index + 1;
    const line = raw.trim();
    if (line === "" || line.startsWith("//")) {
      return;
    }
    const match = USER_PREF_LINE.exec(line);
    if (!match) {
      throw new SyntaxError(`line ${lineNo}: not a user_pref("name", value); line: ${raw}`);
    }
    const name = JSON.parse(match[1]);
    const value = JSON.parse(match[2]);
    if (seen.has(name)) {
      throw new Error(`line ${lineNo}: duplicate pref "${name}" (first on line ${seen.get(name)})`);
    }
    seen.set(name, lineNo);
    prefs.push({ name, value, line: lineNo });
  });
  return prefs;
}

// The prefs dev-launch.sh writes: the body of its user.js heredoc.
function devLaunchPrefsText() {
  const match = /cat > "\$PROFILE_DIR\/user\.js" <<'PREFS'\n([\s\S]*?)\nPREFS\n/.exec(DEV_LAUNCH_SOURCE);
  assert.ok(match, "dev-launch.sh should write user.js from a <<'PREFS' heredoc");
  return match[1];
}

const prefs = parseUserPrefs(PREFS_SOURCE);
const prefValue = (name) => prefs.find((p) => p.name === name)?.value;

test("every user_pref line in oceanmail-user.js parses and no key repeats", () => {
  const prefLines = PREFS_SOURCE.split(/\r?\n/).filter((line) => line.trim().startsWith("user_pref"));
  assert.ok(prefs.length > 0, "the file should set at least one pref");
  assert.equal(prefs.length, prefLines.length, "every user_pref line should be parsed");
});

test("the parser rejects a malformed line", () => {
  for (const bad of [
    'user_pref("mail.chat.enabled", false)', // missing semicolon
    'user_pref("mail.chat.enabled" false);', // missing comma
    "user_pref('mail.chat.enabled', false);", // single quotes
    'user_pref("mail.chat.enabled", False);', // not a boolean
    'pref("mail.chat.enabled", false);', // not user_pref
    'user_pref("mail.chat.enabled", "unterminated);',
    "mail.chat.enabled = false"
  ]) {
    assert.throws(() => parseUserPrefs(`// header\n${bad}\n`), SyntaxError, bad);
  }
});

test("the parser rejects a duplicate key", () => {
  const text = 'user_pref("mail.chat.enabled", false);\n// again\nuser_pref("mail.chat.enabled", true);\n';
  assert.throws(() => parseUserPrefs(text), /line 3: duplicate pref "mail\.chat\.enabled" \(first on line 1\)/);
});

test("the parser reads booleans, integers and strings", () => {
  assert.deepEqual(
    parseUserPrefs('user_pref("a", true);\nuser_pref("b", 0);\nuser_pref("c", "about:blank");\n').map(
      ({ name, value }) => [name, value]
    ),
    [
      ["a", true],
      ["b", 0],
      ["c", "about:blank"]
    ]
  );
});

test("the first five prefs match the ones dev-launch.sh writes", () => {
  const devPrefs = parseUserPrefs(devLaunchPrefsText());
  assert.ok(devPrefs.length >= 5, "dev-launch.sh should write at least five prefs");
  const firstFive = (list) => list.slice(0, 5).map(({ name, value }) => [name, value]);
  assert.deepEqual(firstFive(prefs), firstFive(devPrefs));
  assert.deepEqual(firstFive(prefs), [
    ["mail.accounthub.enabled", false],
    ["mail.provider.suppress_dialog_on_startup", true],
    ["mail.chat.enabled", false],
    ["xpinstall.signatures.required", false],
    ["extensions.autoDisableScopes", 0]
  ]);
});

test("telemetry and data-reporting prefs are all false", () => {
  for (const name of [
    "datareporting.policy.dataSubmissionEnabled",
    "datareporting.healthreport.uploadEnabled",
    "toolkit.telemetry.enabled"
  ]) {
    assert.equal(prefValue(name), false, `${name} should be set to false`);
  }
  const reporting = prefs.filter((p) => /^(datareporting|toolkit\.telemetry)\./.test(p.name));
  assert.ok(reporting.length >= 3);
  for (const { name, value } of reporting) {
    assert.equal(value, false, `${name} should be false`);
  }
});

test("desktop #25: the macOS system address book directory is marked removed", () => {
  assert.equal(prefValue("ldap_2.servers.osx.position"), 0);
  // Only the position: the directory's uri and dirType stay Mozilla's defaults.
  assert.deepEqual(prefs.filter((p) => p.name.startsWith("ldap_2.")).map((p) => p.name), ["ldap_2.servers.osx.position"]);
});

test("desktop #223: no System Integration dialog from the OS search first run, and indexing stays off", () => {
  assert.equal(prefValue("mail.shell.checkDefaultClient"), false);
  assert.equal(prefValue("mail.spotlight.firstRunDone"), true);
  assert.equal(prefValue("mail.winsearch.firstRunDone"), true);
  // Only the first-run marks: indexing keeps Mozilla's default (off).
  assert.deepEqual(
    prefs.filter((p) => /^mail\.(spotlight|winsearch)\./.test(p.name)).map((p) => p.name),
    ["mail.spotlight.firstRunDone", "mail.winsearch.firstRunDone"]
  );
});
