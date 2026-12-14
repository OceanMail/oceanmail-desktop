// Desktop #103: the Thunderbird updater's update.xml (ADR-018). The output is
// compared with a hand-written fixture in Mozilla's format, and its shape is
// checked by a small strict reader that follows what the updater requires
// (UpdateService.sys.mjs): root <updates>, <update> elements, each with at
// least one <patch> of non-zero size.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildUpdateXml, parseArgs, pinnedEsrVersion } from "./make-update-xml.js";

const FIXTURE = readFileSync(new URL("./fixtures/update-153.8.0esr-to-153.9.0esr.xml", import.meta.url), "utf8");
const SCRIPT = fileURLToPath(new URL("./make-update-xml.js", import.meta.url));
const MAR = "https://archive.mozilla.org/pub/thunderbird/releases/153.9.0esr/update/linux-x86_64/en-US/";
const INPUT = Object.freeze({
  from: "153.8.0esr",
  to: "153.9.0esr",
  pinned: "153.9.0esr",
  buildID: "20261201000000",
  detailsURL: "https://www.thunderbird.net/en-US/thunderbird/153.9.0esr/releasenotes/",
  complete: { url: `${MAR}thunderbird-153.9.0esr.complete.mar`, size: 83886080, sha512: "a".repeat(128) },
  partial: { url: `${MAR}thunderbird-153.8.0esr-153.9.0esr.partial.mar`, size: 9437184, sha512: "b".repeat(128) }
});

// Strict reader for the subset update.xml uses: an XML declaration, then
// elements with double-quoted attributes, no text content. Throws on
// anything else, including unbalanced or misnested tags and a bare "&" that
// does not start one of XML's predefined entities.
function readUpdateXml(text) {
  const decl = '<?xml version="1.0"?>';
  assert.ok(text.startsWith(decl), "starts with the XML declaration");
  const value = '(?:[^"<&]|&(?:amp|quot|lt|gt|apos);)*';
  const tag = new RegExp(`<(\\/?)([A-Za-z]+)((?:\\s+[A-Za-z]+="${value}")*)\\s*(\\/?)>`, "y");
  const stack = [{ name: "#document", attrs: {}, children: [] }];
  let i = decl.length;
  while (i < text.length) {
    const ws = /\s*/y; ws.lastIndex = i; ws.exec(text); i = ws.lastIndex;
    if (i >= text.length) break;
    tag.lastIndex = i;
    const m = tag.exec(text);
    if (!m) throw new Error(`not a tag at offset ${i}: ${JSON.stringify(text.slice(i, i + 20))}`);
    i = tag.lastIndex;
    const [, closing, name, rawAttrs, selfClosing] = m;
    if (closing) {
      const open = stack.pop();
      if (open.name !== name) throw new Error(`</${name}> closes <${open.name}>`);
      continue;
    }
    const attrs = {};
    for (const [, k, v] of rawAttrs.matchAll(/([A-Za-z]+)="([^"]*)"/g)) {
      if (k in attrs) throw new Error(`duplicate attribute ${k}`);
      attrs[k] = v.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
    }
    const el = { name, attrs, children: [] };
    stack.at(-1).children.push(el);
    if (!selfClosing) stack.push(el);
  }
  if (stack.length !== 1) throw new Error(`unclosed <${stack.at(-1).name}>`);
  const roots = stack[0].children;
  assert.equal(roots.length, 1, "one root element");
  return roots[0];
}

