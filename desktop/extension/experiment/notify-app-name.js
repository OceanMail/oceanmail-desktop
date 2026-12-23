"use strict";

// Narrow Experiment for desktop #320: on Linux, Gecko shows desktop
// notifications through libnotify and calls notify_init(<brand name>), so
// every notification carries the app name "Thunderbird". Notification
// daemons that show the app name (dunst, mako, Xfce and others) then say
// Thunderbird. ADR-018 rules out editing Mozilla's brand files, so this sets
// libnotify's app name in OceanMail's own process instead, once at startup,
// through js-ctypes:
//
//   notify_is_initted() ? notify_set_app_name(NAME) : notify_init(NAME)
//
// If Gecko has not initialised libnotify yet, notify_init(NAME) does it
// first; libnotify ignores a later notify_init, so Gecko's own call then
// leaves the name as it is. The library stays open for the life of the
// process, so that state is not lost if Gecko has not loaded it yet.
// Verified in CI by the #305 notification record (trial in #320: an alert
// shown after notify_set_app_name reached the server with this app name).
//
// The hint desktop-entry=oceanmail-desktop is unchanged; the summary of
// Thunderbird's own alerts is not (it is their text, not the app name).
// On any other platform, without libnotify, or if anything fails, it does
// nothing and says why. It never throws.

const APP_NAME = "OceanMail Desktop";
const LIBNOTIFY = "libnotify.so.4";

// Kept open for the life of the process (see above).
let libnotify = null;

// set | initialized | not_linux | no_libnotify | init_failed | not_applied | failed
function applyNotificationAppName() {
  try {
    const os = Cc["@mozilla.org/xre/app-info;1"].getService(Ci.nsIXULRuntime).OS;
    if (os !== "Linux") return "not_linux";
    const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
    if (!libnotify) {
      try {
        libnotify = ctypes.open(LIBNOTIFY);
      } catch (_err) {
        return "no_libnotify";
      }
    }
    const abi = ctypes.default_abi;
    const isInitted = libnotify.declare("notify_is_initted", abi, ctypes.bool);
    const init = libnotify.declare("notify_init", abi, ctypes.bool, ctypes.char.ptr);
    const setName = libnotify.declare("notify_set_app_name", abi, ctypes.void_t, ctypes.char.ptr);
    const getName = libnotify.declare("notify_get_app_name", abi, ctypes.char.ptr);

    let result;
    if (isInitted()) {
      setName(APP_NAME);
      result = "set";
    } else {
      if (!init(APP_NAME)) return "init_failed";
      result = "initialized";
    }
    const now = getName();
    if (now.isNull() || now.readString() !== APP_NAME) return "not_applied";
    return result;
  } catch (err) {
    console.error("[OceanMail] could not set the notification app name:", err);
    return "failed";
  }
}

var oceanmailNotifyAppName = class extends ExtensionAPI {
  getAPI(_context) {
    return {
      oceanmailNotifyAppName: {
        async applyNotificationAppName() {
          return applyNotificationAppName();
        }
      }
    };
  }
};
