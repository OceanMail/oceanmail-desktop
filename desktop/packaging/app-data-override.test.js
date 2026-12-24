// Desktop #126 part 1: the launcher -override file that moves Gecko's own
// app-data folder (crash-report and ping markers) out of stock Thunderbird's
// folder. These tests check the files and the wiring; only the package CI
// run (desktop-packages.yml) proves that Gecko honours the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const read = (path) => readFileSync(here(path), "utf8");

// Gecko's nsINIParser: [Section] headers, key=value lines, and lines that
// start with ; or # are comments.
function parseIni(text) {
  const sections = {};
  let current = null;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith(";") || line.startsWith("#")) return;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      current = header[1];
      assert.ok(!(current in sections), `duplicate section [${current}]`);
      sections[current] = {};
      return;
    }
    const pair = /^([^=]+)=(.*)$/.exec(line);
    assert.ok(pair && current, `line ${index + 1} is not key=value inside a section: ${raw}`);
    assert.ok(!(pair[1] in sections[current]), `duplicate key ${pair[1]}`);
    sections[current][pair[1]] = pair[2];
  });
  return sections;
}

test("override files set only [App] Profile and RemotingName, per platform", () => {
  assert.deepEqual(parseIni(read("./linux/oceanmail-app.ini")), {
    App: { Profile: "oceanmail-desktop", RemotingName: "oceanmail-desktop" }
  });
  assert.deepEqual(parseIni(read("./windows/oceanmail-app.ini")), {
    App: { Profile: "OceanMail\\Desktop", RemotingName: "oceanmail-desktop" }
  });
});

test("override files never set the keys the update URL, add-on compatibility and update matching depend on", () => {
  for (const file of ["./linux/oceanmail-app.ini", "./windows/oceanmail-app.ini"]) {
    const ini = parseIni(read(file));
    for (const key of ["Name", "Vendor", "ID", "Version", "BuildID"]) {
      assert.ok(!(key in (ini.App || {})), `${file} sets [App] ${key}`);
    }
    assert.deepEqual(Object.keys(ini), ["App"], `${file} has only an [App] section`);
  }
});

test("build scripts ship the override file beside the launcher, outside thunderbird/", () => {
  assert.match(read("./build-linux.sh"), /^cp "\$PKG_DIR\/linux\/oceanmail-app\.ini" "\$APP\/"$/m);
  assert.match(read("./build-windows.sh"), /^cp "\$PKG_DIR\/windows\/oceanmail-app\.ini" "\$STAGE\/"$/m);
});

