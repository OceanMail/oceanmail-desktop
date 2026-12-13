import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeImportance } from "./importance.js";

test("normalizeImportance maps the legacy important:true fixture field to state=important", () => {
  const result = normalizeImportance({ important: true });
  assert.deepEqual(result, { state: "important", source: "fixture" });
});

test("normalizeImportance maps the legacy important:false fixture field to state=ordinary, not unknown", () => {
  const result = normalizeImportance({ important: false });
  assert.deepEqual(result, { state: "ordinary", source: "fixture" });
});

test("normalizeImportance maps important:null to state=unknown, never silently to ordinary", () => {
  const result = normalizeImportance({ important: null });
  assert.equal(result.state, "unknown");
});

test("normalizeImportance treats a missing important field as unknown", () => {
  assert.equal(normalizeImportance({}).state, "unknown");
});

test("normalizeImportance treats a null/undefined source as unknown rather than throwing", () => {
  assert.equal(normalizeImportance(null).state, "unknown");
  assert.equal(normalizeImportance(undefined).state, "unknown");
});

test("unknown and ordinary remain distinct states, never coerced together", () => {
  const unknown = normalizeImportance({ important: null });
  const ordinary = normalizeImportance({ important: false });
  assert.notEqual(unknown.state, ordinary.state);
  assert.equal(unknown.state, "unknown");
  assert.equal(ordinary.state, "ordinary");
});

test("normalizeImportance never returns an emergency state — importance and transport class are independent dimensions", () => {
  for (const input of [{ important: true }, { important: false }, { important: null }, {}]) {
    assert.notEqual(normalizeImportance(input).state, "emergency");
  }
});

// Stage 3: real native Thunderbird message/compose priority metadata.

test("normalizeImportance maps native high/highest priority to state=important, source=native-message", () => {
  assert.deepEqual(normalizeImportance({ nativePriority: "high" }), {
    state: "important",
    source: "native-message"
  });
  assert.deepEqual(normalizeImportance({ nativePriority: "highest" }), {
    state: "important",
    source: "native-message"
  });
});

test("normalizeImportance maps native none/normal/low/lowest priority to state=ordinary, source=native-message", () => {
  for (const priority of ["none", "normal", "low", "lowest"]) {
    assert.deepEqual(normalizeImportance({ nativePriority: priority }), {
      state: "ordinary",
      source: "native-message"
    });
  }
});

test("normalizeImportance never guesses ordinary for an unrecognized native priority value", () => {
  const result = normalizeImportance({ nativePriority: "some-future-value" });
  assert.equal(result.state, "unknown");
  assert.equal(result.source, "native-message");
});

test("real native-message metadata always wins outright over a legacy fixture field on the same object — never merged", () => {
  const result = normalizeImportance({ nativePriority: "high", important: false });
  assert.deepEqual(result, { state: "important", source: "native-message" });
});

// #106 (#13 item 3, Decision 0009): normalizeImportance's output is for
// display only. It carries exactly {state, source}, and the code that calls
// it may only branch on `.state`; no transport, queue or accounting module
// imports it.

const IMPORTANCE_INPUTS = [
  undefined,
  null,
  {},
  { important: true },
  { important: false },
  { important: null },
  ...["none", "lowest", "low", "normal", "high", "highest", "some-future-value"].map((nativePriority) => ({ nativePriority })),
  { nativePriority: "high", important: false },
  // Transport-shaped fields on the source never pass through.
  { important: true, transportClass: "emergency", credits: 5, queuePosition: 1, band: 0 }
];

test("normalizeImportance output has exactly state and source, never a transport, queue or accounting field", () => {
  for (const input of IMPORTANCE_INPUTS) {
    const result = normalizeImportance(input);
    const context = JSON.stringify(input) ?? String(input);
    assert.deepEqual(Object.keys(result).sort(), ["source", "state"], context);
    assert.ok(["important", "ordinary", "unknown"].includes(result.state), context);
    assert.ok(["native-message", "manifest", "gateway", "fixture", "unknown"].includes(result.source), context);
  }
});

test("normalizeImportance returns a fresh object, so a caller changing one result changes nothing else", () => {
  const source = { important: true };
  const first = normalizeImportance(source);
  first.state = "ordinary";
  assert.deepEqual(normalizeImportance(source), { state: "important", source: "fixture" });
  assert.deepEqual(source, { important: true }, "the source object is not changed");
});

// Source-level guard. Every non-test module that imports normalizeImportance
// is listed here with why it may; a new importer must be added on purpose.
const EXTENSION_DIR = fileURLToPath(new URL("../../", import.meta.url));
const ALLOWED_IMPORTERS = new Map([
  ["background.js", "compose button: shows and toggles the message's own Important (priority header)"],
  ["space/views/sent-status-view.js", "Sent view: the Important star column"]
]);
// Modules that decide order, transport, queueing or accounting.
const NO_IMPORTANCE_DIRS = ["space/models/"];

function extensionSources(dir = EXTENSION_DIR) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : extensionSources(full);
    }
    return entry.name.endsWith(".js") && !entry.name.endsWith(".test.js") ? [full] : [];
  });
}

const IMPORTS_ADAPTER = /^\s*import\s[^;]*\bfrom\s+["'][^"']*\/importance\.js["']/m;

function importers() {
  return extensionSources()
    .filter((file) => IMPORTS_ADAPTER.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(EXTENSION_DIR, file).split(path.sep).join("/"))
    .sort();
}

test("only the listed display modules import normalizeImportance; no model module does", () => {
  const found = importers();
  assert.deepEqual(found, [...ALLOWED_IMPORTERS.keys()].sort());
  for (const file of found) {
    for (const dir of NO_IMPORTANCE_DIRS) {
      assert.ok(!file.startsWith(dir), `${file} is a model module and must not read Important`);
    }
  }
});

// Comments mention normalizeImportance too; only code counts.
function withoutComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'\\])\/\/.*$/gm, "$1");
}

test("each caller uses normalizeImportance's result only to compare its state", () => {
  for (const file of ALLOWED_IMPORTERS.keys()) {
    const code = withoutComments(readFileSync(path.join(EXTENSION_DIR, file), "utf8"));
    const names = [...code.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*normalizeImportance\(/g)].map((m) => m[1]);
    const calls = code.match(/\bnormalizeImportance\(/g) ?? [];
    assert.ok(names.length > 0, `${file} calls normalizeImportance`);
    assert.equal(names.length, calls.length, `${file}: every call's result is kept in a named variable`);
    for (const name of new Set(names)) {
      for (const use of code.matchAll(new RegExp(`(?<![\\w$./])${name}\\b(.{0,40})`, "g"))) {
        const after = use[1];
        if (/^\s*=\s*normalizeImportance\(/.test(after)) {
          continue;
        }
        assert.match(after, /^\.state\s*[!=]==\s*"(important|ordinary|unknown)"/, `${file}: "${name}${after}" must only compare .state`);
      }
    }
  }
});
