#!/usr/bin/env node
// CI-only trial (desktop #320): can OceanMail change the app name that
// Gecko's Linux desktop notifications carry, without editing Mozilla's
// files? Gecko loads libnotify and calls notify_init(<brand name>), so the
// name is "Thunderbird". This asks a running OceanMail Desktop (started with
// `-marionette -remote-allow-system-access`) to call libnotify through
// js-ctypes in its own process, then show one more alert. The `linux` job
// records what reaches the notification server. Not part of the product and
// not packaged; it is removed once #320 is decided.
//
// Usage: node scripts/notify-app-name-trial.mjs [port]

import { connect } from "./marionette-client.mjs";

const port = Number(process.argv[2] || 2828);

// Chrome context, parent process. Reports libnotify's state before and
// after, so the record shows whether Gecko had already initialised it.
const SCRIPT = `
const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
const out = {};
let lib;
try {
  lib = ctypes.open("libnotify.so.4");
} catch (e) {
  return JSON.stringify({ error: "libnotify.so.4 not loadable: " + e });
}
try {
  const abi = ctypes.default_abi;
  const isInitted = lib.declare("notify_is_initted", abi, ctypes.bool);
  const init = lib.declare("notify_init", abi, ctypes.bool, ctypes.char.ptr);
  const getName = lib.declare("notify_get_app_name", abi, ctypes.char.ptr);
  const setName = lib.declare("notify_set_app_name", abi, ctypes.void_t, ctypes.char.ptr);
  const name = () => { const p = getName(); return p.isNull() ? null : p.readString(); };
  out.inittedBefore = isInitted();
  out.nameBefore = out.inittedBefore ? name() : null;
  if (out.inittedBefore) {
    setName("OceanMail Desktop");
    out.call = "notify_set_app_name";
  } else {
    out.call = "notify_init";
    out.initResult = init("OceanMail Desktop");
  }
  out.inittedAfter = isInitted();
  out.nameAfter = out.inittedAfter ? name() : null;
} catch (e) {
  out.error = String(e);
} finally {
  lib.close();
}
const alerts = Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService);
const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
alert.init("oceanmail-ci-320", "", "OceanMail CI", "App name trial (desktop #320)");
alerts.showAlert(alert);
out.shown = true;
return JSON.stringify(out);
`;

const client = await connect({ port });
try {
  await client.newSession();
  await client.setContext("chrome");
  console.log(`notify app name trial (desktop #320): ${await client.executeScript(SCRIPT)}`);
  await client.deleteSession().catch(() => {});
} finally {
  client.close();
}
