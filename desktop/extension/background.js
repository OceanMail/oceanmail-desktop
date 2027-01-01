// Mandatory OceanMail extension entry point.
//
// Per Decision 0007 (native Thunderbird shell) and Decision 0008
// (account-scoped Mail views and native iconography): Thunderbird's own
// native Spaces toolbar carries only application-level destinations —
// Mail, Calendar, Address Book, Chat (all native, untouched) and Station.
// Emergency is not part of Desktop (ADR-030, #340). Available/Saved/Outbox
// are account-scoped and therefore live under each OceanMail account in the
// native Mail folder pane, not as top-level Spaces (see experiment/mail-folders.js for that integration).
// Also provisions the native OceanMail IMAP/SMTP accounts on every startup
// (Tranche 2: no generic Thunderbird account wizard should be necessary for
// normal OceanMail startup) via the oceanmailAccounts Experiment API — two
// accounts (Ship, Bob) so account-scoped Mail work is provable against a
// real second mailbox, not only ever one.
//
// Per the correction: do not rename the native Mail/Chat Spaces buttons.
// Inside a dedicated OceanMail-branded application "Mail" is already
// correct, and renaming Chat to "OChat" before OChat exists would be
// misleading. The oceanmailChrome Experiment API from the previous pass is
// removed entirely, not merely left unused.
//
// Project-lead correction (PR #7 review, "Important is not yet actually
// user-settable"): a compose-time Important toggle is implemented here
// using ONLY the public `compose` API — no Experiment API, no proprietary
// OceanMail header. It reuses Thunderbird's own conventional message
// priority mechanism (`compose.ComposeDetails.priority`,
// `none|lowest|low|normal|high|highest`, confirmed present in the pinned
// 140.14.0esr build) as the wire/storage representation; the OceanMail UI
// exposes only a single Important on/off control, never the underlying
// 5-value scale. See `space/lib/importance.js`'s `normalizeImportance()`
// for the shared native-priority -> Important-state mapping (background.js
// is loaded as an ES module specifically so this file can import that
// adapter instead of duplicating its mapping table).

import { normalizeImportance } from "./space/lib/importance.js";
import {
  estimateComposeSize,
  formatComposeEstimate,
  formatEstimateBadge
} from "./space/lib/compose-size.js";
import { createNotifier } from "./space/lib/notice-policy.js";
import { createPreferencesStore } from "./space/lib/preferences.js";
import { createPairingService } from "./station/pairing-service.js";
import { ACCOUNTS_CHANGED_KEY, PAIRING_KEY } from "./station/device-store.js";
import { createCachedPairedClient, createSentColumnService } from "./station/sent-column-service.js";

const OCEANMAIL_SPACES = [
  {
    name: "oceanmail_station",
    title: "Station",
    page: "station",
    icon: { light: "icons/spaces-station-light.svg", dark: "icons/spaces-station-dark.svg" }
  }
];

// Stale top-level spaces from earlier, since-rejected iterations of the
// application shell (a single big "oceanmail" space with its own rail, then
// separate global Available/Outbox spaces), and the Emergency space, which
// left Desktop with ADR-030 (#340) — removed from any profile that still
// has them.
export const STALE_SPACE_NAMES = ["oceanmail", "oceanmail_available", "oceanmail_outbox", "oceanmail_emergency"];

// Lab mail-boundary facts (loopback-only, no SMTP auth, plaintext IMAP,
// station.test domain, oceanmail-lab password) — shared by both the
// self-contained Desktop mail lab (desktop/scripts/start-mail-lab.sh) and
// the real oceanmail-station lab's phase3a-standard-mail-client.sh, which is
// why the same config works against whichever one is currently running.
// These are lab facts only, not a production account/security decision —
// see docs/STATION_API_CONTRACT_GAPS.md. Two accounts (ship, bob) prove
// OceanMail Desktop's account-scoped Mail views against a real second
// mailbox rather than only ever exercising one (Decision 0008).
const OCEANMAIL_ACCOUNTS = [
  {
    displayName: "Ship",
    realName: "Ship",
    emailAddress: "ship@station.test",
    incomingHostname: "127.0.0.1",
    incomingPort: 2143,
    incomingUsername: "ship",
    incomingPassword: "oceanmail-lab",
    outgoingHostname: "127.0.0.1",
    outgoingPort: 2525,
    outgoingRequiresAuth: false,
    makeDefault: true
  },
  {
    displayName: "Bob",
    realName: "Bob",
    emailAddress: "bob@station.test",
    incomingHostname: "127.0.0.1",
    incomingPort: 2143,
    incomingUsername: "bob",
    incomingPassword: "oceanmail-lab",
    outgoingHostname: "127.0.0.1",
    outgoingPort: 2525,
    outgoingRequiresAuth: false,
    makeDefault: false
  }
];

export async function ensureOceanMailAccounts() {
  const results = [];
  for (const config of OCEANMAIL_ACCOUNTS) {
    results.push(await browser.oceanmailAccounts.ensureAccount(config));
  }
  return results;
}

// Project-lead correction (PR #7 review): `ensureSavedFolders()` and
// `oceanmailMailFolders.syncFolders()` used to treat every non-local,
// non-IM Thunderbird account as OceanMail. That would create a `Saved`
// folder / an Available row under an unrelated Gmail or other IMAP account
// if this extension were ever installed in stock Thunderbird for
// portability testing. This is the single source of truth for "which
// accounts are actually OceanMail's" — the exact ids `ensureAccount()`
// itself returned, never a generic IMAP-type guess.
export function oceanMailAccountIds(ensureAccountResults) {
  return ensureAccountResults.map((result) => result.accountId);
}

export async function ensureOceanMailSpaces() {
  const existing = await browser.spaces.query({ isSelfOwned: true });
  const existingByName = new Map(existing.map((space) => [space.name, space]));

  const results = [];
  for (const spec of OCEANMAIL_SPACES) {
    const found = existingByName.get(spec.name);
    if (found) {
      results.push(found);
      continue;
    }
    results.push(
      await browser.spaces.create(
        spec.name,
        { url: `space/index.html?page=${spec.page}`, linkHandler: "balanced" },
        { title: spec.title, themeIcons: [{ ...spec.icon, size: 20 }] }
      )
    );
  }

  for (const staleName of STALE_SPACE_NAMES) {
    const stale = existing.find((space) => space.name === staleName);
    if (stale) {
      await browser.spaces.remove(stale.id);
    }
  }

  return results;
}

