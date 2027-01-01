import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Account provisioning (experiment/implementation.js) runs at every start, so
// ensureAccount() must reuse the OceanMail account a persistent profile
// already holds and never create a second one beside it (#48 relies on this).
// The Experiment is privileged Thunderbird code that Node cannot load as is:
// run the real source in a sandbox whose ChromeUtils hands back an in-memory
// account manager and a CreateInBackend that behaves like Thunderbird's.
const source = readFileSync(new URL("./implementation.js", import.meta.url), "utf8");
assert.match(source, /checkIncomingServerAlreadyExists\(accountConfig\)/, "existing-server check not found");

const Ci = {
  nsMsgAuthMethod: { none: 1, passwordCleartext: 3 },
  nsMsgSocketType: { plain: 0 },
  nsISmtpServer: "nsISmtpServer"
};

const CONFIG = Object.freeze({
  incomingHostname: "127.0.0.1",
  incomingPort: 1143,
  incomingUsername: "skipper@vessel.oceanmail.test",
  incomingPassword: "secret",
  outgoingHostname: "127.0.0.1",
  outgoingPort: 1025,
  outgoingRequiresAuth: false,
  realName: "Skipper",
  emailAddress: "skipper@vessel.oceanmail.test",
  displayName: "OceanMail",
  makeDefault: true
});

// One Thunderbird profile: its accounts, SMTP servers and default account.
function profile() {
  const logins = [];
  const warnings = [];
  const accounts = [];
  const smtpServers = new Map();
  let nextKey = 1;
  const calls = { check: 0, create: 0 };

  function smtpServer({ hostname, port, socketType, authMethod, username }) {
    const key = `smtp${nextKey++}`;
    const server = {
      key,
      port,
      socketType,
      authMethod,
      username,
      // nsIMsgOutgoingServer has no hostname: only the nsISmtpServer view does.
      QueryInterface(iid) {
        assert.equal(iid, Ci.nsISmtpServer);
        return { ...this, hostname };
      }
    };
    smtpServers.set(key, server);
    return server;
  }

  function addAccount({ incoming, identity, smtp }) {
    const n = nextKey++;
    const account = {
      key: `account${n}`,
      incomingServer: { key: `server${n}`, canBeDefaultServer: true, ...incoming },
      defaultIdentity: identity && {
        ...identity,
        smtpServerKey: smtp ? smtpServer(smtp).key : ""
      }
    };
    accounts.push(account);
    return account;
  }

  const accountManager = {
    accounts,
    defaultAccount: null,
    // Same lookup the real check makes: username, hostname, type, port.
    findServer(username, hostname, type, port) {
      return (
        accounts
          .map((a) => a.incomingServer)
          .find(
            (s) =>
              s.username === username &&
              s.hostName === hostname &&
              s.type === type &&
              s.port === port
          ) ?? null
      );
    }
  };

  const Services = {
    logins: {
      async searchLoginsAsync({ origin, httpRealm }) {
        return logins.filter((l) => l.origin === origin && l.httpRealm === httpRealm);
      }
    }
  };

  const CreateInBackend = {
    // Thunderbird's own saves under "<type>://<hostname>", realm the same.
    async rememberPassword(server, password) {
      const outgoing = "QueryInterface" in server;
      const origin = outgoing
        ? `smtp://${server.QueryInterface(Ci.nsISmtpServer).hostname}`
        : `${server.type}://${server.hostName}`;
      logins.push({ origin, httpRealm: origin, username: server.username, password });
    },
    checkIncomingServerAlreadyExists(config) {
      calls.check++;
      const i = config.incoming;
      return accountManager.findServer(i.username, i.hostname, i.type, i.port);
    },
    async createAccountInBackend(config) {
      calls.create++;
      const account = addAccount({
        incoming: {
          type: config.incoming.type,
          hostName: config.incoming.hostname,
          port: config.incoming.port,
          username: config.incoming.username
        },
        identity: {
          email: config.identity.emailAddress,
          fullName: config.identity.realname
        },
        smtp: {
          hostname: config.outgoing.hostname,
          port: config.outgoing.port,
          socketType: config.outgoing.socketType,
          authMethod: config.outgoing.auth,
          username: config.outgoing.username
        }
      });
      return account;
    }
  };

  class AccountConfig {
    constructor() {
      this.incoming = {};
      this.outgoing = {};
      this.identity = {};
    }
  }

  const modules = {
    "resource:///modules/MailServices.sys.mjs": {
      MailServices: {
        accounts: accountManager,
        outgoingServer: { getServerByKey: (key) => smtpServers.get(key) ?? null }
      }
    },
    "resource:///modules/accountcreation/AccountConfig.sys.mjs": { AccountConfig },
    "resource:///modules/accountcreation/CreateInBackend.sys.mjs": { CreateInBackend }
  };

  const context = {
    ExtensionAPI: class {},
    ChromeUtils: {
      importESModule(url) {
        assert.ok(url in modules, `unexpected module ${url}`);
        return modules[url];
      }
    },
    Ci,
    Services,
    console: { warn: (...args) => warnings.push(args) }
  };
  runInNewContext(source, context);
  const api = new context.oceanmailAccounts().getAPI({}).oceanmailAccounts;

  return { api, accounts, accountManager, addAccount, calls, logins, warnings, Services };
}

