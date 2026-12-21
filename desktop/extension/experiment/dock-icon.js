"use strict";

// Narrow Experiment for desktop #303 (from #292, docs/MACOS_DOCK_ICON.md):
// on macOS the running process is Mozilla's nested Thunderbird.app, so the
// Dock shows Thunderbird's icon. ADR-018 rules out editing Mozilla's files,
// so this sets the running app's icon instead, once at startup:
//
//   [[NSApplication sharedApplication] setApplicationIconImage:
//       [[NSImage alloc] initWithContentsOfFile:<launcher>/Contents/Resources/oceanmail.icns]]
//
// through js-ctypes and the Objective-C runtime (libobjc). Only the Dock
// tile (and the app switcher) change; the menu bar name and notifications
// stay Thunderbird's. On any other platform, in a dev launch without the
// launcher bundle, or if anything is missing, it does nothing and says why.
// It never throws.

const LAUNCHER_ICON = "oceanmail.icns";
const NESTED_APP = "Thunderbird.app";

// The launcher's icon path for a Thunderbird executable at `exePath`, or
// null when the executable is not inside an OceanMail launcher bundle:
//   <Launcher>.app/Contents/Resources/Thunderbird.app/Contents/MacOS/<exe>
// The launcher bundle may have been renamed, so only its `.app` suffix is
// required.
function launcherIconPath(exePath) {
  if (typeof exePath !== "string" || !exePath.startsWith("/")) return null;
  const parts = exePath.split("/");
  const n = parts.length;
  if (n < 8) return null;
  const [launcher, contents, resources, nested, nestedContents, macos, exe] = parts.slice(n - 7);
  if (!launcher.endsWith(".app") || launcher.length <= 4) return null;
  if (contents !== "Contents" || resources !== "Resources") return null;
  if (nested !== NESTED_APP || nestedContents !== "Contents" || macos !== "MacOS" || !exe) return null;
  return [...parts.slice(0, n - 4), LAUNCHER_ICON].join("/");
}

function runningExecutablePath() {
  return Cc["@mozilla.org/file/directory_service;1"]
    .getService(Ci.nsIProperties)
    .get("XREExeF", Ci.nsIFile).path;
}

function fileExists(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file.exists() && file.isFile();
}

// Returns "set" or "image_not_loaded". Throws if the runtime call fails.
function setApplicationIcon(iconPath) {
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const objc = ctypes.open("/usr/lib/libobjc.A.dylib");
  try {
    const id = ctypes.voidptr_t;
    const abi = ctypes.default_abi;
    const getClass = objc.declare("objc_getClass", abi, id, ctypes.char.ptr);
    const sel = objc.declare("sel_registerName", abi, id, ctypes.char.ptr);
    // One declaration per signature: on arm64 objc_msgSend must not be
    // called as a variadic function.
    const send0 = objc.declare("objc_msgSend", abi, id, id, id);
    const sendId = objc.declare("objc_msgSend", abi, id, id, id, id);
    const sendStr = objc.declare("objc_msgSend", abi, id, id, id, ctypes.char.ptr);
    const path = sendStr(getClass("NSString"), sel("stringWithUTF8String:"), iconPath);
    const image = sendId(send0(getClass("NSImage"), sel("alloc")), sel("initWithContentsOfFile:"), path);
    if (image.isNull()) return "image_not_loaded";
    const app = send0(getClass("NSApplication"), sel("sharedApplication"));
    sendId(app, sel("setApplicationIconImage:"), image);
    return "set";
  } finally {
    objc.close();
  }
}

// not_macos | no_launcher_bundle | icon_missing | image_not_loaded | set | failed
function applyDockIcon() {
  try {
    const os = Cc["@mozilla.org/xre/app-info;1"].getService(Ci.nsIXULRuntime).OS;
    if (os !== "Darwin") return "not_macos";
    const iconPath = launcherIconPath(runningExecutablePath());
    if (!iconPath) return "no_launcher_bundle";
    if (!fileExists(iconPath)) return "icon_missing";
    return setApplicationIcon(iconPath);
  } catch (err) {
    console.error("[OceanMail] could not set the Dock icon:", err);
    return "failed";
  }
}

var oceanmailDockIcon = class extends ExtensionAPI {
  getAPI(_context) {
    return {
      oceanmailDockIcon: {
        async applyDockIcon() {
          return applyDockIcon();
        }
      }
    };
  }
};
