// Runs the privileged notify-app-name.js Experiment (desktop #320) in a Node
// vm sandbox with fake Thunderbird globals and a fake js-ctypes standing in
// for libnotify. STATIC / UNIT only: proves the do-nothing cases and which
// libnotify calls are made, not what a notification server receives. The
// `linux` CI job's #305 notification record is the evidence for that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("./notify-app-name.js", import.meta.url), "utf8");

// A fake libnotify with libnotify's own rules: notify_init sets the name
// only when not yet initialised, notify_set_app_name always does.
function fakeCtypes({ initted = false, name = initted ? "Thunderbird" : null, throwOnOpen = false,
  initFails = false, ignoreSetName = false, throwOnDeclare = false } = {}) {
  const state = { initted, name };
  const log = { opened: [], closed: 0, calls: [] };
  const str = (value) => ({ isNull: () => value === null, readString: () => value });
  const library = {
    declare(symbol) {
      if (throwOnDeclare) throw new Error(`couldn't find function symbol ${symbol}`);
      switch (symbol) {
        case "notify_is_initted": return () => { log.calls.push([symbol]); return state.initted; };
        case "notify_init": return (n) => {
          log.calls.push([symbol, n]);
          if (initFails) return false;
          if (!state.initted) { state.initted = true; state.name = n; }
          return true;
        };
        case "notify_set_app_name": return (n) => { log.calls.push([symbol, n]); if (!ignoreSetName) state.name = n; };
        case "notify_get_app_name": return () => { log.calls.push([symbol]); return str(state.name); };
        default: throw new Error(`unexpected symbol ${symbol}`);
      }
    },
    close() { log.closed++; }
  };
  const ctypes = {
    default_abi: "default_abi",
    bool: "bool",
    void_t: "void_t",
    char: { ptr: "char*" },
    open(path) {
      log.opened.push(path);
      if (throwOnOpen) throw new Error("couldn't open library");
      return library;
    }
  };
  return { ctypes, log, state };
}

function load({ os = "Linux", ctypes = fakeCtypes() } = {}) {
  const errors = [];
  const sandbox = {
    console: { error: (...args) => errors.push(args) },
    Cc: { "@mozilla.org/xre/app-info;1": { getService: () => ({ OS: os }) } },
    Ci: { nsIXULRuntime: {} },
    ChromeUtils: {
      importESModule(url) {
        assert.equal(url, "resource://gre/modules/ctypes.sys.mjs");
        return { ctypes: ctypes.ctypes };
      }
    },
    ExtensionAPI: class {}
  };
  vm.createContext(sandbox);
  vm.runInContext(`${SOURCE}\nthis.api = new oceanmailNotifyAppName().getAPI().oceanmailNotifyAppName;`, sandbox);
  return { api: sandbox.api, errors, log: ctypes.log, state: ctypes.state };
}

test("Gecko already initialised libnotify: the app name is set to OceanMail Desktop", async () => {
  const { api, log, state, errors } = load({ ctypes: fakeCtypes({ initted: true }) });
  assert.equal(await api.applyNotificationAppName(), "set");
  assert.deepEqual(log.opened, ["libnotify.so.4"]);
  assert.deepEqual(log.calls, [
    ["notify_is_initted"],
    ["notify_set_app_name", "OceanMail Desktop"],
    ["notify_get_app_name"]
  ]);
  assert.equal(state.name, "OceanMail Desktop");
  assert.deepEqual(errors, []);
});

// #335: initialising libnotify before Gecko does makes Gecko skip its
// server-capability probe and treat desktop notifications as unavailable.
test("not initialised yet: libnotify is left alone and the result says to ask again", async () => {
  const { api, log, state, errors } = load();
  assert.equal(await api.applyNotificationAppName(), "not_initted");
  assert.deepEqual(log.calls, [["notify_is_initted"]]);
  assert.equal(state.initted, false, "notify_init is never called");
  assert.equal(state.name, null);
  assert.deepEqual(errors, []);
});

test("asked again after Gecko initialised libnotify, it sets the name with the same open library", async () => {
  const { api, log, state } = load();
  assert.equal(await api.applyNotificationAppName(), "not_initted");
  // Gecko's first alert: its own notify_init with the brand name.
  state.initted = true;
  state.name = "Thunderbird";
  assert.equal(await api.applyNotificationAppName(), "set");
  assert.equal(state.name, "OceanMail Desktop");
  assert.equal(log.closed, 0);
  assert.deepEqual(log.opened, ["libnotify.so.4"]);
  assert.ok(!log.calls.some(([s]) => s === "notify_init"));
});

test("not Linux: nothing is loaded or called", async () => {
  for (const os of ["Darwin", "WINNT"]) {
    const { api, log } = load({ os });
    assert.equal(await api.applyNotificationAppName(), "not_linux");
    assert.deepEqual(log.opened, []);
  }
});

test("no libnotify on the system: does nothing and logs nothing", async () => {
  const { api, errors } = load({ ctypes: fakeCtypes({ throwOnOpen: true }) });
  assert.equal(await api.applyNotificationAppName(), "no_libnotify");
  assert.deepEqual(errors, []);
});

test("a name that does not stick reads not_applied", async () => {
  const { api } = load({ ctypes: fakeCtypes({ initted: true, ignoreSetName: true }) });
  assert.equal(await api.applyNotificationAppName(), "not_applied");
});

test("a native failure is reported as failed and logged, never thrown", async () => {
  const { api, errors } = load({ ctypes: fakeCtypes({ throwOnDeclare: true }) });
  assert.equal(await api.applyNotificationAppName(), "failed");
  assert.equal(errors.length, 1);
});

test("the Experiment never declares notify_init (#335)", () => {
  assert.doesNotMatch(SOURCE, /declare\(\s*["']notify_init["']/);
});