// An account as an earlier start would have left it for CONFIG.
function existingAccountFor(p, config = CONFIG) {
  return p.addAccount({
    incoming: {
      type: "imap",
      hostName: config.incomingHostname,
      port: config.incomingPort,
      username: config.incomingUsername
    },
    identity: { email: config.emailAddress, fullName: config.realName },
    smtp: {
      hostname: config.outgoingHostname,
      port: config.outgoingPort,
      socketType: Ci.nsMsgSocketType.plain,
      authMethod: config.outgoingRequiresAuth
        ? Ci.nsMsgAuthMethod.passwordCleartext
        : Ci.nsMsgAuthMethod.none,
      username: config.outgoingRequiresAuth ? config.outgoingUsername : undefined
    }
  });
}

test("an existing matching incoming server is reused and no account is created", async () => {
  const p = profile();
  const other = p.addAccount({
    incoming: { type: "imap", hostName: "mail.example.org", port: 993, username: "someone" }
  });
  const existing = existingAccountFor(p);

  const result = await p.api.ensureAccount({ ...CONFIG });

  assert.equal(result.created, false);
  assert.equal(result.accountId, existing.key);
  assert.equal(p.calls.check, 1);
  assert.equal(p.calls.create, 0, "no account may be created beside the existing one");
  assert.deepEqual(p.accounts.map((a) => a.key), [other.key, existing.key]);
  assert.equal(p.accountManager.defaultAccount, existing, "makeDefault applies to the reused account");
});

test("a missing server is created once and a second call is a no-op", async () => {
  const p = profile();

  const first = await p.api.ensureAccount({ ...CONFIG });
  assert.equal(first.created, true);
  assert.equal(p.calls.create, 1);
  assert.equal(p.accounts.length, 1);
  assert.equal(first.accountId, p.accounts[0].key);
  const incoming = p.accounts[0].incomingServer;
  assert.equal(incoming.type, "imap");
  assert.equal(incoming.hostName, CONFIG.incomingHostname);
  assert.equal(incoming.port, CONFIG.incomingPort);
  assert.equal(incoming.username, CONFIG.incomingUsername);

  const second = await p.api.ensureAccount({ ...CONFIG });
  assert.equal(second.created, false);
  assert.equal(second.accountId, first.accountId);
  assert.equal(p.calls.create, 1, "the second call must not create again");
  assert.equal(p.accounts.length, 1);
});

test("a server for another username or port does not count as existing", async () => {
  for (const change of [{ incomingUsername: "mate@vessel.oceanmail.test" }, { incomingPort: 2143 }]) {
    const p = profile();
    existingAccountFor(p, { ...CONFIG, ...change });

    const result = await p.api.ensureAccount({ ...CONFIG });

    assert.equal(result.created, true, JSON.stringify(change));
    assert.equal(p.calls.create, 1);
    assert.equal(p.accounts.length, 2);
  }
});

