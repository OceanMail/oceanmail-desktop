#!/usr/bin/env python3
"""CI-only (desktop #305): a stand-in desktop notification server.

Owns org.freedesktop.Notifications on the session bus and writes every
Notify call it receives as one JSON line to the file named on the command
line: app name, app icon, summary, body, actions and the hints, with binary
image data reduced to its size. It shows nothing. Used by the `linux` job to
record which app name and icon OceanMail's notifications carry. Not part of
the product and not packaged.

Needs python3-dbus and python3-gi. Usage: fake-notification-server.py <log>
"""

import json
import sys

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

BUS_NAME = "org.freedesktop.Notifications"
PATH = "/org/freedesktop/Notifications"


def plain(value):
    """dbus values to JSON; byte arrays and image structs become a size."""
    if isinstance(value, (dbus.Array, list)) and value and isinstance(value[0], dbus.Byte):
        return {"bytes": len(value)}
    if isinstance(value, (dbus.Struct, tuple)):
        return {"struct_fields": len(value)}
    if isinstance(value, (dbus.Array, list)):
        return [plain(v) for v in value]
    if isinstance(value, (dbus.Dictionary, dict)):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, dbus.Boolean):
        return bool(value)
    if isinstance(value, (dbus.Byte, dbus.Int16, dbus.Int32, dbus.Int64, dbus.UInt16, dbus.UInt32, dbus.UInt64)):
        return int(value)
    return str(value)


class Server(dbus.service.Object):
    def __init__(self, bus, log_path):
        super().__init__(bus, PATH)
        self.log_path = log_path
        self.next_id = 1

    @dbus.service.method(BUS_NAME, in_signature="", out_signature="as")
    def GetCapabilities(self):
        return ["body", "actions", "icon-static", "persistence"]

    @dbus.service.method(BUS_NAME, in_signature="", out_signature="ssss")
    def GetServerInformation(self):
        return ["oceanmail-ci-fake", "OceanMail CI", "1", "1.2"]

    @dbus.service.method(BUS_NAME, in_signature="susssasa{sv}i", out_signature="u")
    def Notify(self, app_name, replaces_id, app_icon, summary, body, actions, hints, timeout):
        record = {
            "app_name": str(app_name),
            "app_icon": str(app_icon),
            "summary": str(summary),
            "body": str(body),
            "actions": [str(a) for a in actions],
            "hints": plain(hints),
        }
        with open(self.log_path, "a", encoding="utf-8") as log:
            log.write(json.dumps(record, sort_keys=True) + "\n")
        nid = int(replaces_id) or self.next_id
        self.next_id += 1
        return dbus.UInt32(nid)

    @dbus.service.method(BUS_NAME, in_signature="u", out_signature="")
    def CloseNotification(self, nid):
        pass


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: fake-notification-server.py <log>")
    DBusGMainLoop(set_as_default=True)
    bus = dbus.SessionBus()
    name = dbus.service.BusName(BUS_NAME, bus, do_not_queue=True)
    Server(bus, sys.argv[1])
    print("fake notification server ready", flush=True)
    GLib.MainLoop().run()
    del name


if __name__ == "__main__":
    main()
