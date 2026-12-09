import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Desktop #108: ensureAccount (implementation.js) must reuse an existing
// matching incoming server and never create a duplicate account. The
// privileged Experiment script is executed as-is in a VM context against a
// fake profile; only the Thunderbird modules it imports are mocked.

const source = readFileSync(new URL("./implementation.js", import.meta.url), "utf8");

const Ci = {
  nsMsgAuthMethod: { none: 1, passwordCleartext: 3 },
  nsMsgSocketType: { plain: 0 },
  nsISmtpServer: "nsISmtpServer"
};

const CONFIG = Object.freeze({
  incomingHostname: "127.0.0.1",
  incomingPort: 1143,
  incomingUsername: "ship",
  incomingPassword: "pw",
  outgoingHostname: "127.0.0.1",
  outgoingPort: 1025,
  outgoingRequiresAuth: false,
  realName: "Ship One",
  emailAddress: "ship@station.test",
  displayName: "OceanMail ship",
  makeDefault: false
});

// A minimal Thunderbird profile: accounts with an incoming server, a default
// identity, and SMTP servers by key.
function fakeProfile() {
  const accounts = [];
  const smtpServers = new Map();
  let nextKey = 1;
  const calls = { created: 0, existsChecks: 0 };

  function addAccount(cfg) {
    const n = nextKey++;
    const smtpKey = `smtp${n}`;
    smtpServers.set(smtpKey, {
      hostname: cfg.outgoing.hostname,
      port: cfg.outgoing.port,
      socketType: cfg.outgoing.socketType,
      authMethod: cfg.outgoing.auth,
      username: cfg.outgoing.username,
      QueryInterface(iface) {
        assert.equal(iface, Ci.nsISmtpServer);
        return this;
      }
    });
    const account = {
      key: `account${n}`,
      incomingServer: {
        key: `server${n}`,
        type: cfg.incoming.type,
        hostName: cfg.incoming.hostname,
        port: cfg.incoming.port,
        username: cfg.incoming.username,
        canBeDefaultServer: true
      },
      defaultIdentity: {
        email: cfg.identity.emailAddress,
        fullName: cfg.identity.realname,
        smtpServerKey: smtpKey
      }
    };
    accounts.push(account);
    return account;
  }

  const MailServices = {
    accounts: { accounts, defaultAccount: null },
    outgoingServer: { getServerByKey: (key) => smtpServers.get(key) ?? null }
  };

  class AccountConfig {
    constructor() {
      this.incoming = {};
      this.outgoing = {};
      this.identity = {};
    }
  }

  const CreateInBackend = {
    // Same matching the Account Hub uses: type, host, port and username of
    // the incoming server.
    checkIncomingServerAlreadyExists(cfg) {
      calls.existsChecks++;
      const match = accounts.find(
        (a) =>
          a.incomingServer.type === cfg.incoming.type &&
          a.incomingServer.hostName === cfg.incoming.hostname &&
          a.incomingServer.port === cfg.incoming.port &&
          a.incomingServer.username === cfg.incoming.username
      );
      return match ? match.incomingServer : null;
    },
    async createAccountInBackend(cfg) {
      calls.created++;
      return addAccount(cfg);
    }
  };

  const modules = {
    "resource:///modules/MailServices.sys.mjs": { MailServices },
    "resource:///modules/accountcreation/AccountConfig.sys.mjs": { AccountConfig },
    "resource:///modules/accountcreation/CreateInBackend.sys.mjs": { CreateInBackend }
  };

  const context = {
    Ci,
    ChromeUtils: {
      importESModule(url) {
        assert.ok(url in modules, `unexpected module ${url}`);
        return modules[url];
      }
    },
    ExtensionAPI: class {}
  };
  const Api = runInNewContext(`${source}\noceanmailAccounts;`, context);
  const api = new Api().getAPI({}).oceanmailAccounts;

  return { api, accounts, smtpServers, calls, MailServices, addAccount, AccountConfig };
}

// The AccountConfig implementation.js would build for CONFIG, so a test can
// seed an account exactly as a first run would have created it.
function seedFor(profile, cfg = CONFIG) {
  return profile.addAccount({
    incoming: { type: "imap", hostname: cfg.incomingHostname, port: cfg.incomingPort, username: cfg.incomingUsername },
    outgoing: {
      hostname: cfg.outgoingHostname,
      port: cfg.outgoingPort,
      socketType: Ci.nsMsgSocketType.plain,
      auth: cfg.outgoingRequiresAuth ? Ci.nsMsgAuthMethod.passwordCleartext : Ci.nsMsgAuthMethod.none,
      username: cfg.outgoingRequiresAuth ? cfg.outgoingUsername : undefined
    },
    identity: { emailAddress: cfg.emailAddress, realname: cfg.realName }
  });
}

test("an existing matching incoming server is reused and no account is created", async () => {
  const profile = fakeProfile();
  const existing = seedFor(profile);

  const result = await profile.api.ensureAccount({ ...CONFIG });

  assert.equal(result.created, false);
  assert.equal(result.accountId, existing.key);
  assert.equal(profile.calls.created, 0, "createAccountInBackend must not be called");
  assert.equal(profile.accounts.length, 1);
});

test("a missing server is created once; a second call is a no-op returning the same account", async () => {
  const profile = fakeProfile();

  const first = await profile.api.ensureAccount({ ...CONFIG });
  const second = await profile.api.ensureAccount({ ...CONFIG });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.accountId, first.accountId);
  assert.equal(profile.calls.created, 1, "exactly one account is ever created");
  assert.equal(profile.accounts.length, 1);
  assert.equal(profile.calls.existsChecks, 2, "both calls check for an existing server first");
});

test("an unrelated account (different incoming server) does not count as existing", async () => {
  const profile = fakeProfile();
  seedFor(profile, { ...CONFIG, incomingUsername: "someone-else", emailAddress: "other@station.test" });

  const result = await profile.api.ensureAccount({ ...CONFIG });

  assert.equal(result.created, true);
  assert.equal(profile.accounts.length, 2);
});

test("an existing server with stale SMTP or identity settings is refused, never reused or duplicated", async () => {
  for (const [field, mutate] of [
    ["smtp.port", (p, a) => { p.smtpServers.get(a.defaultIdentity.smtpServerKey).port = 2525; }],
    ["identity.email", (_p, a) => { a.defaultIdentity.email = "old@station.test"; }]
  ]) {
    const profile = fakeProfile();
    const existing = seedFor(profile);
    mutate(profile, existing);

    await assert.rejects(profile.api.ensureAccount({ ...CONFIG }), new RegExp(`stale or inconsistent \\(${field.replace(".", "\\.")}\\)`));
    assert.equal(profile.calls.created, 0, `${field}: no duplicate account is created`);
  }
});

test("makeDefault sets the reused account as default", async () => {
  const profile = fakeProfile();
  const existing = seedFor(profile);

  await profile.api.ensureAccount({ ...CONFIG, makeDefault: true });

  assert.equal(profile.MailServices.accounts.defaultAccount, existing);
});
