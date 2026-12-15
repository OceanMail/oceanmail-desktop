import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Desktop #17 (Crashdown's N1 on GH PR #192): the privileged side of the
// Sent page's account login. accountDisplay() reads the incoming server's
// username, and pageURL() carries it as `accountLogin` only when known.
// Runs the real helpers from mail-folders.js without loading the rest of
// the Experiment.
const source = readFileSync(new URL("./mail-folders.js", import.meta.url), "utf8");
function extract(name) {
  const fn = source.match(new RegExp(`function ${name}\\([^)]*\\)\\s*{[\\s\\S]*?\\n}`))?.[0];
  assert.ok(fn, `${name} function not found`);
  return fn;
}
const AVAILABLE_SPEC = source.match(/const AVAILABLE_SPEC = \{[^}]*\};/)[0];
const context = {};
runInNewContext(
  `${AVAILABLE_SPEC}\n${extract("pageURL")}\n${extract("accountDisplay")}\n` +
    "this.pageURL = pageURL; this.accountDisplay = accountDisplay; this.AVAILABLE_SPEC = AVAILABLE_SPEC;",
  context
);
const { pageURL, accountDisplay, AVAILABLE_SPEC: availableSpec } = context;
const BASE = "moz-extension://uuid/";

const account = (username, { email = "ship@station.test", fullName = "Ship" } = {}) => ({
  defaultIdentity: { email, fullName },
  incomingServer: { prettyName: email, username }
});
const query = (url) => Object.fromEntries(new URL(url).searchParams);

test("accountDisplay returns the incoming server's username as login, not the address", () => {
  const shown = accountDisplay(account("ship"));
  assert.equal(shown.login, "ship");
  assert.equal(shown.email, "ship@station.test");
  assert.equal(shown.name, "Ship");
});

test("accountDisplay gives no login (null, never an empty string) when the username is unknown", () => {
  for (const username of [undefined, null, ""]) {
    assert.equal(accountDisplay(account(username)).login, null, `username ${JSON.stringify(username)}`);
  }
  assert.equal(accountDisplay({ defaultIdentity: null, incomingServer: { prettyName: "x" } }).login, null);
});

test("the Sent page URL carries accountLogin when the login is known", () => {
  const { email, name, login } = accountDisplay(account("ship"));
  const url = pageURL(BASE, { page: "sent" }, email, name, login);
  assert.ok(url.startsWith(`${BASE}space/index.html?`));
  assert.deepEqual(query(url), {
    page: "sent",
    account: "ship@station.test",
    accountName: "Ship",
    accountLogin: "ship"
  });
});

test("the Sent page URL leaves accountLogin out when the login is unknown", () => {
  const { email, name, login } = accountDisplay(account(""));
  const url = pageURL(BASE, { page: "sent" }, email, name, login);
  assert.ok(!url.includes("accountLogin"), url);
  assert.equal(query(url).account, "ship@station.test");
  // pageURL itself drops an empty login too, never sending `accountLogin=`.
  for (const empty of ["", null, undefined]) {
    assert.ok(!pageURL(BASE, { page: "sent" }, email, name, empty).includes("accountLogin"), String(empty));
  }
});

test("a login with reserved characters is encoded, and the address never stands in for it", () => {
  const { email, name, login } = accountDisplay(account("ship&x=1 y", { email: "a+b@station.test" }));
  const q = query(pageURL(BASE, { page: "sent" }, email, name, login));
  assert.equal(q.accountLogin, "ship&x=1 y");
  assert.equal(q.account, "a+b@station.test");
  assert.equal(q.x, undefined, "no injected parameter");
});

test("the Available row's URL never carries accountLogin", () => {
  // ensureAvailableRow calls pageURL with the address and name only.
  assert.match(source, /row\.dataset\.oceanmailUrl = pageURL\(extensionBaseURL, AVAILABLE_SPEC, email, name\);/);
  const { email, name } = accountDisplay(account("ship"));
  const url = pageURL(BASE, availableSpec, email, name);
  assert.equal(query(url).page, "available");
  assert.ok(!url.includes("accountLogin"));
});

test("the Sent details button passes the login from accountDisplay", () => {
  assert.match(source, /const \{ email, name, login \} = accountDisplay\(account\);/);
  assert.match(source, /pageURL\(extensionBaseURL, \{ page: "sent" \}, email, name, login\)/);
});
