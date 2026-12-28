// A throwaway Dovecot for the live checks: IMAP on 127.0.0.1 only, plaintext,
// lab users with one lab password, all files under one directory. Runs as the
// current user, so it needs no container and leaves nothing behind.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chown, mkdir, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const LAB_PASSWORD = "oceanmail-lab";

async function answers(port) {
  const socket = connect({ port, host: "127.0.0.1" });
  try {
    await once(socket, "data");
    return true;
  } catch {
    return false;
  } finally {
    socket.destroy();
  }
}

/** Starts Dovecot under `dir` for `users` and returns { stop() }. */
export async function startLabImap({ dir, port, users }) {
  const me = userInfo();
  // Dovecot refuses to run its login and mail processes as root, so root (a
  // container) gives them to the accounts the package made for them.
  const asRoot = me.uid === 0;
  const { uid, gid } = asRoot ? { uid: 65534, gid: 65534 } : me;
  await mkdir(join(dir, "run"), { recursive: true });
  for (const user of users) {
    await mkdir(join(dir, "mail", user), { recursive: true });
    if (asRoot) await chown(join(dir, "mail", user), uid, gid);
  }
  await writeFile(join(dir, "passwd"), users.map((user) => `${user}:{PLAIN}${LAB_PASSWORD}\n`).join(""), { mode: asRoot ? 0o644 : 0o600 });
  const conf = join(dir, "dovecot.conf");
  await writeFile(conf, `
base_dir = ${dir}/run
log_path = ${dir}/dovecot.log
protocols = imap
listen = 127.0.0.1
ssl = no
disable_plaintext_auth = no
auth_mechanisms = plain login
${asRoot ? "" : `default_internal_user = ${me.username}
default_login_user = ${me.username}
default_internal_group =`}
first_valid_uid = 0
first_valid_gid = 0
mail_location = maildir:${dir}/mail/%u
service imap-login {
  chroot =
  inet_listener imap {
    port = ${port}
  }
  inet_listener imaps {
    port = 0
  }
}
service anvil {
  chroot =
}
service stats {
  chroot =
}
passdb {
  driver = passwd-file
  args = ${dir}/passwd
}
userdb {
  driver = static
  args = uid=${uid} gid=${gid} home=${dir}/mail/%u
}
namespace inbox {
  inbox = yes
  mailbox Drafts {
    special_use = \\Drafts
    auto = subscribe
  }
  mailbox Sent {
    special_use = \\Sent
    auto = subscribe
  }
  mailbox Trash {
    special_use = \\Trash
    auto = subscribe
  }
}
`);
  const dovecot = spawn("dovecot", ["-F", "-c", conf], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  dovecot.stderr.on("data", (d) => { log += d; });
  for (let i = 0; i < 50 && dovecot.exitCode === null; i++) {
    if (await answers(port)) {
      return {
        async stop() {
          if (dovecot.exitCode !== null) return;
          const gone = once(dovecot, "exit");
          dovecot.kill("SIGTERM");
          await gone;
        }
      };
    }
    await delay(100);
  }
  dovecot.kill("SIGKILL");
  throw new Error(`Dovecot did not answer on port ${port}: ${log}`);
}
