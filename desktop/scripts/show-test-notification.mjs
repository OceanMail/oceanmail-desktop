#!/usr/bin/env node
// CI-only (desktop #305): asks a running OceanMail Desktop, started with
// `-marionette -remote-allow-system-access`, to show one desktop
// notification through Gecko's own alerts service, the path every
// OceanMail notification takes. The `linux` job records what reaches the
// notification server. Not part of the product and not packaged.
//
// Usage: node scripts/show-test-notification.mjs [port]

import { connect } from "./marionette-client.mjs";

const port = Number(process.argv[2] || 2828);

// Chrome context, parent process. nsIAlertNotification.init's later
// arguments are optional.
const SCRIPT = `
const alerts = Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService);
const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
alert.init("oceanmail-ci-305", "", "OceanMail CI", "Notification identity check (desktop #305)");
alerts.showAlert(alert);
return "shown";
`;

const client = await connect({ port });
try {
  await client.newSession();
  await client.setContext("chrome");
  console.log(`test notification: ${await client.executeScript(SCRIPT)}`);
  await client.deleteSession().catch(() => {});
} finally {
  client.close();
}