test("Windows launcher checks for the file and passes -override before -profile", () => {
  const source = read("./windows/launcher.c");
  assert.ok(source.includes('format(override_ini, BUF, L"%ls\\\\oceanmail-app.ini", app_dir))'));
  assert.match(source, /GetFileAttributesW\(override_ini\)[\s\S]*?return fail\(/);
  assert.match(source, /L"\\"%ls\\" -override \\"%ls\\" -no-remote -profile \\"%ls\\" %ls",\s*path, override_ini, profile,/);
  // The check comes before anything is written into the profile.
  assert.ok(source.indexOf("GetFileAttributesW(override_ini)") < source.indexOf("SHCreateDirectoryExW"));
});

test("Windows launcher stops when a path or the command line does not fit (#327)", () => {
  const source = read("./windows/launcher.c");
  const main = source.slice(source.indexOf("int WINAPI wWinMain("));
  // Every formatted text in wWinMain goes through the checked helper.
  assert.doesNotMatch(main, /\bv?swprintf\(/);
  assert.equal(main.match(/\bformat\(/g).length, 11);
  assert.match(source, /#define CMDLINE_MAX 32767\b/);
  assert.match(main, /if \(!format\(cmdline, CMDLINE_MAX,[\s\S]*?return too_long\(/);
  assert.ok(main.indexOf("format(cmdline") < main.indexOf("CreateProcessW("));
});

test("Windows uninstall removes the override file", () => {
  const nsi = read("./windows/installer.nsi");
  const uninstall = nsi.slice(nsi.indexOf('Section "Uninstall"'));
  assert.match(uninstall, /Delete "\$INSTDIR\\oceanmail-app\.ini"/);
});

// The next three tests run the real Linux shell scripts. They need a Linux
// shell and GNU readlink: on macOS `readlink -f` resolves the temp folder's
// /var symlink to /private/var, and on Windows a #!/bin/sh script cannot be
// spawned. The packaging is Linux-only, so off Linux they skip visibly; the
// static checks above run on every platform.
const LINUX_ONLY = "Linux packaging; runs on Linux";

// Runs the real Linux launcher from a temporary install folder whose
// thunderbird/thunderbird is a stub that records its arguments and the
// MOZ_* environment instead of starting Gecko.
function fakeLinuxInstall({ withOverride = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "om-126-"));
  const app = join(root, "app");
  mkdirSync(join(app, "thunderbird"), { recursive: true });
  copyFileSync(here("./linux/oceanmail-desktop"), join(app, "oceanmail-desktop"));
  chmodSync(join(app, "oceanmail-desktop"), 0o755);
  copyFileSync(here("./common/oceanmail-user.js"), join(app, "oceanmail-user.js"));
  if (withOverride) copyFileSync(here("./linux/oceanmail-app.ini"), join(app, "oceanmail-app.ini"));
  const record = join(root, "record.json");
  writeFileSync(
    join(app, "thunderbird", "thunderbird"),
    `#!/bin/sh\nnode -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), legacyHome: process.env.MOZ_LEGACY_HOME, crashReporter: process.env.MOZ_CRASHREPORTER_DISABLE }))' "${record}" "$@"\n`
  );
  chmodSync(join(app, "thunderbird", "thunderbird"), 0o755);
  const home = join(root, "home");
  mkdirSync(home);
  return { root, app, home, record };
}

function runLauncher({ app, home }, args = []) {
  const env = { PATH: process.env.PATH, HOME: home };
  return spawnSync(join(app, "oceanmail-desktop"), args, { env, encoding: "utf8" });
}

test("Linux launcher passes -override <install dir>/oceanmail-app.ini and exports MOZ_LEGACY_HOME=1", (t) => {
  if (process.platform !== "linux") {
    t.skip(LINUX_ONLY);
    return;
  }
  const install = fakeLinuxInstall();
  t.after(() => rmSync(install.root, { recursive: true, force: true }));
  const result = runLauncher(install, ["--headless"]);
  assert.equal(result.status, 0, result.stderr);
  const record = JSON.parse(readFileSync(install.record, "utf8"));
  const profile = join(install.home, ".local/share/oceanmail-desktop/profile");
  assert.deepEqual(record.args, [
    "--name", "oceanmail-desktop", "--class", "OceanMail",
    "-override", join(install.app, "oceanmail-app.ini"),
    "-no-remote", "-profile", profile, "--headless"
  ]);
  assert.equal(record.legacyHome, "1");
  assert.equal(record.crashReporter, "1");
});

test("Linux launcher with no override file stops with an error and starts nothing", (t) => {
  if (process.platform !== "linux") {
    t.skip(LINUX_ONLY);
    return;
  }
  const install = fakeLinuxInstall({ withOverride: false });
  t.after(() => rmSync(install.root, { recursive: true, force: true }));
  const result = runLauncher(install);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /oceanmail-app\.ini is missing\. Reinstall OceanMail Desktop\./);
  assert.ok(!existsSync(install.record), "Thunderbird was not started");
  assert.ok(!existsSync(join(install.home, ".local/share/oceanmail-desktop")), "no profile was created");
});

test("Linux uninstall --purge removes ~/.oceanmail-desktop and its cache; plain uninstall keeps it and the profile", (t) => {
  if (process.platform !== "linux") {
    t.skip(LINUX_ONLY);
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "om-126-un-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const prefix = join(root, "prefix");
  const seed = () => {
    mkdirSync(join(home, ".oceanmail-desktop", "Crash Reports"), { recursive: true });
    mkdirSync(join(home, ".cache/oceanmail-desktop"), { recursive: true });
    mkdirSync(join(home, ".cache/thunderbird"), { recursive: true });
    mkdirSync(join(home, ".local/share/oceanmail-desktop/profile"), { recursive: true });
    mkdirSync(join(home, ".thunderbird"), { recursive: true });
    mkdirSync(join(prefix, "lib/oceanmail-desktop"), { recursive: true });
  };
  const uninstall = (...args) =>
    spawnSync("sh", [here("./linux/uninstall.sh"), "--prefix", prefix, ...args], {
      env: { PATH: process.env.PATH, HOME: home },
      encoding: "utf8"
    });

  seed();
  assert.equal(uninstall().status, 0);
  assert.ok(existsSync(join(home, ".oceanmail-desktop")));
  assert.ok(existsSync(join(home, ".cache/oceanmail-desktop")));
  assert.ok(existsSync(join(home, ".local/share/oceanmail-desktop/profile")));

  seed();
  assert.equal(uninstall("--purge").status, 0);
  assert.ok(!existsSync(join(home, ".oceanmail-desktop")));
  assert.ok(!existsSync(join(home, ".cache/oceanmail-desktop")));
  assert.ok(!existsSync(join(home, ".local/share/oceanmail-desktop")));
  assert.ok(existsSync(join(home, ".thunderbird")), "stock Thunderbird's folder is never touched");
  assert.ok(existsSync(join(home, ".cache/thunderbird")), "stock Thunderbird's cache is never touched");
});

test("package CI fails, not warns, when stock Thunderbird's app-data folder appears", () => {
  const workflow = readFileSync(here("../../.github/workflows/desktop-packages.yml"), "utf8");
  assert.ok(!/::warning::stock Thunderbird directory/.test(workflow));
  assert.match(workflow, /for d in "\$HOME\/\.thunderbird" "\$HOME\/\.cache\/thunderbird"; do/);
  // desktop #27: only the 153esr crash helper's log may appear in the
  // crash-helper folders; any other file there fails the job.
  assert.match(workflow, /for d in "\$HOME\/Library\/Thunderbird" "\$HOME\/Library\/Caches\/Thunderbird"; do/);
  assert.match(workflow, /ch="\$HOME\/\.mozilla\/thunderbird"\n/);
  assert.match(workflow, /ch="\$HOME\/Library\/Application Support\/Thunderbird"\n/);
  assert.equal(workflow.split('! -path "$ch/Crash Reports/crash_helper_server*.log"').length - 1, 2);
  assert.match(workflow, /-notlike "\$chDir\\Crash Reports\\crash_helper_server\*\.log"/);
  assert.match(workflow, /::error::stock Thunderbird directory \$d was created"[^\n]*\n\s*exit 1/);
  assert.match(workflow, /throw "stock Thunderbird directory %LOCALAPPDATA%\\Thunderbird was created"/);
  assert.match(workflow, /throw "stock Thunderbird directory %APPDATA%\\Thunderbird was created"/);
  assert.match(workflow, /test ! -e "\$HOME\/\.oceanmail-desktop"/);
  assert.match(workflow, /test ! -e "\$HOME\/\.cache\/oceanmail-desktop"/);
});
