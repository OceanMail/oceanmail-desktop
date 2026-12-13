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
// outside these files.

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
  { pattern: /\.focus\s*\(/, what: "a focus() call" },
  { pattern: /\bfocused\s*:/, what: "a { focused } window update" },
  { pattern: /windows\s*\.\s*update\b/, what: "windows.update" },
  { pattern: /\bdrawAttention\b/, what: "drawAttention" },
  { pattern: /\bgetAttention\b/, what: "getAttention" },
  { pattern: /\.raise\s*\(/, what: "a window raise" }
];

// Drops comments so the rule can be explained in prose beside the code.
// Rough on purpose: a "//" inside a string cuts that line short, which can
// only hide code from the check, never flag it wrongly.
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

for (const file of BACKGROUND_FILES) {
  test(`${file}: no focus() call and no window raise on a background path`, async () => {
    const code = stripComments(await readFile(new URL(file, import.meta.url), "utf8"));
    for (const { pattern, what } of FORBIDDEN) {
      const line = code.split("\n").find((l) => pattern.test(l));
      assert.equal(line, undefined, `${file} has ${what}: ${line && line.trim()}`);
    }
  });
}
