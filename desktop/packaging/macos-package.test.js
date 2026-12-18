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

// desktop #26 (Gaeta's N2 on #1): no hardcoded minimum macOS; the build
// copies Thunderbird.app's own value and stops when it is missing.
test("macOS Info.plist takes its minimum macOS from the bundled Thunderbird", () => {
  const plist = read("./macos/Info.plist");
  assert.match(plist, /<key>LSMinimumSystemVersion<\/key>\s*<string>@MIN_MACOS@<\/string>/);
  assert.ok(!/\b10\.\d+\b/.test(plist), "no hardcoded macOS version");
  const build = read("./build-macos.sh");
  assert.match(build, /^TB_MIN_MACOS="\$\(plutil -extract LSMinimumSystemVersion raw -o - "\$RES\/Thunderbird\.app\/Contents\/Info\.plist" 2>\/dev\/null \|\| true\)"$/m);
  assert.match(build, /-e "s\/@MIN_MACOS@\/\$TB_MIN_MACOS\/"/);
  // The guard stops the build on an empty or malformed value, before the sed.
  const guard = build.slice(build.indexOf('case "$TB_MIN_MACOS" in'), build.indexOf("esac", build.indexOf('case "$TB_MIN_MACOS" in')));
  assert.match(guard, /''\|/);
  assert.match(guard, /exit 1/);
  assert.ok(build.indexOf('case "$TB_MIN_MACOS" in') < build.indexOf("s/@MIN_MACOS@/"));
});

test("macOS guard accepts a version and rejects an empty or malformed one", { skip: process.platform === "win32" && POSIX_ONLY }, () => {
  const build = read("./build-macos.sh");
  const start = build.indexOf('case "$TB_MIN_MACOS" in');
  const guard = build.slice(start, build.indexOf("esac", start) + 4);
  for (const [value, ok] of [["10.15", true], ["12.0", true], ["11", true], ["", false], ["10.15 ", false], ["<string>", false], [".1", false], ["10.", false]]) {
    const run = spawnSync("sh", ["-c", `TB_MIN_MACOS="$1"\n${guard}\necho ok`, "guard", value], { encoding: "utf8" });
    assert.equal(run.status === 0 && run.stdout.trim() === "ok", ok, `"${value}"`);
  }
});

// desktop #26 (Gaeta's N1 on #1): CI compares the pin with Mozilla's
// SHA256SUMS line and fails on a mismatch, instead of only printing it.
test("macOS CI fails when the dmg pin differs from Mozilla's SHA256SUMS", () => {
  const workflow = read("../../.github/workflows/desktop-packages.yml");
  const job = workflow.slice(workflow.indexOf("\n  macos:"));
  const step = job.slice(job.indexOf("Check the pinned macOS base against Mozilla's SHA256SUMS"));
  assert.match(step, /pin="\$\(cat packaging\/macos\/thunderbird-mac\.sha256\)"/);
  assert.match(step, /mac\/en-US\/Thunderbird 153\\\.9\\\.0esr\\\.dmg\$/);
  assert.match(step, /if \[ "\$published" != "\$pin" \]; then[\s\S]*?exit 1/);
  assert.ok(job.indexOf("Check the pinned macOS base") < job.indexOf("packaging/build-macos.sh"), "checked before the build");
  const version = read("./build-macos.sh").match(/^TB_VERSION="([^"]+)"$/m)[1];
  assert.ok(step.includes(`releases/${version}/SHA256SUMS`), "the same release as the build");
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

// desktop #23: the updater check works on a throwaway copy, checks both
// Mozilla downloads, and edits no Mozilla file (ADR-018).
test("macOS updater check touches only a temp copy and checks Mozilla's checksums", () => {
  const script = read("./macos/updater-check.sh");
  const code = script.replace(/^\s*#.*$/gm, "");
  assert.equal((code.match(/"\$APP"/g) || []).length, 1, "the installed bundle is only read, once");
  assert.match(code, /^ditto "\$APP" "\$COPY"$/m);
  assert.match(code, /^W="\$\(mktemp -d \/tmp\/om-update\.XXXXXX\)"$/m);
  assert.match(code, /SHA256SUMS/);
  assert.match(code, /SHA512SUMS/);
  assert.ok(!/omni\.ja|sed -i|plutil -(replace|insert)/.test(code), "no Mozilla file is edited");
  // ESR 153's updater command line (Gaeta's B1 on #23).
  assert.match(code, /^"\$UPDATER" 3 "\$UPD" "\$TB" "\$TB" first > /m);
  assert.match(code, /^echo pending > "\$UPD\/update\.status"$/m);
  assert.match(code, /^test "\$status" = "succeeded"$/m);
  assert.match(code, /^test "\$dist_ok" = yes$/m);
  const workflow = read("../../.github/workflows/desktop-packages.yml");
  const step = workflow.slice(workflow.indexOf("- name: Mozilla's updater inside the nested Thunderbird.app (desktop #23)"));
  // A gate since desktop #223: the step's own lines, up to the next step.
  const own = step.slice(0, step.indexOf("\n      - ", 1));
  assert.doesNotMatch(own, /continue-on-error/);
  assert.match(step, /packaging\/macos\/updater-check\.sh "\/tmp\/om-upd\/OceanMail Desktop\/OceanMail Desktop\.app"/);
});

// desktop #238: the gating checks retry Mozilla's server on transient
// failures (timeouts, 408/429/5xx, refused connections) but not on a 404,
// and download checksum files to a file so a retry starts the file over.
test("packaging CI retries Mozilla downloads in the gating checks", () => {
  const RETRY = "--retry 3 --retry-delay 5 --retry-connrefused";
  const code = read("./macos/updater-check.sh").replace(/^\s*#.*$/gm, "");
  assert.ok(code.includes(`fetch() { curl -fsSL ${RETRY} "$@"; }`));
  assert.equal((code.match(/\bcurl\b/g) || []).length, 1, "every download goes through fetch()");
  assert.equal((code.match(/^fetch -o /gm) || []).length, 4);
  assert.doesNotMatch(code, /--retry-all-errors/, "a 404 still fails at once");
  assert.doesNotMatch(code, /\|\s*grep/, "no download is piped into grep");
  const workflow = read("../../.github/workflows/desktop-packages.yml");
  const sums = workflow.split("\n").filter((l) => l.includes("ftp.mozilla.org/pub/thunderbird/releases/153.9.0esr/SHA256SUMS"));
  assert.equal(sums.length, 2, "the macOS pin step and the Windows checksum step");
  for (const line of sums) {
    assert.ok(line.includes(`curl -fsSL ${RETRY} -o "$RUNNER_TEMP/SHA256SUMS"`), line);
    assert.doesNotMatch(line, /\|/);
  }
});

// desktop #270: the unit-test workflow can be re-run on main by hand after a
// macOS arm64 runner-capacity cancel, without job guards that would turn a
// dispatched run's checks into "skipped".
test("desktop CI can be dispatched by hand, with no skipped-check guard", () => {
  const workflow = read("../../.github/workflows/oceanmail-desktop.yml");
  const on = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\npermissions:"));
  assert.match(on, /^  push:\n    branches: \[main\]$/m);
  assert.match(on, /^  pull_request:$/m);
  assert.match(on, /^  workflow_dispatch:$/m);
  assert.doesNotMatch(workflow, /^    if: .*workflow_dispatch/m);
  assert.match(workflow, /group: oceanmail-desktop-\$\{\{ github\.event_name \}\}-/);
});
