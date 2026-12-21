import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { iconPng, largest, parseNetWmIcon } from "./net-wm-icon.mjs";

// STATIC / UNIT: the CI helper that saves a window's _NET_WM_ICON as PNG
// (desktop #299), on xprop output written by hand. No X server.

const RED = 0xffff0000, HALF_BLUE = 0x800000ff;
const XPROP = `_NET_WM_ICON = 2, 1, ${RED}, ${HALF_BLUE}, 1, 1, ${RED}`;

test("parses every icon in the property, in the order given", () => {
  const icons = parseNetWmIcon(XPROP);
  assert.deepEqual(icons.map((i) => [i.width, i.height, i.pixels]), [[2, 1, [RED, HALF_BLUE]], [1, 1, [RED]]]);
  assert.equal(largest(icons).width, 2);
});

test("accepts the property name with a type and values over several lines", () => {
  assert.equal(parseNetWmIcon(`_NET_WM_ICON(CARDINAL) = 1,\n 1,\n ${RED}\n`).length, 1);
});

test("a window without the property gives null, not an error", () => {
  assert.equal(parseNetWmIcon("_NET_WM_ICON:  not found.\n"), null);
});

test("a cut-short or malformed property is an error", () => {
  assert.throws(() => parseNetWmIcon("_NET_WM_ICON = 2, 2, 1, 2, 3"), /cut short/);
  assert.throws(() => parseNetWmIcon("_NET_WM_ICON = 0, 1"), /bad icon size/);
  assert.throws(() => parseNetWmIcon("_NET_WM_ICON = 1, 1, 0x00"), /not a CARDINAL/);
  assert.throws(() => parseNetWmIcon("_NET_WM_ICON = "), /no icon/);
});

test("the PNG is RGBA with the ARGB pixels unpacked", () => {
  const png = iconPng(parseNetWmIcon(XPROP)[0]);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert.equal(png.readUInt32BE(16), 2);
  assert.equal(png.readUInt32BE(20), 1);
  assert.deepEqual([png[24], png[25]], [8, 6]);
  const idatLength = png.readUInt32BE(33);
  assert.equal(png.toString("ascii", 37, 41), "IDAT");
  const raw = inflateSync(png.subarray(41, 41 + idatLength));
  assert.deepEqual([...raw], [0, 255, 0, 0, 255, 0, 0, 255, 128]);
});

test("the command line writes the largest icon and lists every size", () => {
  const dir = mkdtempSync(join(tmpdir(), "net-wm-icon-"));
  const script = fileURLToPath(new URL("./net-wm-icon.mjs", import.meta.url));
  writeFileSync(join(dir, "in.txt"), XPROP);
  const out = execFileSync(process.execPath, [script, join(dir, "in.txt"), join(dir, "out.png")], { encoding: "utf8" });
  assert.equal(out.trim(), "sizes 2x1 1x1");
  assert.equal(readFileSync(join(dir, "out.png")).readUInt32BE(16), 2);
  writeFileSync(join(dir, "none.txt"), "_NET_WM_ICON:  not found.\n");
  const none = execFileSync(process.execPath, [script, join(dir, "none.txt"), join(dir, "none.png")], { encoding: "utf8" });
  assert.equal(none.trim(), "none");
  assert.equal(existsSync(join(dir, "none.png")), false);
});
