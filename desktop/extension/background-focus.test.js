// DT-13 (UI-55, UI-58; 0.1 USER-INTERFACE-DESIGN "Background communications
// UX"): sending, receiving, sync and refreshes run in the background and
// never steal focus or raise the window.
//
// The behaviour is tested where it can run in Node: background.test.js drives
// the 10 s Mail folder sync and the 2 s compose estimate refresh, and
// space/lib/status-bar-refresh.test.js drives the status bar refresh. The
// folder sync's own work runs in a privileged Experiment script
// (experiment/mail-folders.js) that Node cannot load, and so do the account
// provisioning run at every start (experiment/implementation.js) and the
// Station CA trust work done while restoring a pairing
// (experiment/station-trust.js). This test reads the source of every file on
// a background path and rejects the calls that move
// focus or raise a window. A user action that needs to move focus (such as
// DT-02's status bar activation in space/lib/status-bar-nav.js) lives
// outside these files, except the overlay's keyboard handling (#16), which
// has to sit with the overlay in mail-folders.js and is pinned below.

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const BACKGROUND_FILES = [
  "background.js",
  "experiment/implementation.js",
  "experiment/mail-folders.js",
  "experiment/station-trust.js",
  "space/lib/notice-policy.js",
  "space/lib/status-bar-refresh.js",
  "space/models/link-status-bar-model.js",
  "space/views/link-status-bar-view.js"
];

const FORBIDDEN = [
  { pattern: /\.focus\s*(?:\?\.\s*)?\(/, what: "a focus() call" },
  { pattern: /\bfocused\s*:/, what: "a { focused } window update" },
  { pattern: /windows\s*\.\s*update\b/, what: "windows.update" },
  { pattern: /\bdrawAttention\b/, what: "drawAttention" },
  { pattern: /\bgetAttention\b/, what: "getAttention" },
  { pattern: /\.raise\s*(?:\?\.\s*)?\(/, what: "a window raise" }
];

// #329: an optional call moves focus just the same.
test("the guard catches focus and raise calls, plain and optional", () => {
  const caught = (code) => FORBIDDEN.filter(({ pattern }) => pattern.test(code)).map(({ what }) => what);
  for (const code of ["el.focus();", "el?.focus();", "el.focus?.();", "el?.focus ?. ();"]) {
    assert.deepEqual(caught(code), ["a focus() call"], code);
  }
  for (const code of ["win.raise();", "win?.raise();", "win.raise?.();"]) {
    assert.deepEqual(caught(code), ["a window raise"], code);
  }
  for (const code of ["el.focusable();", "const f = el.focus;", "el.focus ? (a) : b;"]) {
    assert.deepEqual(caught(code), [], code);
  }
});

// Drops comments so the rule can be explained in prose beside the code.
// Rough on purpose: a "//" inside a string cuts that line short, which can
// only hide code from the check, never flag it wrongly.
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

// The only focus moves allowed in these files, each reached from a user
// action alone (desktop #16: the overlay's Close and Escape, and an explicit
// Sent details open). The test below pins how each one is reached.
const USER_ACTION_FOCUS = {
  "experiment/mail-folders.js": ["closeButton.focus();", "target?.focus();"]
};

for (const file of BACKGROUND_FILES) {
  test(`${file}: no focus() call and no window raise on a background path`, async () => {
    const code = stripComments(await readFile(new URL(file, import.meta.url), "utf8"));
    const allowed = USER_ACTION_FOCUS[file] || [];
    for (const { pattern, what } of FORBIDDEN) {
      const line = code.split("\n").find((l) => pattern.test(l) && !allowed.includes(l.trim()));
      assert.equal(line, undefined, `${file} has ${what}: ${line && line.trim()}`);
    }
  });
}

test("experiment/mail-folders.js: overlay focus moves only on Close, Escape or Sent details", async () => {
  const code = stripComments(await readFile(new URL("experiment/mail-folders.js", import.meta.url), "utf8"));
  // closeButton.focus() runs only inside `if (focus)`, and target?.focus()
  // only inside `if (restoreFocus)`.
  assert.match(code, /if \(focus\) \{\n[^}]*closeButton\.focus\(\);\n\s*\}/);
  assert.match(code, /if \(restoreFocus\) \{\n[^}]*target\?\.focus\(\);\n\s*\}/);
  // focus: true is passed once, from the Sent details button's click.
  const opens = code.match(/\{ focus: true \}/g) || [];
  assert.equal(opens.length, 1);
  assert.match(code, /button\.onclick = \(\) => \{\n[^\n]*\n\s*showOverlay\(doc, url, MailE10SUtils, \{ focus: true \}\);\n\s*\};/);
  // restoreFocus: true is passed from the Close click and the overlay's Escape only.
  const restores = code.match(/hideOverlay\(doc, \{ restoreFocus: true \}\)/g) || [];
  assert.equal(restores.length, 2);
  assert.match(code, /closeButton\.addEventListener\("click", \(\) => hideOverlay\(doc, \{ restoreFocus: true \}\)\);/);
  assert.match(code, /overlay\.addEventListener\("keydown", \(event\) => \{[\s\S]*?event\.key !== "Escape"[\s\S]*?hideOverlay\(doc, \{ restoreFocus: true \}\);/);
});
