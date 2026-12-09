// Desktop #107: the packaged profile preferences (oceanmail-user.js, copied
// into the OceanMail profile as user.js) must parse, carry no duplicate key,
// start with the same five prefs as scripts/dev-launch.sh, and keep every
// telemetry and data-reporting pref off.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const USER_JS = readFileSync(join(here, "oceanmail-user.js"), "utf8");
const DEV_LAUNCH = readFileSync(join(here, "..", "..", "scripts", "dev-launch.sh"), "utf8");

// One pref per line: user_pref("name", value); where value is a boolean, an
// integer or a double-quoted string.
const PREF_LINE = /^user_pref\("([^"\\]+)",\s*(true|false|-?\d+|"(?:[^"\\]|\\.)*")\);$/;

function parseValue(raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw.startsWith('"')) return JSON.parse(raw);
  return Number(raw);
}

// Returns [[name, value], …] in file order. Throws on any line that is not
// blank, a // comment, or a well-formed user_pref, and on a duplicate name.
export function parseUserJs(text) {
  const prefs = [];
  const seen = new Set();
  text.split("\n").forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("//")) return;
    const match = trimmed.match(PREF_LINE);
    if (!match) throw new SyntaxError(`line ${index + 1}: not a well-formed user_pref: ${trimmed}`);
    const [, name, raw] = match;
    if (seen.has(name)) throw new Error(`line ${index + 1}: duplicate pref ${name}`);
    seen.add(name);
    prefs.push([name, parseValue(raw)]);
  });
  return prefs;
}

// dev-launch.sh writes its prefs from a heredoc; only its user_pref lines
// matter here.
function devLaunchPrefs() {
  return DEV_LAUNCH.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("user_pref("))
    .map((line) => {
      const match = line.match(PREF_LINE);
      assert.ok(match, `dev-launch.sh pref line must be well-formed: ${line}`);
      return [match[1], parseValue(match[2])];
    });
}

test("every line of oceanmail-user.js is a comment, blank, or a well-formed user_pref with a unique name", () => {
  const prefs = parseUserJs(USER_JS);
  assert.ok(prefs.length >= 5, "the packaged prefs file must not be empty");
});

test("the first five packaged prefs match scripts/dev-launch.sh, in order", () => {
  const dev = devLaunchPrefs();
  assert.equal(dev.length, 5, "dev-launch.sh is expected to write exactly five prefs");
  assert.deepEqual(parseUserJs(USER_JS).slice(0, 5), dev);
});

test("telemetry and data-reporting prefs are present and false", () => {
  const prefs = new Map(parseUserJs(USER_JS));
  for (const name of [
    "datareporting.policy.dataSubmissionEnabled",
    "datareporting.healthreport.uploadEnabled",
    "toolkit.telemetry.enabled"
  ]) {
    assert.equal(prefs.get(name), false, `${name} must be false`);
  }
  for (const [name, value] of prefs) {
    if (name.startsWith("datareporting.") || name.startsWith("toolkit.telemetry.")) {
      assert.equal(value, false, `${name} must be false`);
    }
  }
});

test("parseUserJs rejects a syntax error and a duplicate key", () => {
  assert.throws(() => parseUserJs('user_pref("a.b", true)\n'), SyntaxError, "missing semicolon");
  assert.throws(() => parseUserJs('user_pref("a.b" true);\n'), SyntaxError, "missing comma");
  assert.throws(() => parseUserJs('user_pref("a.b", yes);\n'), SyntaxError, "bare word value");
  assert.throws(() => parseUserJs('user_pref("a.b", true);\nuser_pref("a.b", false);\n'), /duplicate pref a\.b/);
  assert.deepEqual(parseUserJs('// c\n\nuser_pref("a", 0);\nuser_pref("b", "x");\n'), [["a", 0], ["b", "x"]]);
});
