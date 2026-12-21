#!/usr/bin/env node
// CI trial for desktop #292, macOS only: can OceanMail's icon replace
// Thunderbird's in the Dock at run time, without editing Mozilla's files?
//
// It connects to a running OceanMail Desktop started with -marionette, and in
// the chrome (system) context uses js-ctypes to call
// [NSApp setApplicationIconImage:] with the launcher bundle's oceanmail.icns.
// That is the call a privileged experiment in the extension would make.
// The `macos` job takes a Dock crop before and after; the result is judged by
// eye. Not part of the product.
//
// Usage: node scripts/macos-dock-icon-trial.mjs <path to oceanmail.icns> [port]

import net from "node:net";

const [icnsPath, portArg] = process.argv.slice(2);
if (!icnsPath) {
  console.error("usage: macos-dock-icon-trial.mjs <icns> [port]");
  process.exit(2);
}
const port = Number(portArg || 2828);

// Runs in Thunderbird's parent process, chrome context, on the main thread.
const SCRIPT = `
const [icnsPath] = arguments;
const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
const objc = ctypes.open("/usr/lib/libobjc.A.dylib");
const id = ctypes.voidptr_t;
const abi = ctypes.default_abi;
const getClass = objc.declare("objc_getClass", abi, id, ctypes.char.ptr);
const sel = objc.declare("sel_registerName", abi, id, ctypes.char.ptr);
// objc_msgSend is declared once per signature: on arm64 it must not be
// called as a variadic function.
const send0 = objc.declare("objc_msgSend", abi, id, id, id);
const sendId = objc.declare("objc_msgSend", abi, id, id, id, id);
const sendStr = objc.declare("objc_msgSend", abi, id, id, id, ctypes.char.ptr);
try {
  const path = sendStr(getClass("NSString"), sel("stringWithUTF8String:"), icnsPath);
  const image = sendId(send0(getClass("NSImage"), sel("alloc")), sel("initWithContentsOfFile:"), path);
  if (image.isNull()) return "image-not-loaded";
  const app = send0(getClass("NSApplication"), sel("sharedApplication"));
  sendId(app, sel("setApplicationIconImage:"), image);
  return "icon-set";
} finally {
  objc.close();
}
`;

function client() {
  const socket = net.connect({ host: "127.0.0.1", port });
  let buffer = Buffer.alloc(0);
  const waiting = [];
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const colon = buffer.indexOf(":");
      if (colon < 0) return;
      const length = Number(buffer.subarray(0, colon).toString());
      if (buffer.length < colon + 1 + length) return;
      const packet = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length).toString());
      buffer = buffer.subarray(colon + 1 + length);
      waiting.shift()?.resolve(packet);
    }
  });
  socket.on("error", (err) => { for (const w of waiting.splice(0)) w.reject(err); });
  const next = () => new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  let messageId = 0;
  return {
    hello: next(),
    async send(name, params) {
      const body = JSON.stringify([0, ++messageId, name, params]);
      const reply = next();
      socket.write(`${Buffer.byteLength(body)}:${body}`);
      const [, , error, result] = await reply;
      if (error) throw new Error(`${name}: ${error.error}: ${error.message}`);
      return result;
    },
    close: () => socket.end()
  };
}

const timer = setTimeout(() => { console.error("trial timed out"); process.exit(1); }, 60_000);
const c = client();
await c.hello;
await c.send("WebDriver:NewSession", { capabilities: {} });
await c.send("Marionette:SetContext", { value: "chrome" });
const result = await c.send("WebDriver:ExecuteScript", { script: SCRIPT, args: [icnsPath] });
console.log(`dock icon trial: ${result?.value ?? JSON.stringify(result)}`);
await c.send("WebDriver:DeleteSession", {}).catch(() => {});
c.close();
clearTimeout(timer);
