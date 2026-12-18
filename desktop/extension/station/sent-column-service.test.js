import { test } from "node:test";
import assert from "node:assert/strict";
import { createCachedPairedClient, createSentColumnService } from "./sent-column-service.js";
import { ACCOUNT_SENT_MAX } from "./status-parse.js";

// Desktop #245: the native Sent column's Station read, tested on its own.
const read = (accountId, messageId, step = "left_postfix_queue") => ({
  account_id: accountId,
  messages: [{
    observation_id: "obs-1",
    message_id: messageId,
    strongest_recorded_step: step,
    currently_present_in_postfix: false
  }]
});
const LEFT = "Left local queue — downstream unconfirmed";

function service({ client = null, logins = ["ship", "bob"], hasAccounts = true } = {}) {
  const changes = [];
  const svc = createSentColumnService({
    getClient: async () => client,
    getLogins: () => logins,
    hasAccounts: () => hasAccounts,
    onChange: (status) => { changes.push(status); }
  });
  return { svc, changes };
}

test("each login is read in order and a failed read leaves only that account out", async () => {
  const asked = [];
  const client = {
    async accountSent(login) {
      asked.push(login);
      if (login === "bob") throw new Error("forbidden");
      return read(login, "<m@ship.test>");
    }
  };
  const { svc, changes } = service({ client });
  const next = await svc.refresh();
  assert.deepEqual(asked, ["ship", "bob"]);
  assert.deepEqual(next, { ship: { "m@ship.test": LEFT } });
  assert.deepEqual(svc.current(), next);
  assert.deepEqual(changes, [next]);
});

test("no client, a throwing getter or no accounts yet gives {}", async () => {
  assert.deepEqual(await service().svc.read(), {});
  const throwing = createSentColumnService({
    getClient: async () => { throw new Error("no pairing"); },
    getLogins: () => ["ship"],
    hasAccounts: () => true
  });
  assert.deepEqual(await throwing.read(), {});
  let asked = false;
  const early = createSentColumnService({
    getClient: async () => { asked = true; return null; },
    getLogins: () => ["ship"],
    hasAccounts: () => false
  });
  assert.deepEqual(await early.read(), {});
  assert.equal(asked, false, "nothing is asked before the accounts exist");
});

test("a read for another account is ignored", async () => {
  const { svc } = service({ client: { accountSent: async () => read("someone-else", "m@x.test") } });
  assert.deepEqual(await svc.read(), {});
});

test("an older read cannot replace a newer one, and an older status is never kept", async () => {
  let finishOld;
  const slow = { accountSent: (login) => new Promise((resolve) => { finishOld = () => resolve(read(login, "old@x.test")); }) };
  const { svc } = service({ logins: ["ship"] });
  const older = svc.read({ getClient: async () => slow });
  while (!finishOld) await new Promise((resolve) => setTimeout(resolve, 0));
  const newer = await svc.read({ getClient: async () => ({ accountSent: async (login) => read(login, "new@x.test") }) });
  finishOld();
  assert.equal(await older, null);
  assert.deepEqual(svc.current(), newer);
  assert.deepEqual(await svc.read({ getClient: async () => null }), {});
  assert.deepEqual(svc.current(), {});
});

test("onChange runs only when the column's text changed", async () => {
  const client = { accountSent: async (login) => read(login, "m@x.test") };
  const { svc, changes } = service({ client, logins: ["ship"] });
  await svc.refresh();
  await svc.refresh();
  assert.equal(changes.length, 1);
  await svc.refresh({ getClient: async () => null });
  assert.deepEqual(changes.at(-1), {});
  assert.equal(changes.length, 2);
});

test("the cached client is kept while the stored pairing is the same", async () => {
  let record = { station: "a" };
  let made = 0;
  const getClient = createCachedPairedClient(async () => (record ? { record, client: { id: ++made } } : {}));
  const first = await getClient();
  assert.equal(await getClient(), first, "same pairing, same client");
  record = { station: "b" };
  const second = await getClient();
  assert.notEqual(second, first, "a new pairing gets its new client");
  record = null;
  assert.equal(await getClient(), null, "a forgotten pairing gives no client");
});

// #250: why an account got no status, reported once per change.
function reasonService(getClient, logins = ["ship", "bob"]) {
  const events = [];
  const svc = createSentColumnService({
    getClient,
    getLogins: () => logins,
    hasAccounts: () => true,
    onReasonChange: (login, reason, previous) => events.push([login, reason, previous])
  });
  return { svc, events };
}
const coded = (code, message = "x") => Object.assign(new Error(message), { code });

test("each failure kind gives its reason code per login", async () => {
  let behaviour = {};
  const client = {
    async accountSent(login) {
      const b = behaviour[login];
      if (b instanceof Error) throw b;
      return b;
    }
  };
  const { svc, events } = reasonService(async () => client, ["a", "b", "c", "d", "e"]);
  behaviour = {
    a: coded("forbidden"),
    b: coded("unauthorized"),
    c: coded("connection_failed"),
    d: read("someone-else", "m@x.test"),
    e: new Error("Station said: token abc123 at https://10.0.0.1 for <m@x.test>")
  };
  await svc.read();
  assert.deepEqual(svc.reasons(), {
    a: "forbidden", b: "unauthorized", c: "connection_failed", d: "other_account", e: "other"
  });
  assert.equal(events.length, 5);
  const { svc: none } = reasonService(async () => null);
  await none.read();
  assert.deepEqual(none.reasons(), { ship: "no_client", bob: "no_client" });
});

test("an unchanged reason is not reported again, and recovery is reported once", async () => {
  let fail = true;
  const client = {
    accountSent: async (login) => {
      if (fail) throw coded("forbidden");
      return read(login, "m@x.test");
    }
  };
  const { svc, events } = reasonService(async () => client, ["ship"]);
  await svc.read();
  await svc.read();
  assert.deepEqual(events, [["ship", "forbidden", null]]);
  fail = false;
  await svc.read();
  await svc.read();
  assert.deepEqual(events, [["ship", "forbidden", null], ["ship", null, "forbidden"]]);
  assert.deepEqual(svc.reasons(), {});
});

test("an overtaken read reports nothing, and a throwing reporter changes nothing", async () => {
  let finishOld;
  const slow = { accountSent: () => new Promise((_, reject) => { finishOld = () => reject(coded("unavailable")); }) };
  const { svc, events } = reasonService(async () => slow, ["ship"]);
  const older = svc.read();
  while (!finishOld) await new Promise((resolve) => setTimeout(resolve, 0));
  await svc.read({ getClient: async () => ({ accountSent: async (l) => read(l, "m@x.test") }) });
  finishOld();
  assert.equal(await older, null);
  assert.deepEqual(events, []);
  const loud = createSentColumnService({
    getClient: async () => null,
    getLogins: () => ["ship"],
    hasAccounts: () => true,
    onReasonChange: () => { throw new Error("log broke"); }
  });
  assert.deepEqual(await loud.read(), {});
});

test("#262: each account is read with the most messages one read returns, not the Station default 50", async () => {
  const opts = [];
  const client = {
    async accountSent(login, o) {
      opts.push(o);
      return read(login, "<m@ship.test>");
    }
  };
  const { svc } = service({ client });
  await svc.refresh();
  assert.deepEqual(opts, [{ limit: ACCOUNT_SENT_MAX }, { limit: ACCOUNT_SENT_MAX }]);
});

