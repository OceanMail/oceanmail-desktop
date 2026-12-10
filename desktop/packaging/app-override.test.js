// Gecko app-data override (#126): the launchers pass `-override
// oceanmail-app.ini` so Gecko's crash-report/ping markers go to an
// OceanMail folder instead of stock Thunderbird's, without editing
// Mozilla's application.ini (ADR-018). These tests check the files and the
// wiring; only the package CI run shows that Gecko honours the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = fileURLToPath(new URL(".", import.meta.url));
const read = (rel) => readFileSync(join(PKG, rel), "utf8");
const isWindows = process.platform === "win32";

// Minimal reader for the subset of INI that Gecko's nsINIParser accepts:
// `;`/`#` comment lines, [Section] headers and key=value lines.
function parseIni(text) {
  const sections = {};
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith(";") || line.startsWith("#")) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      current = sections[header[1]] ??= {};
      continue;
    }
    const eq = line.indexOf("=");
    assert.ok(current && eq > 0, `unexpected line outside a section: ${raw}`);
    current[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return sections;
}

const EXPECTED = {
  "linux/oceanmail-app.ini": { Profile: "oceanmail-desktop", RemotingName: "oceanmail-desktop" },
  "windows/oceanmail-app.ini": { Profile: "OceanMail\\Desktop", RemotingName: "oceanmail-desktop" }
};

for (const [file, app] of Object.entries(EXPECTED)) {
  test(`${file} overrides only [App] Profile and RemotingName`, () => {
    // Name, Vendor, ID, Version and BuildID feed the update URL, the Windows
    // TaskBarIDs path, extension compatibility and MAR matching: never here.
    assert.deepEqual(parseIni(read(file)), { App: app });
  });
}

test("the Linux build ships oceanmail-app.ini next to the launcher", () => {
  assert.match(read("build-linux.sh"), /cp [^\n]*"\$PKG_DIR\/linux\/oceanmail-app\.ini" "\$APP\/"/);
});

test("the Windows build ships oceanmail-app.ini and the uninstaller removes it", () => {
  assert.match(read("build-windows.sh"), /"\$PKG_DIR\/windows\/oceanmail-app\.ini" > "\$STAGE\/oceanmail-app\.ini"/);
  assert.match(read("windows/installer.nsi"), /^\s*Delete "\$INSTDIR\\oceanmail-app\.ini"$/m);
});

test("OceanMail.exe passes -override <install dir>\\oceanmail-app.ini before -profile", () => {
  const src = read("windows/launcher.c");
  assert.match(src, /swprintf\(app_ini, BUF, L"%ls\\\\oceanmail-app\.ini", app_dir\);/);
  assert.match(src, /L"\\"%ls\\" -no-remote -override \\"%ls\\" -profile \\"%ls\\" %ls",\s*path, app_ini, profile,/);
  // A missing file is a visible startup error, not a silent fallback to
  // %APPDATA%\Thunderbird.
  assert.match(src, /GetFileAttributesW\(app_ini\) == INVALID_FILE_ATTRIBUTES\)\s*return fail\(/);
});

// Runs the real Linux launcher against a stub `thunderbird` that records its
// arguments and environment.
function linuxInstall({ withIni = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "om-override-"));
  const app = join(root, "app");
  mkdirSync(join(app, "thunderbird"), { recursive: true });
  copyFileSync(join(PKG, "linux/oceanmail-desktop"), join(app, "oceanmail-desktop"));
  copyFileSync(join(PKG, "common/oceanmail-user.js"), join(app, "oceanmail-user.js"));
  if (withIni) copyFileSync(join(PKG, "linux/oceanmail-app.ini"), join(app, "oceanmail-app.ini"));
  const out = join(root, "stub-out");
  writeFileSync(
    join(app, "thunderbird/thunderbird"),
    `#!/bin/sh\n{ printf '%s\\n' "$@"; echo "--"; echo "MOZ_LEGACY_HOME=\${MOZ_LEGACY_HOME:-}"; } > "${out}"\n`
  );
  chmodSync(join(app, "thunderbird/thunderbird"), 0o755);
  chmodSync(join(app, "oceanmail-desktop"), 0o755);
  const env = { PATH: process.env.PATH, HOME: join(root, "home"), XDG_DATA_HOME: join(root, "data") };
  return { root, app, out, env };
}

test("Linux launcher passes -override and sets MOZ_LEGACY_HOME=1", { skip: isWindows }, (t) => {
  const { root, app, out, env } = linuxInstall();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("sh", [join(app, "oceanmail-desktop"), "--headless"], { env });
  const [args, envLines] = readFileSync(out, "utf8").split("--\n");
  assert.deepEqual(args.trim().split("\n"), [
    "--name", "oceanmail-desktop", "--class", "OceanMail",
    "-no-remote", "-override", join(app, "oceanmail-app.ini"),
    "-profile", join(root, "data/oceanmail-desktop/profile"),
    "--headless"
  ]);
  assert.equal(envLines.trim(), "MOZ_LEGACY_HOME=1");
});

test("Linux launcher refuses to start without oceanmail-app.ini", { skip: isWindows }, (t) => {
  const { root, app, out, env } = linuxInstall({ withIni: false });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = spawnSync("sh", [join(app, "oceanmail-desktop")], { env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /missing .*oceanmail-app\.ini/);
  assert.equal(existsSync(out), false, "Thunderbird must not start without the override");
});

test("uninstall.sh --purge removes ~/.oceanmail-desktop and leaves ~/.thunderbird", { skip: isWindows }, (t) => {
  const root = mkdtempSync(join(tmpdir(), "om-uninstall-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  mkdirSync(join(home, ".oceanmail-desktop/Crash Reports"), { recursive: true });
  mkdirSync(join(home, ".thunderbird"), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: join(root, "data") };
  execFileSync("sh", [join(PKG, "linux/uninstall.sh"), "--purge", "--prefix", join(root, "prefix")], { env });
  assert.equal(existsSync(join(home, ".oceanmail-desktop")), false);
  assert.equal(existsSync(join(home, ".thunderbird")), true);
});

test("uninstall.sh without --purge keeps ~/.oceanmail-desktop", { skip: isWindows }, (t) => {
  const root = mkdtempSync(join(tmpdir(), "om-uninstall-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  mkdirSync(join(home, ".oceanmail-desktop"), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: join(root, "data") };
  execFileSync("sh", [join(PKG, "linux/uninstall.sh"), "--prefix", join(root, "prefix")], { env });
  assert.equal(existsSync(join(home, ".oceanmail-desktop")), true);
});
