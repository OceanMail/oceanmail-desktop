// OceanMail's accepted user-facing network term is "Grid". Extension copy
// must never substitute "mesh" for it (0.1-prototype@5761fdf,
// USER-INTERFACE-DESIGN.md:239). This test fails on "mesh" anywhere in the
// shipped extension: page markup, scripts (UI strings live in them),
// manifest, schemas and styles. Test files are excluded because they are
// not shipped and this file has to name the word.

import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const TEXT_EXTENSIONS = new Set([".js", ".mjs", ".html", ".json", ".css", ".svg", ".txt", ".md"]);
const FORBIDDEN = /\bmesh(?:es|ed|ing|-?network)?\b/i;

export function findForbiddenTerm(text) {
  const hits = [];
  text.split("\n").forEach((line, index) => {
    if (FORBIDDEN.test(line)) hits.push({ line: index + 1, text: line.trim() });
  });
  return hits;
}

async function shippedFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      out.push(...(await shippedFiles(path)));
    } else if (TEXT_EXTENSIONS.has(extname(entry.name)) && !entry.name.endsWith(".test.js")) {
      out.push(path);
    }
  }
  return out;
}

test("detector catches the forbidden term and leaves Grid alone", () => {
  assert.equal(findForbiddenTerm("Mesh: last contact 7 min ago").length, 1);
  assert.equal(findForbiddenTerm("Joined the MESH network").length, 1);
  assert.equal(findForbiddenTerm("meshes\nmesh-network").length, 2);
  assert.equal(findForbiddenTerm("Grid: last contact 7 min ago").length, 0);
  assert.equal(findForbiddenTerm("enmeshed, meshwork-free text").length, 0);
});

test('extension UI strings say "Grid", never "mesh"', async () => {
  const files = await shippedFiles(ROOT);
  assert.ok(files.length > 10, "scanned the extension sources");
  const offences = [];
  for (const file of files) {
    for (const hit of findForbiddenTerm(await readFile(file, "utf8"))) {
      offences.push(`${relative(ROOT, file)}:${hit.line}: ${hit.text}`);
    }
  }
  assert.deepEqual(offences, [], `Use "Grid", not "mesh":\n${offences.join("\n")}`);
});