function assertUpdateShape(root) {
  assert.equal(root.name, "updates", "root is <updates>");
  assert.ok(root.children.length > 0, "at least one <update>");
  for (const update of root.children) {
    assert.equal(update.name, "update");
    for (const k of ["type", "displayVersion", "appVersion", "platformVersion", "buildID"]) {
      assert.ok(update.attrs[k], `<update> has ${k}`);
    }
    assert.match(update.attrs.type, /^(minor|major)$/);
    assert.match(update.attrs.buildID, /^\d{14}$/);
    assert.ok(update.children.length > 0, "<update> has at least one <patch>");
    const types = update.children.map((p) => p.attrs.type);
    assert.equal(new Set(types).size, types.length, "one patch per type");
    for (const p of update.children) {
      assert.equal(p.name, "patch");
      assert.equal(p.children.length, 0);
      assert.deepEqual(Object.keys(p.attrs).sort(), ["URL", "hashFunction", "hashValue", "size", "type"]);
      assert.match(p.attrs.type, /^(complete|partial)$/);
      assert.match(p.attrs.URL, /^https:\/\//);
      assert.equal(p.attrs.hashFunction, "sha512");
      assert.match(p.attrs.hashValue, /^[0-9a-f]{128}$/);
      assert.ok(Number(p.attrs.size) > 0, "patch size is not 0");
    }
  }
}

test("the hand-written fixture has the shape the updater reads", () => {
  assertUpdateShape(readUpdateXml(FIXTURE));
});

test("from/to versions and both MARs give exactly the fixture", () => {
  const xml = buildUpdateXml(INPUT);
  assert.equal(xml, FIXTURE);
  assertUpdateShape(readUpdateXml(xml));
});

test("complete MAR only: one patch, still a valid update.xml", () => {
  const xml = buildUpdateXml({ ...INPUT, partial: undefined, detailsURL: undefined });
  const update = readUpdateXml(xml).children[0];
  assertUpdateShape(readUpdateXml(xml));
  assert.deepEqual(update.children.map((p) => p.attrs.type), ["complete"]);
  assert.equal(update.attrs.detailsURL, undefined);
});

test("versions: appVersion drops 'esr', a new major is type major", () => {
  const update = readUpdateXml(buildUpdateXml({ ...INPUT, from: "140.9.0esr" })).children[0];
  assert.equal(update.attrs.type, "major");
  assert.equal(update.attrs.appVersion, "153.9.0");
  assert.equal(update.attrs.displayVersion, "153.9.0esr");
});

test("refuses a build other than the pinned ESR, a downgrade and bad versions", () => {
  assert.throws(() => buildUpdateXml({ ...INPUT, to: "153.10.0esr" }), /not the pinned ESR/);
  assert.throws(() => buildUpdateXml({ ...INPUT, from: "153.9.0esr" }), /newer than/);
  assert.throws(() => buildUpdateXml({ ...INPUT, from: "153.10.0esr" }), /newer than/);
  assert.throws(() => buildUpdateXml({ ...INPUT, from: "153.8.0" }), /ESR version/);
  assert.throws(() => buildUpdateXml({ ...INPUT, buildID: "2026" }), /14 digits/);
});

test("refuses a missing complete MAR, size 0, a bad hash and a non-HTTPS URL", () => {
  assert.throws(() => buildUpdateXml({ ...INPUT, complete: undefined }), /complete MAR is required/);
  assert.throws(() => buildUpdateXml({ ...INPUT, complete: { ...INPUT.complete, size: 0 } }), /positive/);
  for (const size of ["0x10", "1e3", " 16", "16 ", "+16", "016", "1.5", "-1", "", 1.5]) {
    assert.throws(() => buildUpdateXml({ ...INPUT, complete: { ...INPUT.complete, size } }), /decimal digits/,
      JSON.stringify(size));
  }
  assert.ok(buildUpdateXml({ ...INPUT, complete: { ...INPUT.complete, size: "16" } }).includes('size="16"'));
  assert.throws(() => buildUpdateXml({ ...INPUT, partial: { ...INPUT.partial, sha512: "b".repeat(64) } }), /128 hex/);
  assert.throws(() => buildUpdateXml({ ...INPUT, complete: { ...INPUT.complete, url: "http://x/a.mar" } }), /HTTPS/);
  assert.throws(() => buildUpdateXml({ ...INPUT, detailsURL: "ftp://x/" }), /HTTPS/);
});

test("the XML reader refuses a bare & and takes escaped ones", () => {
  const doc = (v) => `<?xml version="1.0"?>\n<updates x="${v}"/>\n`;
  assert.throws(() => readUpdateXml(doc("a&b")), /not a tag/);
  assert.throws(() => readUpdateXml(doc("a&amp")), /not a tag/);
  assert.equal(readUpdateXml(doc("a&amp;b&quot;")).attrs.x, 'a&b"');
});

test("attribute values are escaped, so a URL cannot break the XML", () => {
  const url = `${MAR}a.mar?x=1&y="2"<z>`;
  const xml = buildUpdateXml({ ...INPUT, complete: { ...INPUT.complete, url } });
  const complete = readUpdateXml(xml).children[0].children[0];
  assert.equal(complete.attrs.URL, new URL(url).href);
});

test("the pin is read from scripts/fetch-thunderbird.sh", () => {
  assert.match(pinnedEsrVersion(), /^\d+\.\d+\.\d+esr$/);
  assert.equal(pinnedEsrVersion('X=1\nVERSION="153.9.0esr"\n'), "153.9.0esr");
  assert.throws(() => pinnedEsrVersion('VERSION="153.9.0"\n'), /no VERSION/);
});

test("CLI flags: a MAR's three flags go together", () => {
  assert.throws(() => parseArgs(["--complete-url", "https://x/a.mar"]), /go together/);
  assert.throws(() => parseArgs(["--nope", "1"]), /unknown/);
  // A repeated flag is refused, not silently won by the last one.
  assert.throws(() => parseArgs(["--to", "153.9.0esr", "--to", "153.10.0esr"]), /more than once/);
  assert.throws(() => parseArgs(["--complete-size", "1", "--complete-size", "2"]), /more than once/);
});

test("CLI writes update.xml for the pinned ESR and exits 1 on a refused input", () => {
  const dir = mkdtempSync(join(tmpdir(), "om-update-xml-"));
  try {
    const pinned = pinnedEsrVersion();
    const [major, minor] = pinned.split(".");
    const from = `${major - 1}.${minor}.0esr`;
    const flags = ["--from", from, "--to", pinned, "--build-id", INPUT.buildID,
      "--complete-url", INPUT.complete.url, "--complete-size", "1000", "--complete-sha512", "c".repeat(128)];
    const out = join(dir, "update.xml");
    execFileSync(process.execPath, [SCRIPT, ...flags, "--out", out], { stdio: "pipe" });
    const root = readUpdateXml(readFileSync(out, "utf8"));
    assertUpdateShape(root);
    assert.equal(root.children[0].attrs.displayVersion, pinned);
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, ...flags.slice(0, 3), "1.0.0esr", ...flags.slice(4),
        "--out", join(dir, "bad.xml")], { stdio: "pipe" }),
      (err) => err.status === 1 && /not the pinned ESR/.test(String(err.stderr))
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