// Saved is a real per-account IMAP folder (Decision 0008 / correction
// spec section 5: "Use a real mailbox folder where the current IMAP/mailbox
// architecture supports it cleanly") — created via the public `folders`
// API, no Experiment API involvement needed. Unlike Available, this is
// deliberately NOT a pseudo-folder: it's real storage, so it naturally
// participates in native move/drag, quota, and sync behavior.
//
// Only the explicit OceanMail account ids are ever touched (project-lead
// correction, PR #7 review) — `browser.accounts.list()` returns every
// account in the profile, including any unrelated Gmail/IMAP account a
// user has configured in the same Thunderbird install, and this must never
// create a Saved folder under one of those.
//
// Ownership marker (#20 part 2, #97). A folder is OceanMail's Saved folder
// only if it carries OceanMail's marker; a name match alone is never
// enough. The marker lives in `storage.local`, keyed by account id plus
// folder path, because the public `folders` API has no folder property to
// write one into and this needs no Experiment API.
//
//   - A folder OceanMail creates is marked right after `folders.create()`.
//     Before it calls `folders.create()`, OceanMail stores the path it is
//     about to create as pending for that account (#222). If the marker
//     write after the create fails, the next start finds the pending path
//     still unmarked and marks that folder, so a retry never creates a
//     second Saved beside it. A pending path whose folder does not exist
//     (the create itself failed) is dropped. If the pending write fails,
//     nothing is created on this start. When the server puts the new
//     folder below the root (a namespace prefix such as `INBOX.`), the
//     path `folders.create()` returned is stored as pending, marked
//     `returned`, before the marker write (#244), and the next start
//     matches that exact path at any depth. A pending path not known to
//     come from the create is matched only at the account root, so a
//     user's own nested `Saved` is never adopted.
//   - A pre-existing unmarked `/Saved` is never adopted. OceanMail creates
//     its own folder named `OceanMail Saved` beside it (or `OceanMail Saved
//     2`, and so on, if that name is also taken by an unmarked folder) and
//     marks that one. The user is not prompted, so first run stays silent.
//   - Legacy migration, once per account: folders created by versions
//     before the marker carry no marker. The first time this code sees an
//     account, an existing unmarked `/Saved` is marked if, and only if,
//     OceanMail created that account (`accountOrigins`, see
//     `recordAccountOrigins()`). In an account OceanMail reused, the rule
//     above applies. The migration is recorded per account, so it never
//     runs again for that account, even if the folder is later removed.
//     If the account's origin is not known (it could not be recorded on
//     this start) and an unmarked `/Saved` exists, the account is deferred:
//     no migration is used up and no folder is created, until a later start.
//   - A marker whose folder is gone when this runs is dropped.
//   - `folders.create()` answers with the first folder that appears under
//     the account. On a new account Thunderbird is still finding the
//     server's own folders, so that can be Drafts. The answer counts only if
//     it has the name asked for; otherwise OceanMail waits for its folder to
//     appear. Versions before #365 marked such a Drafts: a marker on a
//     folder with a name OceanMail never gives is dropped, and the legacy
//     migration runs once more for that account, which finds the real Saved.
//   - Each account's marker and migration flag are written as soon as that
//     account is done, so one account's failure never loses another's.
//
// Known limits:
//   - If the user deletes the marked folder and makes a new one at the same
//     path between two runs, the new folder keeps the old marker; nothing
//     this code can see tells the two apart.
//   - Renaming the marked folder changes its path, so it counts as removed:
//     its marker is dropped and a new Saved is created on the next start.
//   - If a create fails after its pending path was stored, and the user
//     makes a folder at that same root path before the next start, that
//     folder is taken as OceanMail's.
//   - If the server placed the folder below the root and both the write of
//     its returned path and the marker write fail, only the root path is
//     on record, so the next start creates a second Saved.
export const SAVED_FOLDER_NAME = "Saved";
export const OWN_SAVED_FOLDER_NAME = "OceanMail Saved";
export const SAVED_MARKERS_KEY = "oceanmailSavedFolderMarkers";
export const SAVED_MIGRATION_KEY = "oceanmailSavedMarkerMigrated";
export const SAVED_PENDING_KEY = "oceanmailSavedFolderPending";
export const ACCOUNT_ORIGINS_KEY = "oceanmailAccountOrigins";

/** The storage key of one marker: account id plus folder path, unambiguous. */
export function savedMarkerKey(accountId, path) {
  return JSON.stringify([accountId, path]);
}

async function readStoredObject(key) {
  const stored = await browser.storage.local.get(key);
  const value = stored ? stored[key] : undefined;
  return value && typeof value === "object" ? { ...value } : {};
}

// Records, once per account, whether OceanMail created it or reused an
// account that already existed. The first answer for an account stands.
//
// `created: true` from `ensureAccount()` means OceanMail created it.
//
// `created: false` on a later start, once this record has been written
// (any earlier marker-aware start wrote it), means the account existed
// before this version of OceanMail first looked for it: "reused". Any
// account OceanMail itself provisions from now on is recorded as
// "created" on the start that creates it.
//
// `created: false` before this record was ever written is the upgrade
// case: versions before the marker did not keep a record, so
// `priorOceanMailRun` (see `hadPriorOceanMailRun()`) decides. If an earlier
// OceanMail start ran in this profile, that start provisioned the account
// ("created-legacy"). Limit: an earlier start that itself reused a
// pre-existing account looks the same, and cannot be told apart now.
// Without that evidence, the account existed before OceanMail ever ran
// here: "reused". The legacy rule applies only on this first marker-aware
// start; without that guard every later start would count as one after an
// earlier OceanMail start, and an account added later to
// `OCEANMAIL_ACCOUNTS` that matches one the user already had would be
// taken as OceanMail-created and have its `/Saved` adopted.
//
// `priorOceanMailRun` is `null` when it could not be read on this start:
// then, on the first marker-aware start, no origin is recorded for a
// `created: false` account, and the record is not written at all on this
// start, even for accounts created on it (they are returned, so this start
// still knows them). Writing it would make the next start count as a later
// one, and an upgraded account skipped here would then become "reused"
// without the legacy rule ever being asked. So one failed read never fixes
// an upgraded account as "reused". An account created on such a start is
// seen again as `created: false` and decided by the legacy rule then; its
// Saved folder was already marked when this start created it.
export async function recordAccountOrigins(ensureAccountResults, { priorOceanMailRun = false } = {}) {
  const stored = await browser.storage.local.get(ACCOUNT_ORIGINS_KEY);
  const recordWritten = Boolean(stored && stored[ACCOUNT_ORIGINS_KEY] && typeof stored[ACCOUNT_ORIGINS_KEY] === "object");
  const origins = recordWritten ? { ...stored[ACCOUNT_ORIGINS_KEY] } : {};
  let changed = false;
  for (const result of ensureAccountResults) {
    if (origins[result.accountId]) {
      continue;
    }
    if (result.created) {
      origins[result.accountId] = "created";
    } else if (recordWritten) {
      origins[result.accountId] = "reused";
    } else if (priorOceanMailRun === null) {
      continue;
    } else {
      origins[result.accountId] = priorOceanMailRun ? "created-legacy" : "reused";
    }
    changed = true;
  }
  if (changed && (recordWritten || priorOceanMailRun !== null)) {
    await browser.storage.local.set({ [ACCOUNT_ORIGINS_KEY]: origins });
  }
  return origins;
}

