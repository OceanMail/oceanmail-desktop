import { test } from "node:test";
import assert from "node:assert/strict";
import { createCachedPairedClient, createSentColumnService } from "./sent-column-service.js";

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