test("a stale existing account is refused, not duplicated or reused", async () => {
  const p = profile();
  existingAccountFor(p, { ...CONFIG, outgoingPort: 2525, realName: "Old name" });

  await assert.rejects(
    p.api.ensureAccount({ ...CONFIG }),
    /stale or inconsistent \(identity\.fullName, smtp\.port\)/
  );
  assert.equal(p.calls.create, 0);
  assert.equal(p.accounts.length, 1);
  assert.equal(p.accountManager.defaultAccount, null);
});

test("an existing account without identity or SMTP server is refused, not duplicated", async () => {
  const noIdentity = profile();
  noIdentity.addAccount({
    incoming: {
      type: "imap",
      hostName: CONFIG.incomingHostname,
      port: CONFIG.incomingPort,
      username: CONFIG.incomingUsername
    }
  });
  await assert.rejects(noIdentity.api.ensureAccount({ ...CONFIG }), /no default identity/);
  assert.equal(noIdentity.calls.create, 0);
  assert.equal(noIdentity.accounts.length, 1);

  const noSmtp = profile();
  noSmtp.addAccount({
    incoming: {
      type: "imap",
      hostName: CONFIG.incomingHostname,
      port: CONFIG.incomingPort,
      username: CONFIG.incomingUsername
    },
    identity: { email: CONFIG.emailAddress, fullName: CONFIG.realName }
  });
  await assert.rejects(noSmtp.api.ensureAccount({ ...CONFIG }), /no bound SMTP server/);
  assert.equal(noSmtp.calls.create, 0);
  assert.equal(noSmtp.accounts.length, 1);
});

const IMAP_LOGIN = {
  origin: "imap://127.0.0.1",
  httpRealm: "imap://127.0.0.1",
  username: CONFIG.incomingUsername,
  password: CONFIG.incomingPassword
};

test("a new account's password is saved once", async () => {
  const p = profile();
  await p.api.ensureAccount({ ...CONFIG });
  await p.api.ensureAccount({ ...CONFIG });
  assert.deepEqual(p.logins, [IMAP_LOGIN]);
});

test("an account made before passwords were saved gets its password", async () => {
  const p = profile();
  existingAccountFor(p);
  await p.api.ensureAccount({ ...CONFIG });
  assert.deepEqual(p.logins, [IMAP_LOGIN]);
});

test("a saved password is kept, and another user's does not count", async () => {
  const p = profile();
  existingAccountFor(p);
  const changed = { ...IMAP_LOGIN, password: "the user's own" };
  p.logins.push(changed);
  await p.api.ensureAccount({ ...CONFIG });
  assert.deepEqual(p.logins, [changed]);

  const other = profile();
  const mate = { ...IMAP_LOGIN, username: "mate" };
  other.logins.push(mate);
  await other.api.ensureAccount({ ...CONFIG });
  assert.deepEqual(other.logins, [mate, IMAP_LOGIN]);
});

test("the SMTP password is saved too when the server asks for one", async () => {
  const p = profile();
  await p.api.ensureAccount({
    ...CONFIG,
    outgoingRequiresAuth: true,
    outgoingUsername: "skipper",
    outgoingPassword: "smtp secret"
  });
  assert.deepEqual(p.logins, [
    IMAP_LOGIN,
    { origin: "smtp://127.0.0.1", httpRealm: "smtp://127.0.0.1", username: "skipper", password: "smtp secret" }
  ]);
});

test("a password that can't be saved does not stop the account", async () => {
  const p = profile();
  p.Services.logins.searchLoginsAsync = async () => {
    throw new Error("User canceled primary password entry");
  };
  const result = await p.api.ensureAccount({ ...CONFIG });
  assert.equal(result.created, true);
  assert.deepEqual(p.logins, []);
  assert.equal(p.warnings.length, 1);
  // Each argument as the console would show it: an Error is {} in JSON.
  const logged = p.warnings.flat().map(String).join(" ");
  assert.ok(!logged.includes(CONFIG.incomingPassword), "the password is not logged");
});