function isOceanMailCreated(origin) {
  return origin === "created" || origin === "created-legacy";
}

function freeOwnFolderName(rootPaths) {
  let name = OWN_SAVED_FOLDER_NAME;
  for (let n = 2; rootPaths.has(`/${name}`); n++) {
    name = `${OWN_SAVED_FOLDER_NAME} ${n}`;
  }
  return name;
}

// Whether OceanMail could have given a folder at this path its name.
function hasOwnSavedName(path) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name === SAVED_FOLDER_NAME || new RegExp(`^${OWN_SAVED_FOLDER_NAME}( \\d+)?$`).test(name);
}

/**
 * The folder that `folders.create()` made, given its answer (#365).
 * @param {Set<string>} before - the account's folder paths before the create
 */
async function createdSavedFolder(accountId, name, answer, before) {
  if (!answer || typeof answer.path !== "string" || answer.name === name) {
    return answer;
  }
  for (let tries = 0; tries < 40; tries++) {
    const folders = await browser.folders.query({ accountId });
    const found = folders.find((f) => f.name === name && typeof f.path === "string" && !before.has(f.path));
    if (found) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  // The path asked for stays on record, so the next start finds the folder.
  throw new Error(`folders.create() answered with ${answer.path}, and ${name} did not appear`);
}

/**
 * @param {string[]} accountIds - exact OceanMail account ids.
 * @param {{accountOrigins?: Record<string, string>}} [options]
 * @returns {Promise<Array<{account: string, accountId: string, path?: string,
 *   name?: string, created?: boolean, migrated?: boolean, recovered?: boolean,
 *   deferred?: string, error?: string}>>} one entry per account; an account that failed has
 *   `error`, one deferred to a later start has `deferred`.
 */
export async function ensureSavedFolders(accountIds, { accountOrigins = {} } = {}) {
  const idSet = new Set(accountIds);
  const accounts = (await browser.accounts.list()).filter((account) => idSet.has(account.id));
  const markers = await readStoredObject(SAVED_MARKERS_KEY);
  const migrated = await readStoredObject(SAVED_MIGRATION_KEY);
  const pending = await readStoredObject(SAVED_PENDING_KEY);
  const writeState = () =>
    browser.storage.local.set({
      [SAVED_MARKERS_KEY]: markers,
      [SAVED_MIGRATION_KEY]: migrated,
      [SAVED_PENDING_KEY]: pending
    });
  const results = [];

  for (const account of accounts) {
    // Each account's marker and migration flag are written as soon as that
    // account is done, failed or not, so a failure in a later account can
    // never leave an earlier account's new folder unmarked.
    let changed = false;
    try {
      const state = { markers, migrated, pending, writeState };
      const result = await ensureSavedFolderForAccount(account, accountOrigins[account.id], state, () => {
        changed = true;
      });
      results.push(result);
    } catch (err) {
      results.push({ account: account.name, accountId: account.id, error: String(err) });
    } finally {
      if (changed) {
        try {
          await writeState();
        } catch (err) {
          // Reported in this account's result; the other accounts go on.
          const last = results[results.length - 1];
          results[results.length - 1] = {
            account: account.name,
            accountId: account.id,
            error: last?.error ? `${last.error}; storage write failed: ${err}` : `storage write failed: ${err}`
          };
        }
      }
    }
  }
  return results;
}

async function ensureSavedFolderForAccount(account, origin, { markers, migrated, pending, writeState }, markChanged) {
  const existingFolders = await browser.folders.query({ accountId: account.id });
  const allPaths = new Set(
    existingFolders.filter((f) => typeof f.path === "string").map((f) => f.path)
  );
  // A new or migrated Saved lives directly under the account root, so only
  // root-level folders are candidates for the name and the migration.
  const rootFolders = existingFolders.filter(
    (f) => typeof f.path === "string" && f.path.lastIndexOf("/") === 0
  );
  const rootPaths = new Set(rootFolders.map((f) => f.path));

  // Drop this account's markers for folders that no longer exist, so a
  // folder the user removed is never treated as Saved again. Checked
  // against every path, so a marked folder the server placed below the
  // root (a namespace prefix) keeps its marker.
  for (const key of Object.keys(markers)) {
    const [markedAccount, markedPath] = JSON.parse(key);
    if (markedAccount !== account.id) continue;
    if (!hasOwnSavedName(markedPath)) {
      delete markers[key];
      delete migrated[account.id];
      markChanged();
    } else if (!allPaths.has(markedPath)) {
      delete markers[key];
      markChanged();
    }
  }

  const base = { account: account.name, accountId: account.id };
  const marked = existingFolders.find(
    (f) => typeof f.path === "string" && markers[savedMarkerKey(account.id, f.path)]
  );
  if (marked) {
    if (pending[account.id]) {
      delete pending[account.id];
      markChanged();
    }
    return { ...base, path: marked.path, name: marked.name, created: false };
  }

  // A create whose marker write failed on an earlier start (#222): the
  // folder is OceanMail's, so mark it instead of creating another one. A
  // path the create returned is matched at any depth (#244); the path
  // asked for only at the root.
  const pendingEntry = pending[account.id];
  const pendingPath = typeof pendingEntry?.path === "string" ? pendingEntry.path : null;
  if (pendingPath) {
    delete pending[account.id];
    markChanged();
    const candidates = pendingEntry.returned === true ? existingFolders : rootFolders;
    const unfinished = candidates.find((f) => f.path === pendingPath);
    if (unfinished) {
      markers[savedMarkerKey(account.id, unfinished.path)] = true;
      migrated[account.id] = true;
      return { ...base, path: unfinished.path, name: unfinished.name, created: false, recovered: true };
    }
  }

  const legacy = rootFolders.find((f) => f.path === `/${SAVED_FOLDER_NAME}`);
  if (!migrated[account.id]) {
    if (legacy && !origin) {
      // Origin not known yet (it could not be recorded on this start). The
      // migration needs it, so neither use it up nor create a folder beside
      // a Saved that may be OceanMail's own: try again on a later start.
      return { ...base, deferred: "account origin not known" };
    }
    migrated[account.id] = true;
    markChanged();
    if (legacy && isOceanMailCreated(origin)) {
      markers[savedMarkerKey(account.id, legacy.path)] = true;
      return { ...base, path: legacy.path, name: legacy.name, created: false, migrated: true };
    }
  }

  const name = legacy ? freeOwnFolderName(rootPaths) : SAVED_FOLDER_NAME;
  // Store the intent first (#222). If this write fails, the error ends this
  // account's start before anything is created.
  pending[account.id] = { path: `/${name}` };
  try {
    await writeState();
  } catch (err) {
    delete pending[account.id];
    throw err;
  }
  const createdFolder = await createdSavedFolder(
    account.id, name, await browser.folders.create(account.rootFolder.id, name), allPaths);
  const path = createdFolder && typeof createdFolder.path === "string" ? createdFolder.path : `/${name}`;
  if (path !== `/${name}`) {
    // Below the root (#244): record where it really is before the marker
    // write, so a failed marker write still leaves its path on record. If
    // this write fails too, the marker write below is tried all the same.
    pending[account.id] = { path, returned: true };
    try {
      await writeState();
    } catch (err) {
      console.warn(`[OceanMail] could not record the Saved folder path for ${account.name}: ${err}`);
    }
  }
  markers[savedMarkerKey(account.id, path)] = true;
  delete pending[account.id];
  markChanged();
  if (path.lastIndexOf("/") !== 0) {
    console.warn(`[OceanMail] Saved folder for ${account.name} was created at ${path}, not at the account root`);
  }
  return { ...base, path, name, created: true };
}

/**
 * Maps each account id to its marked Saved folder's name, for syncFolders().
 * Accounts that failed or were deferred on this start get no entry.
 */
export function savedFolderNamesByAccount(savedResults) {
  const names = {};
  for (const result of savedResults) {
    if (typeof result.name === "string") {
      names[result.accountId] = result.name;
    }
  }
  return names;
}

let currentOceanMailAccountIds = [];
// Logins of those accounts, in the same order (#221): the Station keys an
// account's Sent status by its SMTP AUTH login.
let currentOceanMailLogins = [];
let currentSavedFolderNames = {};

// local verification workstation live-defect correction (PR #7): a fresh/cold `dev-launch.sh`
// launch left Station, Emergency (since removed, #340), Available, and the
// Sent column all absent for 10+ minutes, until opening New Message caused
// them to suddenly appear. Root cause, confirmed by reading the pinned
// 140.14.0esr build's own extension-lifecycle manager
// (toolkit/content/extensions/parent/ext-backgroundPage.js): on
// APP_STARTUP, an MV3 background page is only started immediately if it
// is persistent, has no persisted listeners yet, OR has a registered
// `runtime.onStartup` listener. Once this extension has run once, its
// `composeAction.onClicked`/`compose.onComposeStateChanged` listeners
// below become "persisted listeners" — with no `onStartup` listener
// registered, Thunderbird then only *primes* (does not start) this
// background on the next cold launch, waking it lazily whenever one of
// those OTHER listeners' events fires. Opening a compose window did
// exactly that. The fix is not a timer or more polling: registering
// `runtime.onStartup` is the one signal this lifecycle manager explicitly
// treats as startup-blocking, which is exactly what "initialize on cold
// launch, not on first incidental event" requires.
let initializeOceanMailPromise = null;

// Single idempotent entry point — safe to call more than once (e.g. once
// eagerly at top-level module evaluation, which is how install/reload/
// enable always starts the background regardless of onStartup, AND once
// via the onStartup listener firing on a genuine cold launch): concurrent
// calls share the same in-flight promise rather than racing, and every
// step it calls (ensureOceanMailSpaces, ensureOceanMailAccounts,
// ensureSavedFolders, syncMailFolders) is independently idempotent too, so
// a legitimate second full run (e.g. after this promise resolves and
// something calls it again) is also harmless.
// Packaged OceanMail Desktop ships an OceanMail theme add-on beside this
// extension (desktop/packaging/theme). Thunderbird installs a sideloaded
// theme disabled, so enable it once, the first time this profile starts;
// afterwards the user's own theme choice stands. Does nothing in a
// development profile without the theme.
const OCEANMAIL_THEME_ID = "oceanmail-theme@oceanmail.dev";
const THEME_DEFAULT_KEY = "oceanmailThemeDefaultApplied";

export async function ensureOceanMailThemeDefault() {
  if (!browser.management || !browser.storage || !browser.storage.local) {
    return "unavailable";
  }
  const stored = await browser.storage.local.get(THEME_DEFAULT_KEY);
  if (stored && stored[THEME_DEFAULT_KEY]) {
    return "already_applied";
  }
  let theme;
  try {
    theme = await browser.management.get(OCEANMAIL_THEME_ID);
  } catch {
    return "not_installed";
  }
  if (!theme.enabled) {
    await browser.management.setEnabled(OCEANMAIL_THEME_ID, true);
  }
  await browser.storage.local.set({ [THEME_DEFAULT_KEY]: true });
  return "applied";
}

// First-run welcome: open the welcome page once per profile, in a tab, the
// first time OceanMail starts. Afterwards it never reopens by itself.
const WELCOME_SHOWN_KEY = "oceanmailWelcomeShown";

export async function ensureWelcomeShown() {
  if (!browser.storage || !browser.storage.local || !browser.tabs || !browser.runtime.getURL) {
    return "unavailable";
  }
  const stored = await browser.storage.local.get(WELCOME_SHOWN_KEY);
  if (stored && stored[WELCOME_SHOWN_KEY]) {
    return "already_shown";
  }
  // Set first: a failed or closed tab must not reopen on every start.
  await browser.storage.local.set({ [WELCOME_SHOWN_KEY]: true });
  await browser.tabs.create({ url: browser.runtime.getURL("space/index.html?page=welcome") });
  return "shown";
}

// DT-14 (UI-57): every notice OceanMail raises goes through this one
// notifier, which keeps it quietly for a view to show and never raises a
// system notification (see space/lib/notice-policy.js). Desktop shows no
// Emergency notice (#340). Thunderbird's own new-mail alert and sound
// are turned off in the OceanMail profile (packaging/common/oceanmail-user.js
// and scripts/dev-launch.sh), so an ordinary arrival shows only as the
// unread count and badge. The Station serves no notice feed yet, so nothing
// calls this until one exists; no notice is invented here.
let oceanMailNotifier = null;

export function notifyNotice(notice) {
  if (!oceanMailNotifier) {
    const storageArea = browser.storage && browser.storage.local;
    const preferences = storageArea ? createPreferencesStore(storageArea) : null;
    oceanMailNotifier = createNotifier({
      // DT-15: notification categories, read for each notice. Without
      // storage every category counts as on.
      loadPreferences: preferences ? () => preferences.load() : undefined
    });
  }
  return oceanMailNotifier.notify(notice);
}

// Whether an earlier OceanMail start ran in this profile: one of OceanMail's
// own Spaces already exists (every version since the first creates them on
// every start), or one of its first-run keys is already stored. Used only
// for the Saved marker's legacy migration (see `recordAccountOrigins()`).
// Must be read before this start creates Spaces or writes those keys.
export async function hadPriorOceanMailRun() {
  const ownSpaces = await browser.spaces.query({ isSelfOwned: true });
  if (ownSpaces.length > 0) {
    return true;
  }
  if (!browser.storage || !browser.storage.local) {
    return false;
  }
  const stored = await browser.storage.local.get([WELCOME_SHOWN_KEY, THEME_DEFAULT_KEY]);
  return Boolean(stored && (stored[WELCOME_SHOWN_KEY] || stored[THEME_DEFAULT_KEY]));
}

// Never rejects: the Experiment reports every outcome as a string, and a
// missing Experiment is logged, not thrown.
export async function applyDockIcon() {
  try {
    const result = await browser.oceanmailDockIcon.applyDockIcon();
    console.log("[OceanMail] dock icon:", result);
    return result;
  } catch (err) {
    console.error("[OceanMail] dock icon:", err);
    return "unavailable";
  }
}

// #335: the Experiment sets libnotify's app name only once Gecko has
// initialised libnotify itself, at Thunderbird's first alert; initialising
// it first would turn Gecko's desktop notifications off. Until then the
// Experiment answers "not_initted" and this asks again every `retryMs`.
// Thunderbird's own alerts shown before that still say "Thunderbird".
export const NOTIFY_APP_NAME_RETRY_MS = 60_000;

// Never rejects, like applyDockIcon(). Resolves with the first answer that
// is not "not_initted" (or the last one, after `maxTries`).
export async function applyNotificationAppName({ retryMs = NOTIFY_APP_NAME_RETRY_MS, maxTries = Infinity } = {}) {
  for (let tries = 1; ; tries++) {
    let result;
    try {
      result = await browser.oceanmailNotifyAppName.applyNotificationAppName();
    } catch (err) {
      console.error("[OceanMail] notification app name:", err);
      return "unavailable";
    }
    if (result !== "not_initted" || tries >= maxTries) {
      console.log("[OceanMail] notification app name:", result);
      return result;
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
}

export function initializeOceanMail() {
  if (initializeOceanMailPromise) {
    return initializeOceanMailPromise;
  }
  initializeOceanMailPromise = (async () => {
    // macOS: OceanMail's icon in the Dock instead of Thunderbird's (#303).
    // First, so the icon changes as soon after start as it can, and not
    // awaited, so nothing below waits for it.
    applyDockIcon();
    // Linux: notifications carry the app name OceanMail Desktop instead of
    // Thunderbird (#320), once Gecko has initialised libnotify (#335). Also
    // first and not awaited: it may keep asking for a while.
    applyNotificationAppName();

    // Read before the steps below create Spaces or write first-run keys:
    // it must say whether an earlier OceanMail start ran in this profile.
    // null: unknown on this start (see recordAccountOrigins()). Tried
    // twice before giving up.
    let priorOceanMailRun = null;
    for (let attempt = 1; attempt <= 2 && priorOceanMailRun === null; attempt++) {
      try {
        priorOceanMailRun = await hadPriorOceanMailRun();
      } catch (err) {
        console.error(`[OceanMail] could not read first-run state (attempt ${attempt}):`, err);
      }
    }

    // The theme, Spaces and welcome steps write exactly the evidence
    // hadPriorOceanMailRun() reads. If it could not be read, skip them on
    // this start: otherwise the next start would see "an earlier OceanMail
    // ran here" in any profile, and record a pre-existing account as
    // OceanMail-created (adopting a user's own Saved). They run on the
    // next start.
    if (priorOceanMailRun === null) {
      console.warn("[OceanMail] first-run state unknown: theme, Spaces and welcome wait for the next start");
    } else {
      try {
        console.log("[OceanMail] theme default:", await ensureOceanMailThemeDefault());
      } catch (err) {
        console.error("[OceanMail] failed to apply the OceanMail theme:", err);
      }

      try {
        console.log("[OceanMail] spaces ready:", await ensureOceanMailSpaces());
      } catch (err) {
        console.error("[OceanMail] failed to create spaces:", err);
      }

      try {
        console.log("[OceanMail] welcome:", await ensureWelcomeShown());
      } catch (err) {
        console.error("[OceanMail] failed to open the welcome page:", err);
      }
    }

    let accountResults;
    try {
      accountResults = await ensureOceanMailAccounts();
      console.log("[OceanMail] accounts ready:", accountResults);
    } catch (err) {
      console.error("[OceanMail] failed to provision accounts:", err);
      return;
    }
    currentOceanMailAccountIds = oceanMailAccountIds(accountResults);
    currentOceanMailLogins = OCEANMAIL_ACCOUNTS
      .filter((_, index) => accountResults[index]?.accountId)
      .map((config) => config.incomingUsername);

    // Saved folders and the Available pseudo-folder/Sent-status column need
    // the accounts to exist first, and both must be scoped to exactly
    // these ids — never inferred from generic IMAP-ness.
    try {
      const accountOrigins = await recordAccountOrigins(accountResults, { priorOceanMailRun });
      const savedResults = await ensureSavedFolders(currentOceanMailAccountIds, { accountOrigins });
      currentSavedFolderNames = savedFolderNamesByAccount(savedResults);
      console.log("[OceanMail] Saved folders:", savedResults);
      for (const result of savedResults.filter((r) => r.error)) {
        console.error(`[OceanMail] failed to ensure the Saved folder for ${result.account}:`, result.error);
      }
    } catch (err) {
      console.error("[OceanMail] failed to ensure Saved folders:", err);
    }

    syncMailFolders();
    // The column's first Station read (#237), not awaited: a slow Station
    // never holds up the folder tree.
    refreshSentColumnAndSync().catch(() => {});
  })();
  return initializeOceanMailPromise;
}

// The reliable startup lifecycle hook (see comment above `initializeOceanMailPromise`).
browser.runtime.onStartup.addListener(initializeOceanMail);

// Also run immediately at top-level evaluation: this is what actually
// initializes OceanMail on install/reload/enable (background pages always
// start immediately for those reasons, regardless of onStartup), and is a
// harmless idempotent no-op on a cold launch where onStartup already
// triggered — or is about to trigger — the same call.
initializeOceanMail();

// Available (pseudo-folder), Saved's folder-tree position, and the native
// Sent delivery-status column are all wired under each OceanMail account's
// native Mail folder-pane row (Decision 0008/0009) via a narrowly scoped
// Experiment API — see experiment/mail-folders.js for exactly what it
// touches and why a public API cannot do this. Re-run on an interval as a
// practical (not perfect) defense against Thunderbird rebuilding the
// folder tree — e.g. on new windows/tabs, account changes, or mode
// switches — since there is no single public "folder tree rebuilt" signal
// to hook precisely. Always passes the current explicit OceanMail account
// id list, never lets the Experiment infer "OceanMail" itself. This timer
// is a defense against folder-tree rebuilds AFTER initialization, not a
// substitute for reliable initialization itself — see initializeOceanMail
// above for that.
//
// Runs every 10 seconds, so a result is logged only when it differs from the
// last one logged (Desktop #71); a failure is always logged, and resets the
// comparison so the next success is logged as a recovery. syncFolders()
// reports a per-window failure in result.docErrors instead of rejecting, so
// a result with any docErrors counts as a failure here: always logged (with
// console.error), never deduplicated. Exported (and returns its promise) for
// background.test.js only.
let lastLoggedSyncResult = null;

export function syncMailFolders() {
  return browser.oceanmailMailFolders
    .syncFolders(currentOceanMailAccountIds, currentSavedFolderNames, sentColumnService.current())
    .then((result) => {
      if (Array.isArray(result?.docErrors) && result.docErrors.length > 0) {
        lastLoggedSyncResult = null;
        console.error("[OceanMail] mail folders synced with document errors:", result);
        return;
      }
      const key = JSON.stringify(result) ?? String(result);
      if (key !== lastLoggedSyncResult) {
        lastLoggedSyncResult = key;
        console.log("[OceanMail] mail folders synced:", result);
      }
    })
    .catch((err) => {
      lastLoggedSyncResult = null;
      console.error("[OceanMail] failed to sync mail folders:", err);
    });
}

// `.unref()` only exists on Node's Timeout object, never on a browser's
// plain numeric timer id — this guard is a no-op in real Thunderbird (the
// interval behaves exactly as before) and only matters for this file's own
// test suite, where it stops a lingering interval from holding the test
// process open indefinitely.
const syncMailFoldersIntervalId = setInterval(syncMailFolders, 10_000);

// Desktop #221: the native "OceanMail Status" Sent column. Once a minute,
// at start and on a pairing change (#237), read each OceanMail account's own
// Sent status from the paired Station and hand it to the folder sync. The
// read itself is station/sent-column-service.js (#245). Only the stored
// pairing is used; nothing is asked of the user from here.
const sentColumnPairedClient = createCachedPairedClient(async () => {
  if (!browser.oceanmailStationTrust || !browser.permissions || typeof indexedDB === "undefined") {
    return null;
  }
  return createPairingService({
    storage: browser.storage.local,
    idb: indexedDB,
    permissions: browser.permissions,
    trust: browser.oceanmailStationTrust,
    fetchImpl: (...args) => fetch(...args),
    subtle: crypto.subtle
  }).restore();
});

// Where the column's read gets its client by default; tests swap it.
export const sentColumnDeps = { getClient: sentColumnPairedClient };

const sentColumnService = createSentColumnService({
  getClient: () => sentColumnDeps.getClient(),
  getLogins: () => currentOceanMailLogins,
  hasAccounts: () => currentOceanMailAccountIds.length > 0,
  onChange: () => syncMailFolders(),
  // #250: why an account's column says "unavailable", once per change.
  // Login and reason code only: no token, address or Message-ID.
  onReasonChange: (login, reason, previous) => {
    if (reason) {
      console.warn(`[OceanMail] Sent column: no Station status for ${login}: ${reason}`);
    } else if (previous) {
      console.info(`[OceanMail] Sent column: Station status for ${login} again (was ${previous})`);
    }
  }
});

// One read (null when a newer one overtook it); kept for the tests.
export function refreshSentColumnStatus(options) {
  return sentColumnService.read(options);
}

// A read, then a folder sync at once if the column's text changed.
export function refreshSentColumnAndSync(options) {
  return sentColumnService.refresh(options);
}

const sentColumnIntervalId = setInterval(() => {
  refreshSentColumnAndSync().catch(() => {});
}, 60_000);

// A pairing stored, replaced or forgotten (on the Station page) is read at
// once, not on the next minute (#237). So is a mail account signed in to or
// out of the Station.
browser.storage?.onChanged?.addListener?.((changes, areaName) => {
  if (areaName === "local" && changes &&
      (Object.hasOwn(changes, PAIRING_KEY) || Object.hasOwn(changes, ACCOUNTS_CHANGED_KEY))) {
    refreshSentColumnAndSync().catch(() => {});
  }
});
if (typeof sentColumnIntervalId?.unref === "function") {
  sentColumnIntervalId.unref();
}
if (typeof syncMailFoldersIntervalId?.unref === "function") {
  syncMailFoldersIntervalId.unref();
}

// ---------------------------------------------------------------------------
// Compose-time Important toggle (public compose/composeAction APIs only)
//
// Maps checked -> native priority "high", unchecked -> native priority
// "normal" (project-lead correction: "map checked -> native high and
// unchecked -> native normal through the compose API"). This never touches
// Station, never adds a proprietary header, and by construction cannot
// affect transport scheduling — it is exactly the same header a
// conventional email client would set.
// ---------------------------------------------------------------------------

const IMPORTANT_ICON = {
  on: "icons/important-on.svg",
  off: "icons/important-off.svg"
};

// Compose size estimate (DT-07). For a message from an OceanMail account,
// the same toolbar button also carries a live estimate of the encoded
// message size: a short "≈1.2K" badge, and the full wording ("Size
// estimate: ≈ N bytes encoded (UTF-8), ≈ T at a nominal R B/s. Estimate
// only, not Station accounting.") in its tooltip. Thunderbird gives an
// extension one compose toolbar button and no public compose status bar,
// so the estimate shares the Important button rather than adding an
// Experiment API. The counting rules live in space/lib/compose-size.js.
// Grid cost and send budget are left out until owner question Q7 settles.
//
// Other accounts get no badge: only OceanMail mail goes over the
// constrained link.
async function isOceanMailIdentity(identityId) {
  if (!identityId || !browser.identities || currentOceanMailAccountIds.length === 0) {
    return false;
  }
  try {
    const identity = await browser.identities.get(identityId);
    return Boolean(identity) && currentOceanMailAccountIds.includes(identity.accountId);
  } catch {
    return false;
  }
}

async function composeSizeEstimate(tabId, details) {
  if (!(await isOceanMailIdentity(details.identityId))) {
    return null;
  }
  let attachments = [];
  try {
    attachments = (await browser.compose.listAttachments?.(tabId)) || [];
  } catch {
    attachments = [];
  }
  return estimateComposeSize({
    from: details.from,
    to: details.to,
    cc: details.cc,
    subject: details.subject,
    body: details.plainTextBody ?? "",
    // An HTML message also carries its HTML part (#263).
    htmlBody: details.isPlainText === false ? details.body ?? "" : "",
    // Which parts an HTML message sends (#278).
    deliveryFormat: details.deliveryFormat,
    attachments: attachments.map((attachment) => ({ name: attachment.name, size: attachment.size || 0 }))
  });
}

// Last icon/title/badge the toolbar API accepted per compose tab, so the
// periodic refresh below only calls it when something changed. Each value is
// recorded only after its call succeeds (#264): a failed call, and the calls
// after it, are made again on the next refresh.
const composeActionState = new Map();

async function setComposeAction(tabId, next) {
  const shown = { ...(composeActionState.get(tabId) || {}) };
  const record = (key) => {
    shown[key] = next[key];
    composeActionState.set(tabId, { ...shown });
  };
  if (shown.icon !== next.icon) {
    await browser.composeAction.setIcon({ tabId, path: next.icon });
    record("icon");
  }
  if (shown.title !== next.title) {
    await browser.composeAction.setTitle({ tabId, title: next.title });
    record("title");
  }
  if (shown.badge !== next.badge && browser.composeAction.setBadgeText) {
    await browser.composeAction.setBadgeText({ tabId, text: next.badge });
    record("badge");
  }
}

// The 2 s timer and the compose events can refresh the same tab at once
// (#31). Each refresh takes a per-tab generation number when it starts, and
// a refresh that is no longer the newest when its reads finish is dropped,
// so an older read that finishes last cannot put back a stale badge or
// tooltip after an attachment or identity change. Toolbar updates for a tab
// also run one at a time, so two updates never interleave their calls.
const composeRefreshGeneration = new Map();
const composeActionQueue = new Map();

function queueComposeAction(tabId, task) {
  const previous = composeActionQueue.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  composeActionQueue.set(tabId, next);
  next
    .finally(() => {
      if (composeActionQueue.get(tabId) === next) {
        composeActionQueue.delete(tabId);
      }
    })
    .catch(() => {});
  return next;
}

async function refreshComposeAction(tabId) {
  const generation = (composeRefreshGeneration.get(tabId) || 0) + 1;
  composeRefreshGeneration.set(tabId, generation);
  const isCurrent = () => composeRefreshGeneration.get(tabId) === generation;
  let details;
  try {
    details = await browser.compose.getComposeDetails(tabId);
  } catch (err) {
    // Tab may have closed/changed between the event firing and this read.
    return;
  }
  const importance = normalizeImportance({ nativePriority: details.priority });
  const isImportant = importance.state === "important";
  const importantTitle = isImportant ? "Important (click to unmark)" : "Mark Important";
  const estimate = await composeSizeEstimate(tabId, details);
  if (!isCurrent()) {
    return;
  }
  try {
    await queueComposeAction(tabId, () => {
      if (!isCurrent()) {
        return undefined;
      }
      return setComposeAction(tabId, {
        icon: IMPORTANT_ICON[isImportant ? "on" : "off"],
        title: estimate ? `${importantTitle}\n${formatComposeEstimate(estimate)}` : importantTitle,
        badge: estimate ? formatEstimateBadge(estimate.totalBytes) : ""
      });
    });
  } catch (err) {
    // What failed was not recorded as shown, so the next refresh (2 s timer
    // or compose event) tries it again (#264).
    console.error("[OceanMail] compose toolbar update failed; it is retried on the next refresh:", err);
  }
}

// Thunderbird has no "body changed" event, so open compose windows are
// re-read every couple of seconds to keep the estimate live while typing.
// The estimate must be current before the user queues the message.
async function refreshAllComposeActions() {
  if (!browser.tabs?.query) {
    return;
  }
  let tabs;
  try {
    tabs = await browser.tabs.query({ type: "messageCompose" });
  } catch {
    return;
  }
  for (const tab of tabs) {
    await refreshComposeAction(tab.id);
  }
}

const composeEstimateIntervalId = setInterval(() => {
  refreshAllComposeActions().catch((err) => console.error("[OceanMail] compose estimate refresh failed:", err));
}, 2_000);
if (typeof composeEstimateIntervalId?.unref === "function") {
  composeEstimateIntervalId.unref();
}

if (browser.tabs?.onRemoved) {
  browser.tabs.onRemoved.addListener((tabId) => {
    composeActionState.delete(tabId);
    // A refresh still reading for the closed tab is dropped.
    composeRefreshGeneration.delete(tabId);
  });
}

if (browser.compose.onAttachmentAdded) {
  browser.compose.onAttachmentAdded.addListener((tab) => refreshComposeAction(tab.id));
}
if (browser.compose.onAttachmentRemoved) {
  browser.compose.onAttachmentRemoved.addListener((tab) => refreshComposeAction(tab.id));
}
if (browser.compose.onIdentityChanged) {
  browser.compose.onIdentityChanged.addListener((tab) => refreshComposeAction(tab.id));
}

browser.composeAction.onClicked.addListener(async (tab) => {
  let details;
  try {
    details = await browser.compose.getComposeDetails(tab.id);
  } catch (err) {
    console.error("[OceanMail] could not read compose details:", err);
    return;
  }
  const importance = normalizeImportance({ nativePriority: details.priority });
  const nextPriority = importance.state === "important" ? "normal" : "high";
  try {
    await browser.compose.setComposeDetails(tab.id, { priority: nextPriority });
  } catch (err) {
    console.error("[OceanMail] could not set compose priority:", err);
    return;
  }
  await refreshComposeAction(tab.id);
});

// Reflects a resumed draft's or reply's already-set priority in the button
// icon. `onComposeStateChanged` is not specifically an importance-change
// event (Thunderbird has none), but it fires early and on every relevant
// compose-state transition, which is close enough for this alpha's needs;
// the button always reads the true current value at click time regardless.
if (browser.compose.onComposeStateChanged) {
  browser.compose.onComposeStateChanged.addListener((tab) => {
    refreshComposeAction(tab.id);
  });
}

// ---------------------------------------------------------------------------
// One To recipient (#101, owner decision D1)
//
// For a message from an OceanMail account, `To` takes one recipient; `Cc`
// and `Bcc` have no limit. Checked when the user sends (Send or Send Later):
// if `To` holds more than one recipient, the first stays in `To`, every other
// one is moved to the end of `Cc` (an address already in `Cc` is not added
// twice), the send is stopped, and a small window says what moved and asks
// the user to check the recipients and send again. `Bcc` is never read or
// changed. Other accounts are left alone. Routing (owner decision D2, #76)
// is not shown here.
//
// A Thunderbird mailing list stands for many recipients, so it never counts
// as the one `To` recipient: it is moved to `Cc` like any other extra.
// ---------------------------------------------------------------------------

// Splits one recipient string on commas outside quotes and angle brackets,
// so `"Doe, Jane" <jane@x>` stays one recipient. Thunderbird gives one
// recipient per entry, but setComposeDetails() and drafts accept a string
// with several.
export function splitRecipientString(value) {
  const parts = [];
  let current = "";
  let quoted = false;
  let angle = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "\\" && quoted && i + 1 < value.length) {
      current += ch + value[i + 1];
      i++;
      continue;
    }
    if (ch === '"') {
      quoted = !quoted;
    } else if (!quoted && ch === "<") {
      angle++;
    } else if (!quoted && ch === ">" && angle > 0) {
      angle--;
    } else if (!quoted && angle === 0 && ch === ",") {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function recipientList(field) {
  if (field === undefined || field === null || field === "") return [];
  const entries = Array.isArray(field) ? field : [field];
  return entries.flatMap((entry) => (typeof entry === "string" ? splitRecipientString(entry) : [entry]));
}

// A comparable key for one recipient: for a string, its address with the
// domain lower-cased and the local part as written (only the domain is
// case-insensitive by standard, so A@x and a@x may be two people, #326);
// for a contact or mailing list, its type and id. Exported for tests.
export function recipientKey(recipient) {
  if (typeof recipient === "string") {
    const angled = recipient.match(/<([^<>]*)>\s*$/);
    const address = (angled ? angled[1] : recipient).trim();
    const at = address.lastIndexOf("@");
    return at === -1 ? address : address.slice(0, at) + address.slice(at).toLowerCase();
  }
  return `${recipient?.type}:${recipient?.id}`;
}

function isMailingList(recipient) {
  return typeof recipient === "object" && recipient !== null && recipient.type === "mailingList";
}

// The display text for a recipient in the explanation.
function recipientLabel(recipient) {
  if (typeof recipient === "string") return recipient;
  return isMailingList(recipient) ? "a mailing list" : "an address book contact";
}

/**
 * Applies D1 to compose details. Returns null when `To` already holds at
 * most one recipient; otherwise the new `to` and `cc`, the recipients
 * `moved` to Cc, and the ones `dropped` because the same address was
 * already in To or Cc (#326: those are left out, not listed as moved).
 * Pure; exported for tests.
 *
 * @param {{to?: any, cc?: any}} details
 * @returns {null | {to: any[], cc: any[], moved: any[], dropped: any[]}}
 */
export function limitToOneRecipient(details) {
  const to = recipientList(details?.to);
  const keepIndex = to.findIndex((recipient) => !isMailingList(recipient));
  const keep = keepIndex === -1 ? [] : [to[keepIndex]];
  const extra = to.filter((_, i) => i !== keepIndex);
  if (extra.length === 0) {
    return null;
  }
  const cc = recipientList(details?.cc);
  const seen = new Set([...cc, ...keep].map(recipientKey));
  const moved = [];
  const dropped = [];
  for (const recipient of extra) {
    const key = recipientKey(recipient);
    if (seen.has(key)) {
      dropped.push(recipient);
    } else {
      seen.add(key);
      cc.push(recipient);
      moved.push(recipient);
    }
  }
  return { to: keep, cc, moved, dropped };
}

export const ONE_TO_NOTICE_PAGE = "compose-notice/one-to.html";

async function showOneToNotice({ moved, dropped = [], toEmpty = false }, { notMoved = false } = {}) {
  const params = new URLSearchParams();
  if (notMoved) {
    params.set("result", "not-moved");
    // Nothing changed, so every extra To recipient is still there.
    moved = [...moved, ...dropped];
    dropped = [];
  } else if (toEmpty) {
    params.set("to", "empty");
  }
  for (const recipient of moved) {
    params.append("moved", recipientLabel(recipient));
  }
  for (const recipient of dropped) {
    params.append("dropped", recipientLabel(recipient));
  }
  const url = browser.runtime.getURL(`${ONE_TO_NOTICE_PAGE}?${params}`);
  try {
    await browser.windows.create({ url, type: "popup", width: 460, height: 300 });
  } catch (err) {
    console.error("[OceanMail] could not show the one-To notice:", err);
  }
}

/**
 * compose.onBeforeSend listener. Exported for tests.
 *
 * @returns {Promise<{cancel: boolean} | undefined>}
 */
export async function enforceOneToRecipient(tab, details) {
  if (!(await isOceanMailIdentity(details?.identityId))) {
    return undefined;
  }
  const limited = limitToOneRecipient(details);
  if (!limited) {
    return undefined;
  }
  let notMoved = false;
  try {
    await browser.compose.setComposeDetails(tab.id, { to: limited.to, cc: limited.cc });
  } catch (err) {
    // The recipients could not be moved, so the message must not go out
    // with several To recipients either: stop the send and say so.
    console.error("[OceanMail] could not move extra To recipients to Cc:", err);
    notMoved = true;
  }
  await showOneToNotice(
    { moved: limited.moved, dropped: limited.dropped, toEmpty: limited.to.length === 0 },
    { notMoved }
  );
  return { cancel: true };
}

if (browser.compose.onBeforeSend) {
  browser.compose.onBeforeSend.addListener(enforceOneToRecipient);
}
