// Runs the privileged dock-icon.js Experiment (desktop #303) in a Node vm
// sandbox with fake Thunderbird globals and a fake js-ctypes. STATIC / UNIT
// only: proves the path logic, the do-nothing cases and the order of the
// Objective-C calls, not that macOS changes the Dock tile. The `macos` CI
// job's Dock crop is the evidence for that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("./dock-icon.js", import.meta.url), "utf8");
const LAUNCHER = "/Users/sam/Applications/OceanMail Desktop.app";
const EXE = `${LAUNCHER}/Contents/Resources/Thunderbird.app/Contents/MacOS/thunderbird`;
const ICON = `${LAUNCHER}/Contents/Resources/oceanmail.icns`;

// A fake ctypes whose functions record what they are called with. Objects
// are plain { name } records; isNull() is false unless `nullImage` is set.
function fakeCtypes({ nullImage = false, throwOnOpen = false } = {}) {
  const log = { opened: [], closed: 0, sends: [] };
  const ptr = (name) => ({ name, isNull: () => false });
  const library = {
    declare(symbol) {
      if (symbol === "objc_getClass") return (name) => ptr(`class:${name}`);
      if (symbol === "sel_registerName") return (name) => ptr(name);
      if (symbol === "objc_msgSend") {
        return (receiver, selector, arg) => {
          log.sends.push([receiver.name, selector.name, typeof arg === "string" ? arg : arg?.name]);
          if (selector.name === "initWithContentsOfFile:") {
            return nullImage ? { name: "nil", isNull: () => true } : ptr("image");
          }
          if (selector.name === "stringWithUTF8String:") return ptr(`string:${arg}`);
          return ptr(`${receiver.name}.${selector.name}`);
        };
      }
      throw new Error(`unexpected symbol ${symbol}`);
    },
    close() { log.closed++; }
  };
  const ctypes = {
    voidptr_t: "voidptr_t",
    default_abi: "default_abi",
    char: { ptr: "char*" },
    open(path) {
      log.opened.push(path);
      if (throwOnOpen) throw new Error("couldn't open library");
      return library;
    }
  };
  return { ctypes, log };
}

function load({ os = "Darwin", exe = EXE, files = [ICON], ctypes = fakeCtypes() } = {}) {
  const errors = [];
  const sandbox = {
    console: { error: (...args) => errors.push(args) },
    Cc: {
      "@mozilla.org/xre/app-info;1": { getService: () => ({ OS: os }) },
      "@mozilla.org/file/directory_service;1": {
        getService: () => ({ get: (key) => { assert.equal(key, "XREExeF"); return { path: exe }; } })
      },
      "@mozilla.org/file/local;1": {
        createInstance: () => {
          let path = null;
          return {
            initWithPath(p) { path = p; },
            exists: () => files.includes(path),
            isFile: () => files.includes(path)
          };
        }
      }
    },
    Ci: { nsIXULRuntime: {}, nsIProperties: {}, nsIFile: {} },
    ChromeUtils: {
      importESModule(url) {
        assert.equal(url, "resource://gre/modules/ctypes.sys.mjs");
        return { ctypes: ctypes.ctypes };
      }
    },
    ExtensionAPI: class {}
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${SOURCE}\nthis.api = new oceanmailDockIcon().getAPI().oceanmailDockIcon;\nthis.launcherIconPath = launcherIconPath;`,
    sandbox
  );
  return { api: sandbox.api, launcherIconPath: sandbox.launcherIconPath, errors, log: ctypes.log };
}

test("the launcher's icon is found from the nested Thunderbird executable", () => {
  const { launcherIconPath } = load();
  assert.equal(launcherIconPath(EXE), ICON);
  // A renamed launcher bundle still works.
  assert.equal(
    launcherIconPath("/Applications/Mail at Sea.app/Contents/Resources/Thunderbird.app/Contents/MacOS/thunderbird"),
    "/Applications/Mail at Sea.app/Contents/Resources/oceanmail.icns"
  );
});

test("an executable outside a launcher bundle has no launcher icon", () => {
  const { launcherIconPath } = load();
  for (const exe of [
    "/Applications/Thunderbird.app/Contents/MacOS/thunderbird", // stock Thunderbird
    "/Users/sam/dev/thunderbird/Thunderbird.app/Contents/MacOS/thunderbird", // dev launch
    "/Users/sam/OceanMail/Contents/Resources/Thunderbird.app/Contents/MacOS/thunderbird", // no .app
    "/Users/sam/X.app/Contents/Resources/Firefox.app/Contents/MacOS/firefox",
    "/Users/sam/X.app/Contents/Resources/Thunderbird.app/Contents/MacOS/",
    "/.app/Contents/Resources/Thunderbird.app/Contents/MacOS/thunderbird",
    "relative/X.app/Contents/Resources/Thunderbird.app/Contents/MacOS/thunderbird",
    "",
    null
  ]) {
    assert.equal(launcherIconPath(exe), null, String(exe));
  }
});

test("on macOS inside the launcher it sets the app icon from oceanmail.icns", async () => {
  const { api, log, errors } = load();
  assert.equal(await api.applyDockIcon(), "set");
  assert.deepEqual(log.opened, ["/usr/lib/libobjc.A.dylib"]);
  assert.deepEqual(log.sends, [
    ["class:NSString", "stringWithUTF8String:", ICON],
    ["class:NSImage", "alloc", undefined],
    ["class:NSImage.alloc", "initWithContentsOfFile:", `string:${ICON}`],
    ["class:NSApplication", "sharedApplication", undefined],
    ["class:NSApplication.sharedApplication", "setApplicationIconImage:", "image"]
  ]);
  assert.equal(log.closed, 1, "the library is closed again");
  assert.deepEqual(errors, []);
});

test("not macOS: nothing is loaded or called", async () => {
  for (const os of ["Linux", "WINNT"]) {
    const { api, log } = load({ os });
    assert.equal(await api.applyDockIcon(), "not_macos");
    assert.deepEqual(log.opened, []);
  }
});

test("a dev launch or stock layout does nothing", async () => {
  const { api, log } = load({ exe: "/Users/sam/dev/Thunderbird.app/Contents/MacOS/thunderbird" });
  assert.equal(await api.applyDockIcon(), "no_launcher_bundle");
  assert.deepEqual(log.opened, []);
});

test("a missing icon file does nothing", async () => {
  const { api, log } = load({ files: [] });
  assert.equal(await api.applyDockIcon(), "icon_missing");
  assert.deepEqual(log.opened, []);
});

test("an icon AppKit cannot load leaves the Dock alone", async () => {
  const ctypes = fakeCtypes({ nullImage: true });
  const { api, log } = load({ ctypes });
  assert.equal(await api.applyDockIcon(), "image_not_loaded");
  assert.ok(!log.sends.some(([, selector]) => selector === "setApplicationIconImage:"));
  assert.equal(log.closed, 1);
});

test("a native failure is reported as failed and logged, never thrown", async () => {
  const ctypes = fakeCtypes({ throwOnOpen: true });
  const { api, errors } = load({ ctypes });
  assert.equal(await api.applyDockIcon(), "failed");
  assert.equal(errors.length, 1);
});
