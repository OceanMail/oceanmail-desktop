// CI helper (desktop #299), not shipped: build-linux.sh copies named files
// from this folder only. It turns a window's _NET_WM_ICON, as printed by
// `xprop -id <id> -notype 32c _NET_WM_ICON`, into PNG files, so the icon
// the running window carries can be checked by eye.
//
// _NET_WM_ICON (EWMH) is a list of icons, each `width, height` followed by
// width*height ARGB pixels, one 32-bit CARDINAL each, rows top to bottom.
//
// Usage: node net-wm-icon.mjs <xprop-output-file> <out.png>
//   writes the largest icon to <out.png> and prints one line:
//   "sizes 16x16 32x32 ..." (all sizes, in the order the window gives them),
//   or "none" when the window has no _NET_WM_ICON. Exit status 0 either way;
//   2 when the property is there but malformed.

import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";

/** @returns {{width: number, height: number, pixels: number[]}[] | null} null when absent. */
export function parseNetWmIcon(text) {
  const match = /_NET_WM_ICON[^=]*=([\s\S]*)$/.exec(String(text));
  if (!match) return null;
  const values = match[1].split(",").map((v) => v.trim()).filter(Boolean).map((v) => {
    if (!/^\d+$/.test(v)) throw new Error(`not a CARDINAL: ${v.slice(0, 20)}`);
    return Number(v);
  });
  const icons = [];
  for (let i = 0; i < values.length;) {
    const [width, height] = [values[i], values[i + 1]];
    if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096)) throw new Error(`bad icon size at ${i}`);
    const end = i + 2 + width * height;
    if (end > values.length) throw new Error(`icon ${width}x${height} is cut short`);
    icons.push({ width, height, pixels: values.slice(i + 2, end) });
    i = end;
  }
  if (icons.length === 0) throw new Error("_NET_WM_ICON holds no icon");
  return icons;
}

export function largest(icons) {
  return icons.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** An 8-bit RGBA PNG of one icon (ARGB pixels, not premultiplied). */
export function iconPng({ width, height, pixels }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const p = pixels[y * width + x] >>> 0;
      const o = row + 1 + x * 4;
      raw[o] = (p >>> 16) & 0xff;
      raw[o + 1] = (p >>> 8) & 0xff;
      raw[o + 2] = p & 0xff;
      raw[o + 3] = (p >>> 24) & 0xff;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [input, output] = process.argv.slice(2);
  let icons;
  try {
    icons = parseNetWmIcon(readFileSync(input, "utf8"));
  } catch (err) {
    console.log(`malformed: ${err.message}`);
    process.exit(2);
  }
  if (!icons) {
    console.log("none");
  } else {
    writeFileSync(output, iconPng(largest(icons)));
    console.log(`sizes ${icons.map((i) => `${i.width}x${i.height}`).join(" ")}`);
  }
}
