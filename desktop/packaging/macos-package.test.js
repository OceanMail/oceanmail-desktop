// Desktop #125: macOS development-preview package. These tests check the
// files and the wiring; only the package CI run (desktop-packages.yml, job
// macos) proves that the bundle installs, starts and loads the extension.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const read = (path) => readFileSync(here(path), "utf8");
// The launcher and install scripts are #!/bin/sh; Windows cannot spawn them.
const POSIX_ONLY = "macOS launcher is a POSIX shell script";

function iniKeys(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith(";") && !l.startsWith("#"));
}

test("macOS override file sets only [App] Profile and RemotingName", () => {
  assert.deepEqual(iniKeys(read("./macos/oceanmail-app.ini")), [
    "[App]",
    "Profile=OceanMail Desktop",
    "RemotingName=oceanmail-desktop"
  ]);
});

test("macOS build ships the override file in the launcher bundle and the policy inside Thunderbird.app only", () => {
  const build = read("./build-macos.sh");
  assert.match(build, /^cp "\$PKG_DIR\/macos\/oceanmail-app\.ini" "\$RES\/"$/m);
  assert.match(build, /^cp "\$PKG_DIR\/common\/policies\.json" "\$TB_RES\/distribution\/policies\.json"$/m);
  assert.match(build, /^TB_RES="\$RES\/Thunderbird\.app\/Contents\/Resources"$/m);
  assert.ok(!/defaults write|\/Library\/Managed Preferences/.test(build), "no machine-wide or managed preferences");
  assert.ok(!/omni\.ja|application\.ini"? *>/.test(build), "no Mozilla file is rewritten");
  assert.match(build, /TB_SHA256="\$\(cat "\$PKG_DIR\/macos\/thunderbird-mac\.sha256"\)"/);
  assert.match(build, /"\$ACTUAL" != "\$TB_SHA256"/);
});

test("Info.plist names the launcher as the bundle executable", () => {
  const plist = read("./macos/Info.plist");
  assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>oceanmail-desktop<\/string>/);
  assert.match(plist, /<key>CFBundleIconFile<\/key>\s*<string>oceanmail<\/string>/);
  assert.match(plist, /<key>CFBundleShortVersionString<\/key>\s*<string>@VERSION@<\/string>/);
});

test("macOS uninstall --purge removes only OceanMail folders, never stock Thunderbird's", () => {
  const script = read("./macos/uninstall.sh");
  assert.ok(!/Library\/Thunderbird|Caches\/Thunderbird/.test(script.replace(/^#.*$/gm, "")));
});

// A fake installed bundle whose Thunderbird binary records its arguments.
function fakeBundle({ withOverride = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "om-125-")));
  const app = join(root, "OceanMail Desktop.app");
  const res = join(app, "Contents/Resources");
  const tbBin = join(res, "Thunderbird.app/Contents/MacOS");
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  mkdirSync(tbBin, { recursive: true });
  copyFileSync(here("./macos/oceanmail-desktop"), join(app, "Contents/MacOS/oceanmail-desktop"));
  chmodSync(join(app, "Contents/MacOS/oceanmail-desktop"), 0o755);
  copyFileSync(here("./common/oceanmail-user.js"), join(res, "oceanmail-user.js"));
  if (withOverride) copyFileSync(here("./macos/oceanmail-app.ini"), join(res, "oceanmail-app.ini"));
  const record = join(root, "record.json");
  writeFileSync(
    join(tbBin, "thunderbird"),
    `#!/bin/sh\nnode -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), crashReporter: process.env.MOZ_CRASHREPORTER_DISABLE }))' "${record}" "$@"\n`
  );
  chmodSync(join(tbBin, "thunderbird"), 0o755);
  const home = join(root, "home");
  mkdirSync(home);
  return { root, app, res, home, record };
}

const launch = ({ app, home }, args = []) =>
  spawnSync(join(app, "Contents/MacOS/oceanmail-desktop"), args, {
    env: { PATH: process.env.PATH, HOME: home },
    encoding: "utf8"
  });

test("macOS launcher writes the profile and passes -override before -profile", (t) => {
  if (process.platform === "win32") return t.skip(POSIX_ONLY);
  const b = fakeBundle();
  t.after(() => rmSync(b.root, { recursive: true, force: true }));
  const result = launch(b, ["--headless"]);
  assert.equal(result.status, 0, result.stderr);
  const profile = join(b.home, "Library/Application Support/OceanMail Desktop/Profile");
  const record = JSON.parse(readFileSync(b.record, "utf8"));
  assert.deepEqual(record.args, [
    "-override", join(b.res, "oceanmail-app.ini"),
    "-no-remote", "-profile", profile, "--headless"
  ]);
  assert.equal(record.crashReporter, "1");
  assert.equal(readFileSync(join(profile, "user.js"), "utf8"), read("./common/oceanmail-user.js"));
  assert.equal(readFileSync(join(profile, "extensions/oceanmail@oceanmail.dev"), "utf8"), join(b.res, "extension"));
  assert.equal(readFileSync(join(profile, "extensions/oceanmail-theme@oceanmail.dev"), "utf8"), join(b.res, "theme"));
  assert.ok(!existsSync(join(b.home, "Library/Thunderbird")), "stock Thunderbird folder not created");
});

test("macOS launcher with no override file stops with an error and starts nothing", (t) => {
  if (process.platform === "win32") return t.skip(POSIX_ONLY);
  const b = fakeBundle({ withOverride: false });
  t.after(() => rmSync(b.root, { recursive: true, force: true }));
  const result = launch(b);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /oceanmail-app\.ini is missing\. Reinstall OceanMail Desktop\./);
  assert.ok(!existsSync(b.record), "Thunderbird was not started");
  assert.ok(!existsSync(join(b.home, "Library")), "no profile was created");
});

test("macOS uninstall keeps the profile; --purge removes it and Gecko's OceanMail folders only", (t) => {
  if (process.platform === "win32") return t.skip(POSIX_ONLY);
  const root = mkdtempSync(join(tmpdir(), "om-125-un-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const prefix = join(root, "Applications");
  const lib = join(home, "Library");
  const seed = () => {
    for (const d of [
      "Application Support/OceanMail Desktop/Profile",
      "OceanMail Desktop/Crash Reports",
      "Caches/OceanMail Desktop",
      "Thunderbird/Profiles",
      "Caches/Thunderbird"
    ]) mkdirSync(join(lib, d), { recursive: true });
    mkdirSync(join(prefix, "OceanMail Desktop.app/Contents"), { recursive: true });
  };
  const uninstall = (...args) =>
    spawnSync("sh", [here("./macos/uninstall.sh"), "--prefix", prefix, ...args], {
      env: { PATH: process.env.PATH, HOME: home },
      encoding: "utf8"
    });

  seed();
  assert.equal(uninstall().status, 0);
  assert.ok(!existsSync(join(prefix, "OceanMail Desktop.app")));
  assert.ok(existsSync(join(lib, "Application Support/OceanMail Desktop/Profile")));

  seed();
  assert.equal(uninstall("--purge").status, 0);
  assert.ok(!existsSync(join(lib, "Application Support/OceanMail Desktop")));
  assert.ok(!existsSync(join(lib, "OceanMail Desktop")));
  assert.ok(!existsSync(join(lib, "Caches/OceanMail Desktop")));
  assert.ok(existsSync(join(lib, "Thunderbird/Profiles")), "stock Thunderbird's folder is never touched");
  assert.ok(existsSync(join(lib, "Caches/Thunderbird")), "stock Thunderbird's cache is never touched");
});
