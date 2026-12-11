#!/usr/bin/env node
// Serves desktop/extension/ on 127.0.0.1 so the Desktop preview can be
// opened in an ordinary browser, without Thunderbird:
//
//   npm run preview            # http://127.0.0.1:8765/space/index.html?page=preview
//   PORT=9000 npm run preview
//
// Outside Thunderbird there is no `browser` API: theme preferences stay in
// memory, the native-compose button in Emergency does nothing, and the
// status pill and Dashboard show the Station as unreachable unless one runs
// on this computer. Thunderbird behaviour still needs a pass in the pinned
// build (scripts/dev-launch.sh). Binds to loopback only; read-only; serves
// nothing outside extension/.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../extension/", import.meta.url));
const PORT = Number(process.env.PORT) || 8765;
const HOST = "127.0.0.1";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

const server = createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (path === "/") {
    res.writeHead(302, { Location: "/space/index.html?page=preview" }).end();
    return;
  }
  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error("not a file");
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404).end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`OceanMail Desktop preview: http://${HOST}:${PORT}/space/index.html?page=preview`);
});
