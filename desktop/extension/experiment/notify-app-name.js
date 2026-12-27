"use strict";

// Narrow Experiment for desktop #320: on Linux, Gecko shows desktop
// notifications through libnotify and calls notify_init(<brand name>), so
// every notification carries the app name "Thunderbird". Notification
// daemons that show the app name (dunst, mako, Xfce and others) then say
// Thunderbird. ADR-018 rules out editing Mozilla's brand files, so this sets
// libnotify's app name in OceanMail's own process instead, through
// js-ctypes:
//
//   notify_is_initted() ? notify_set_app_name(NAME) : leave it alone
//
// It never calls notify_init (desktop #335). Gecko initialises libnotify
// itself, at its first alert, and asks the notification server for its
// capabilities only when it is the one that initialises it. If anyone else
// initialises libnotify first, Gecko treats the server as missing, and
// every alert falls back to Thunderbird's own window instead of a desktop
// notification. CI showed exactly that when an AutoConfig file called
// notify_init before Gecko: no alert reached the notification server.
// So until Gecko has initialised libnotify this returns "not_initted", and
// background.js asks again later. Verified in CI by the #305 notification
// record (trial in #320: an alert shown after notify_set_app_name reached
// the server with this app name).
//
// The hint desktop-entry=oceanmail-desktop is unchanged; the summary of
// Thunderbird's own alerts is not (it is their text, not the app name).
// On any other platform, without libnotify, or if anything fails, it does
// nothing and says why. It never throws.

const APP_NAME = "OceanMail Desktop";
const LIBNOTIFY = "libnotify.so.4";

// Opened once and reused by later calls.
let libnotify = null;

// set | not_initted | not_linux | no_libnotify | not_applied | failed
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
    const setName = libnotify.declare("notify_set_app_name", abi, ctypes.void_t, ctypes.char.ptr);
    const getName = libnotify.declare("notify_get_app_name", abi, ctypes.char.ptr);

    if (!isInitted()) return "not_initted";
    setName(APP_NAME);
    const now = getName();
    if (now.isNull() || now.readString() !== APP_NAME) return "not_applied";
    return "set";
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
