"use strict";

// Narrowly-scoped Thunderbird Experiment API: account-scoped OceanMail Mail
// integration (Decision 0008 — docs/decisions/0008-account-scoped-mail-
// views-and-native-iconography.md; refined by Decision 0009 and the project-
// lead's final mail-model correction — docs/MAIL_MODEL_CORRECTION.md).
//
// Project-lead correction (PR #7 review): this used to treat "every non-
// local, non-IM Thunderbird account" as OceanMail. That would mutate
// unrelated Gmail/other IMAP accounts if this extension were ever installed
// in stock Thunderbird for portability testing. `syncFolders()` now takes
// the EXACT list of OceanMail account ids background.js collected from
// `oceanmailAccounts.ensureAccount()` and touches only those — it never
// infers "OceanMail" from generic IMAP-ness.
//
// What this does, per OceanMail account only:
//   - inserts one OceanMail pseudo-folder row — Available — under the
//     account's row in every open Mail 3-pane document (Thunderbird's
//     public MV3 `mailTabs` API has no supported way to add a custom child
//     row beneath an account, so this is the narrow bridge for it);
//   - repositions the real Saved folder's own folder-tree row (created by
//     the public `folders.create()` API in background.js, and named by
//     background.js from its ownership marker: `Saved`, or `OceanMail
//     Saved` when the user already had an unmarked `Saved`, #97) to sit
//     immediately after Available, matching the accepted hierarchy `Inbox,
//     Available, Saved, Drafts, Sent` — this only moves the existing live
//     DOM row, it never recreates the folder or touches IMAP storage;
//   - registers one global native "OceanMail Status" custom Sent-list
//     column (Thunderbird's own `ThreadPaneColumns.addCustomColumn`,
//     confirmed present in the pinned 140.14.0esr build) that shows
//     Station-derived delivery-status text only inside an OceanMail
//     account's own real Sent folder — everywhere else it renders blank.
//
// What this does NOT do, on purpose:
//   - it never creates a real (fake) nsIMsgFolder — the Available row has
//     no backing folder and no `.uri`, so Thunderbird's own selection
//     handler (about3Pane.js `_onSelect`) safely no-ops on it instead of
//     resolving a folder;
//   - it does NOT add a user-facing Outbox row/folder of any kind;
//   - it never mutates folder contents or the native Sent message list
//     itself — the custom column is a real Thunderbird list column, not a
//     replacement list, and its `textCallback` never invents delivery
//     evidence for a real message (see `sentStatusText` below);
//   - it never touches any account that isn't in the explicit
//     `oceanmailAccountIds` list passed into `syncFolders()`.
//
// Reused across documents/windows/tabs: Thunderbird can have more than one
// Mail 3-pane tab or window open at once, each with its own about:3pane
// document (`tabInfo.chromeBrowser.contentDocument`). `syncFolders()` treats
// every one of them, and is re-run on a timer from background.js as a
// practical (not perfect) defense against Thunderbird rebuilding the folder
// tree — there is no single public "folder tree rebuilt" event to hook
// precisely, and re-running this is cheap/idempotent.

const AVAILABLE_SPEC = { key: "available", label: "Available", icon: "icons/folder-available.svg", page: "available" };

const PSEUDO_STYLE_ID = "oceanmail-pseudo-style";
const PSEUDO_OVERLAY_ID = "oceanmailOverlay";
const PSEUDO_BROWSER_ID = "oceanmailPseudoBrowser";
const PSEUDO_CLOSE_BUTTON_ID = "oceanmailCloseButton";
const PSEUDO_BODY_CLASS = "oceanmail-pseudo-folder";
const SENT_BANNER_ID = "oceanmailSentBanner";

const STATUS_COLUMN_ID = "oceanmailStatus";
// Folder property: the columns OceanMail has shown there once (#365).
const COLUMNS_SHOWN_KEY = "oceanmailColumnsShown";

function ensureStyle(doc) {
  if (doc.getElementById(PSEUDO_STYLE_ID)) {
    return;
  }
  const style = doc.createElement("style");
  style.id = PSEUDO_STYLE_ID;
  // Mirrors Thunderbird's own `.account-central` grid-template swap
  // (about3Pane.css) under a distinct class name, so real Account Central
  // behavior/state is never touched by this — only OUR pseudo-folder view
  // triggers this class.
  style.textContent = `
    body.${PSEUDO_BODY_CLASS} {
      grid-template: "folders folderPaneSplitter account-central" auto
                     / minmax(auto, var(--folderPaneSplitter-width)) min-content minmax(auto, 1fr) !important;
    }
    /* Account Central shares the overlay's place in the grid, and showed
       through at the overlay's top (#365). */
    body.${PSEUDO_BODY_CLASS} :is(#threadPane, #messagePaneSplitter, #messagePane, #accountCentralBrowser) {
      display: none !important;
    }
    #${PSEUDO_OVERLAY_ID} {
      grid-area: account-central;
      box-sizing: border-box;
      min-width: 400px;
      display: flex;
      flex-direction: column;
    }
    #${PSEUDO_OVERLAY_ID}[hidden] {
      /* The explicit display:flex above has higher specificity than the
         UA stylesheet's [hidden]{display:none}, so without this the
         overlay stayed laid out (and rendered as a stray floating element)
         even after being marked hidden — observed during manual
         verification. */
      display: none !important;
    }
    #${PSEUDO_BROWSER_ID} {
      flex: 1;
      min-height: 0;
    }
    #${PSEUDO_CLOSE_BUTTON_ID} {
      flex: 0 0 auto;
      margin: 6px;
      align-self: flex-start;
    }
    #${SENT_BANNER_ID} {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      background: color-mix(in srgb, AccentColor 12%, transparent);
      border-bottom: 1px solid ThreeDShadow;
      font-size: 0.9em;
    }
    #${SENT_BANNER_ID}[hidden] {
      display: none;
    }
  `;
  doc.head.appendChild(style);
}

function ensureOverlay(doc) {
  let overlay = doc.getElementById(PSEUDO_OVERLAY_ID);
  if (overlay) {
    return {
      overlay,
      browserEl: doc.getElementById(PSEUDO_BROWSER_ID),
      closeButton: doc.getElementById(PSEUDO_CLOSE_BUTTON_ID)
    };
  }

  overlay = doc.createElement("div");
  overlay.id = PSEUDO_OVERLAY_ID;
  overlay.hidden = true;

  // Generic (not Sent-specific) — the same overlay/browser is reused for
  // both Available and the Sent-status demo page, and either can be left by
  // clicking any other folder-tree row; this button is a convenience for
  // leaving without knowing that, e.g. when a Sent-status link opened it.
  const closeButton = doc.createElement("button");
  closeButton.id = PSEUDO_CLOSE_BUTTON_ID;
  closeButton.textContent = "← Close";
  closeButton.addEventListener("click", () => hideOverlay(doc, { restoreFocus: true }));
  // Desktop #16 (LIVE_ACCEPTANCE_EVIDENCE §2): Escape inside the overlay
  // closes it like Close does. The listener is on the overlay only, so
  // Escape elsewhere in the window is untouched, and it goes away with the
  // overlay element when onShutdown removes it.
  overlay.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || overlay.hidden) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    hideOverlay(doc, { restoreFocus: true });
  });

  const browserEl = doc.createXULElement("browser");
  browserEl.id = PSEUDO_BROWSER_ID;
  browserEl.setAttribute("type", "content");
  browserEl.setAttribute("maychangeremoteness", "true");
  browserEl.setAttribute("context", "browserContext");

  overlay.appendChild(closeButton);
  overlay.appendChild(browserEl);

  const accountCentralBrowser = doc.getElementById("accountCentralBrowser");
  if (accountCentralBrowser) {
    accountCentralBrowser.after(overlay);
  } else {
    doc.body.appendChild(overlay);
  }

  return { overlay, browserEl, closeButton };
}

// `focus: true` is for an explicit open (the Sent details button): focus
// moves to the overlay's Close button, and closing gives it back to the
// control that opened it (#16). Selecting the Available row in the folder
// tree leaves focus in the tree, as selecting any native folder does, so
// arrowing through folders is never interrupted.
function showOverlay(doc, url, MailE10SUtils, { focus = false } = {}) {
  const { overlay, browserEl, closeButton } = ensureOverlay(doc);
  doc.body.classList.add(PSEUDO_BODY_CLASS);
  overlay.hidden = false;
  browserEl.hidden = false;
  if (browserEl.getAttribute("data-oceanmail-loaded") !== url) {
    MailE10SUtils.loadURI(browserEl, url);
    browserEl.setAttribute("data-oceanmail-loaded", url);
  }
  // An open from the tree drops any earlier opener, so Close then falls
  // back to the folder tree instead of a control that may now be hidden.
  overlay._oceanmailReturnFocus = focus ? doc.activeElement || null : null;
  if (focus) {
    closeButton.focus();
  }
}

function ensureSentBanner(doc) {
  let banner = doc.getElementById(SENT_BANNER_ID);
  if (banner) {
    return banner;
  }
  banner = doc.createElement("div");
  banner.id = SENT_BANNER_ID;
  banner.hidden = true;

  const labelSpan = doc.createElement("span");
  labelSpan.id = `${SENT_BANNER_ID}-label`;

  const button = doc.createElement("button");
  button.id = `${SENT_BANNER_ID}-button`;
  button.type = "button";
  button.textContent = "View OceanMail Sent details";

  banner.appendChild(labelSpan);
  banner.appendChild(button);

  const threadPane = doc.getElementById("threadPane");
  threadPane?.prepend(banner);
  return banner;
}

// `restoreFocus: true` (Close or Escape) puts focus back where an explicit
// open took it from, or on the folder tree if that control is gone, so
// focus never stays on a hidden element (#16).
function hideOverlay(doc, { restoreFocus = false } = {}) {
  doc.body.classList.remove(PSEUDO_BODY_CLASS);
  // Hide the whole overlay (not just the browser) — when the body class is
  // removed, the CSS grid area it was assigned to no longer exists, and an
  // unhidden grid item with nowhere to go can render as a stray floating
  // element instead of disappearing (observed during manual verification).
  const overlay = doc.getElementById(PSEUDO_OVERLAY_ID);
  if (overlay) {
    overlay.hidden = true;
  }
  const browserEl = doc.getElementById(PSEUDO_BROWSER_ID);
  if (browserEl) {
    browserEl.hidden = true;
  }
  const returnTo = overlay?._oceanmailReturnFocus;
  if (overlay) {
    overlay._oceanmailReturnFocus = null;
  }
  if (restoreFocus) {
    const target = returnTo?.isConnected ? returnTo : doc.getElementById("folderTree");
    target?.focus();
  }
}

function pageURL(extensionBaseURL, spec, email, name, login) {
  // URLSearchParams is not an available global in this privileged
  // ExtensionAPI scope (confirmed empirically), so the query string is
  // built by hand instead. `accountLogin` (#82) is the account's login, which
  // the Station keys Sent status and grants by; it is left out when unknown.
  const values = { page: spec.page, account: email, accountName: name, accountLogin: login };
  const query = ["page", "account", "accountName", "accountLogin"]
    .filter((key) => typeof values[key] === "string" && values[key] !== "")
    .map((key) => `${key}=${encodeURIComponent(values[key])}`)
    .join("&");
  return `${extensionBaseURL}space/index.html?${query}`;
}

function accountDisplay(account) {
  const identity = account.defaultIdentity;
  const email = identity ? identity.email : account.incomingServer.prettyName;
  const name = identity?.fullName || account.incomingServer.prettyName || email;
  // #82: the login (incoming server username). The Station keys an account's
  // Sent rows by its SMTP AUTH login and checks grants by IMAP LOGIN, and
  // OceanMail accounts use one login for both. It need not be the address
  // (a development lab account logs in with a short name, not its address).
  const login = account.incomingServer?.username || null;
  return { email, name, login };
}

function resolveRowFolder(li, MailServices) {
  if (!li.uri) {
    return null;
  }
  try {
    return MailServices.folderLookup.getFolderForURL(li.uri);
  } catch {
    return null;
  }
}

function findFolderRowByFlag(childList, MailServices, flag) {
  for (const li of childList.children) {
    if (li.dataset?.oceanmailPseudo) {
      continue;
    }
    const folder = resolveRowFolder(li, MailServices);
    if (folder?.getFlag(flag)) {
      return li;
    }
  }
  return null;
}

function findFolderRowByName(childList, MailServices, name) {
  for (const li of childList.children) {
    if (li.dataset?.oceanmailPseudo) {
      continue;
    }
    const folder = resolveRowFolder(li, MailServices);
    if (folder && !folder.isServer && folder.name === name) {
      return li;
    }
  }
  return null;
}

function availableRowId(account) {
  return `oceanmail-pseudo-${AVAILABLE_SPEC.key}-${account.key}`;
}

function ensureAvailableRow(doc, serverRow, account, extensionBaseURL) {
  const { email, name } = accountDisplay(account);
  const childList = serverRow.childList;
  const rowId = availableRowId(account);
  if (doc.getElementById(rowId)) {
    return { inserted: 0, row: doc.getElementById(rowId) };
  }

  const row = doc.createElement("li", { is: "folder-tree-row" });
  row.id = rowId;
  row.modeName = serverRow.modeName;
  row.dataset.oceanmailPseudo = AVAILABLE_SPEC.key;
  row.dataset.oceanmailAccount = account.key;
  row.dataset.oceanmailUrl = pageURL(extensionBaseURL, AVAILABLE_SPEC, email, name);
  row.name = AVAILABLE_SPEC.label;
  row.fullName = `${AVAILABLE_SPEC.label} - ${name}`;
  row.icon.src = `${extensionBaseURL}${AVAILABLE_SPEC.icon}`;
  row.icon.alt = "";

  childList.appendChild(row);
  return { inserted: 1, row };
}

// Recorded in place of the original value when the profile had no
// folderPaneLocalFolders "hidden" entry at all before OceanMail set one.
const LOCAL_FOLDERS_ABSENT = "oceanmail:absent";

/**
 * local verification workstation live-defect correction (PR #7): a fresh/restarted OceanMail
 * profile visibly showed native Thunderbird "Local Folders" (with its own
 * Trash and Outbox) in the folder pane — not the removed OceanMail Outbox
 * model, but indistinguishable from a user-facing Outbox to a user, and the
 * accepted product model has none.
 *
 * Confirmed by reading about3Pane.js: Thunderbird already has a supported,
 * native, per-profile folder-pane toggle for exactly this —
 * `folderPane.hideLocalFolders`, backed by the same real, persisted XULStore
 * mechanism used elsewhere in this codebase (`folderPaneLocalFolders`
 * `hidden`), not a DOM-mutation chrome hack and not a new native-chrome
 * bridge. This never deletes, disables, or corrupts the Local Folders
 * account/server itself — Thunderbird can still use it internally (e.g. as
 * a fallback store) and a user can still reach it via Account Settings; it
 * is only removed from the visible folder-pane tree. XULStore is
 * profile-scoped exactly like prefs.js, so this never touches a separate
 * stock Thunderbird profile/installation.
 *
 * Idempotent (checked via the real persisted value, not just the module-
 * level flag, so it stays correct even if something else in the profile
 * changed it) and applied once per document since it is account-independent
 * global folder-pane state, not scoped to any particular OceanMail account.
 *
 * Writes the XULStore value directly (for future sessions/re-renders) AND,
 * when this window's `folderPane` is already live, sets its
 * `hideLocalFolders` property too — the exact same pair of writes
 * Thunderbird's own `toggleLocalFolders()` command handler performs — so an
 * already-open folder pane in the CURRENT session updates immediately
 * rather than only on the next restart.
 *
 * @param {Window} [win] - the about:3pane window, if available, for the
 *   live-update half of this; the XULStore write happens regardless.
 */
function ensureLocalFoldersHidden(win) {
  const MESSENGER = "chrome://messenger/content/messenger.xhtml";
  const alreadyHidden =
    Services.xulStore.hasValue(
      "chrome://messenger/content/messenger.xhtml",
      "folderPaneLocalFolders",
      "hidden"
    ) &&
    ["true", ""].includes(
      Services.xulStore.getValue(
        "chrome://messenger/content/messenger.xhtml",
        "folderPaneLocalFolders",
        "hidden"
      )
    );
  if (!alreadyHidden) {
    // Remember what the profile had before OceanMail changed it, so that
    // disabling or removing the extension can put it back. Only the first
    // change is recorded: a later pass must not overwrite the user's own
    // original value with the value OceanMail wrote.
    if (!Services.xulStore.hasValue(MESSENGER, "oceanmailLocalFolders", "originalHidden")) {
      const original = Services.xulStore.hasValue(MESSENGER, "folderPaneLocalFolders", "hidden")
        ? Services.xulStore.getValue(MESSENGER, "folderPaneLocalFolders", "hidden")
        : LOCAL_FOLDERS_ABSENT;
      Services.xulStore.setValue(MESSENGER, "oceanmailLocalFolders", "originalHidden", original);
    }
    Services.xulStore.setValue(
      "chrome://messenger/content/messenger.xhtml",
      "folderPaneLocalFolders",
      "hidden",
      "true"
    );
  }
  try {
    if (win?.folderPane) {
      // The getter rereads XULStore and changes the cached state, which can
      // prevent the setter from rebuilding the live tree. Set directly.
      win.folderPane.hideLocalFolders = true;
    }
  } catch {
    // Live update is a best-effort convenience; the XULStore write above
    // still ensures Local Folders stays hidden from the next restart on.
  }
  return !alreadyHidden;
}

/**
 * Undoes ensureLocalFoldersHidden() when the extension is disabled, removed
 * or reloaded (issue #11). Only a value OceanMail itself changed is put
 * back: if the user had already hidden Local Folders, nothing was recorded
 * and nothing is restored, so their own choice stands.
 *
 * @param {Window[]} wins - live about:3pane windows to update now.
 * @returns {boolean} whether a recorded value was restored.
 */
function restoreLocalFoldersVisibility(wins) {
  const MESSENGER = "chrome://messenger/content/messenger.xhtml";
  if (!Services.xulStore.hasValue(MESSENGER, "oceanmailLocalFolders", "originalHidden")) {
    return false;
  }
  const original = Services.xulStore.getValue(MESSENGER, "oceanmailLocalFolders", "originalHidden");
  if (original === LOCAL_FOLDERS_ABSENT) {
    Services.xulStore.removeValue(MESSENGER, "folderPaneLocalFolders", "hidden");
  } else {
    Services.xulStore.setValue(MESSENGER, "folderPaneLocalFolders", "hidden", original);
  }
  Services.xulStore.removeValue(MESSENGER, "oceanmailLocalFolders", "originalHidden");
  const hidden = ["true", ""].includes(original);
  for (const win of wins || []) {
    try {
      if (win?.folderPane) {
        win.folderPane.hideLocalFolders = hidden;
      }
    } catch {
      // Best effort, as in ensureLocalFoldersHidden(): the stored value is
      // already restored and applies from the next restart.
    }
  }
  return true;
}

/**
 * Issue #11, scope: Local Folders is hidden only while this profile has at
 * least one OceanMail account (the explicit account list syncFolders gets).
 * With none, for example a stock profile that has the extension installed
 * but no OceanMail account, this pass changes nothing: the user's own
 * setting stands. It does not restore either: an empty count can also mean
 * "accounts not known yet" (see restoreLocalFoldersWhenNoAccountLeft for
 * the one case that does restore, and onShutdown for disable, removal or
 * reload).
 *
 * @param {Window} win - the about:3pane window for the live update
 * @param {number} oceanmailAccountCount
 * @returns {boolean} whether this pass hid Local Folders
 */
function applyLocalFoldersPolicy(win, oceanmailAccountCount) {
  if (!(oceanmailAccountCount > 0)) {
    return false;
  }
  return ensureLocalFoldersHidden(win);
}

/**
 * Desktop #32: tells "accounts not known yet" apart from "this profile has
 * no OceanMail account left", once per syncFolders pass.
 *
 * - No ids requested: background.js has not provisioned its accounts yet
 *   (the 10 s timer can run first, or provisioning failed). Nothing is
 *   restored, so Local Folders does not flash on and off at startup.
 * - Ids requested, and at least one of those accounts is still in the
 *   profile: Local Folders stays hidden (applyLocalFoldersPolicy).
 * - Ids requested, and none of them is in the profile any more: the user
 *   removed the last OceanMail account. Give back the Local Folders value
 *   OceanMail recorded, as onShutdown does, without waiting for a restart.
 *   If the user had hidden Local Folders themselves, nothing was recorded
 *   and nothing changes. If an OceanMail account comes back (the next
 *   start provisions it again), applyLocalFoldersPolicy records and hides
 *   again.
 *
 * @param {Window[]} wins - every about:3pane window, for the live update
 * @param {number} requestedAccountCount - ids background.js passed in
 * @param {number} oceanmailAccountCount - of those, accounts still present
 * @returns {boolean} whether this pass restored Local Folders
 */
function restoreLocalFoldersWhenNoAccountLeft(wins, requestedAccountCount, oceanmailAccountCount) {
  if (!(requestedAccountCount > 0) || oceanmailAccountCount > 0) {
    return false;
  }
  return restoreLocalFoldersVisibility(wins);
}

/**
 * Places Available immediately after Inbox, and — if the account's marked
 * Saved folder has synced and shown up as a real folder-tree row — moves
 * that row to sit
 * immediately after Available. Matches the accepted hierarchy `Inbox,
 * Available, Saved, Drafts, Sent` (project-lead correction, PR #7 review).
 * Only repositions the existing live row; Saved's actual IMAP storage is
 * never touched here (that is background.js's `ensureSavedFolders()`).
 *
 * `savedFolderName` is the name background.js gave for this account's
 * marked Saved folder (#97). Without one, no row is moved: a folder that
 * merely happens to be named "Saved" is never treated as OceanMail's.
 *
 * @returns {boolean} whether any row was actually moved this pass
 */
function positionAvailableAndSaved(doc, serverRow, availableRow, MailServices, savedFolderName) {
  let moved = false;
  const childList = serverRow.childList;

  const inboxRow = findFolderRowByFlag(childList, MailServices, Ci.nsMsgFolderFlags.Inbox);
  if (inboxRow && inboxRow.nextElementSibling !== availableRow) {
    inboxRow.after(availableRow);
    moved = true;
  } else if (!inboxRow && availableRow.parentElement !== childList) {
    childList.appendChild(availableRow);
    moved = true;
  }

  const savedRow = savedFolderName
    ? findFolderRowByName(childList, MailServices, savedFolderName)
    : null;
  if (savedRow && availableRow.nextElementSibling !== savedRow) {
    availableRow.after(savedRow);
    moved = true;
  }

  return moved;
}

function wireSelectListener(doc, extensionBaseURL, MailServices, MailE10SUtils) {
  const folderTree = doc.getElementById("folderTree");
  if (!folderTree || folderTree.dataset.oceanmailWired) {
    return;
  }
  ensureOverlay(doc);
  const banner = ensureSentBanner(doc);

  // Named (not anonymous) so onShutdown() can actually remove it — an
  // anonymous listener registered here could never be un-registered, so a
  // reloaded extension would accumulate a duplicate on every reload
  // (project-lead correction, PR #7 review). Stored directly on the
  // element rather than a module-level WeakMap so cleanup only ever needs
  // the folderTree reference it already has.
  function onSelect() {
    const row = folderTree.selectedRow;
    if (row?.dataset?.oceanmailPseudo) {
      banner.hidden = true;
      showOverlay(doc, row.dataset.oceanmailUrl, MailE10SUtils);
      return;
    }

    hideOverlay(doc);

    // `doc._oceanmailAccountsByServerKey` is refreshed by processDocument
    // on every sync pass, so this always reflects the current explicit
    // OceanMail account list rather than a stale closure snapshot.
    const accountsByServerKey = doc._oceanmailAccountsByServerKey;
    let account = null;
    try {
      const folder = row?.uri ? MailServices.folderLookup.getFolderForURL(row.uri) : null;
      if (folder?.getFlag(Ci.nsMsgFolderFlags.SentMail)) {
        account = accountsByServerKey?.get(folder.server.key) || null;
      }
    } catch {
      // Row didn't resolve to a real folder — leave account null.
    }

    if (account) {
      const { email, name, login } = accountDisplay(account);
      const label = banner.querySelector(`#${SENT_BANNER_ID}-label`);
      // local verification workstation live-defect correction (PR #7): Thunderbird's thread-pane
      // list mode (Cards vs. Table — `mail.threadpane.listview`, confirmed
      // in about3Pane.js as a single global int pref with NO per-folder
      // override anywhere in this build) determines whether custom columns
      // render at all: Cards view's card template
      // (ThreadPaneColumns.getDefaultColumnsForCardsView) is a fixed field
      // list that does not include custom columns — or even the native
      // priorityCol — so the "OceanMail Status" column is genuinely
      // invisible in Cards view, Thunderbird's own default. The banner
      // used to unconditionally claim the column "shows delivery status
      // inline", which was false whenever Cards view was active — exactly
      // the "misleading, core feature invisible" defect found live. Never
      // force Table view globally to work around this (would affect any
      // unrelated account sharing the profile) — instead read the current
      // mode read-only and never overclaim; the button below (not the
      // column) is this alpha's one reliable, view-mode-independent way to
      // see delivery status, since the banner itself lives outside the
      // thread-pane's Cards/Table row rendering entirely.
      // In Table view the user can hide the column (#365), so the text
      // doesn't say that it is there now.
      const isTableView = Services.prefs.getIntPref("mail.threadpane.listview", 0) === 1;
      label.textContent = isTableView
        ? `OceanMail: the "OceanMail Status" column shows ${name}'s delivery status here, unless you hid it. Open Sent details below to see it either way.`
        : `OceanMail: this Cards view doesn't show the "OceanMail Status" column (Thunderbird only shows custom columns in Table view) — open Sent details below for ${name}'s delivery status.`;
      const button = banner.querySelector(`#${SENT_BANNER_ID}-button`);
      button.textContent = "View Sent details";
      button.onclick = () => {
        const url = pageURL(extensionBaseURL, { page: "sent" }, email, name, login);
        showOverlay(doc, url, MailE10SUtils, { focus: true });
      };
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }

  folderTree._oceanmailSelectHandler = onSelect;
  folderTree.addEventListener("select", onSelect);
  folderTree.dataset.oceanmailWired = "true";
}

function unwireSelectListener(doc) {
  const folderTree = doc.getElementById("folderTree");
  if (!folderTree) {
    return;
  }
  if (folderTree._oceanmailSelectHandler) {
    folderTree.removeEventListener("select", folderTree._oceanmailSelectHandler);
    delete folderTree._oceanmailSelectHandler;
  }
  delete folderTree.dataset.oceanmailWired;
  delete doc._oceanmailAccountsByServerKey;
}

/**
 * Truthful, per-message Sent delivery-status text for the native
 * "OceanMail Status" column (#221). The background reads each OceanMail
 * account's own Sent status from the paired Station
 * (GET /api/v1/accounts/{login}/sent) and passes it here as plain data:
 * account login to Message-ID key to text (station/sent-column.js
 * sentColumnStatusForAccount). This function only looks the message's
 * Message-ID up in that map:
 *
 * - no entry for the account (not paired, read refused, unreachable or
 *   invalid): "Status unavailable — no Station message correlation";
 * - entry, but this Message-ID is not in it: the entry's "" key when set
 *   (the account's read was full and may be incomplete, so the message was
 *   not checked, #269), else "Not reported by the Station";
 * - otherwise the entry's text, which is the Sent-details view's wording.
 *
 * Status is never derived from the message's subject or any other content
 * (project-lead correction, PR #7 review: a subject-keyed demo table was
 * rejected because it let a real message show fabricated status). No
 * lab-account address is hard-coded here. The key normalization matches
 * sent-column.js messageIdKey(), which this privileged script cannot import.
 *
 * @param {nsIMsgDBHdr} msgHdr
 * @param {Map<string, object>} accountsByServerKey
 * @param {Object<string, Object<string, string>>} [sentStatusByLogin]
 * @returns {string} "" when the column is not meaningful for this message
 */
function sentStatusText(msgHdr, accountsByServerKey, sentStatusByLogin) {
  let folder;
  try {
    folder = msgHdr.folder;
  } catch {
    return "";
  }
  if (!folder?.getFlag(Ci.nsMsgFolderFlags.SentMail)) {
    return "";
  }
  const account = accountsByServerKey.get(folder.server?.key);
  if (!account) {
    return "";
  }
  const login = account.incomingServer?.username;
  const byId =
    login && sentStatusByLogin && Object.hasOwn(sentStatusByLogin, login) ? sentStatusByLogin[login] : null;
  if (!byId || typeof byId !== "object") {
    return "Status unavailable — no Station message correlation";
  }
  let id = typeof msgHdr.messageId === "string" ? msgHdr.messageId.trim() : "";
  if (id.startsWith("<") && id.endsWith(">")) {
    id = id.slice(1, -1).trim();
  }
  const text = id && !/[\s<>]/.test(id) && Object.hasOwn(byId, id) ? byId[id] : null;
  if (typeof text === "string" && text) {
    return text;
  }
  const unlisted = Object.hasOwn(byId, "") ? byId[""] : null;
  return typeof unlisted === "string" && unlisted ? unlisted : "Not reported by the Station";
}

/**
 * The column is registered globally with `hidden: true` (project-lead
 * correction, PR #7 review: an unrelated account/folder with no persisted
 * column layout could otherwise display an empty OceanMail column even
 * though the callback returns blank for it). Visibility is instead granted
 * explicitly, per real folder, ONLY for the exact OceanMail accounts
 * `syncFolders()` was given, in that folder's own real, persisted
 * `columnStates` property (the same one `about3Pane.js`'s
 * `restoreColumnsState()`/`applyPersistedColumnsState()` reads).
 */
function folderColumnState(folder) {
  let db;
  try {
    db = folder.msgDatabase;
  } catch {
    return null;
  }
  if (!db) {
    return null;
  }
  const info = db.dBFolderInfo;
  let state = {};
  try {
    const raw = info.getCharProperty("columnStates");
    state = raw ? JSON.parse(raw) : {};
  } catch {
    state = {};
  }
  return { info, state };
}

/**
 * Shows columns in one real folder, each of them once: a column the user
 * hides afterwards stays hidden (#365). What was shown is recorded in the
 * folder, next to its layout.
 *
 * Thunderbird hides every column that a saved layout does not name. So a
 * folder without a layout first gets Thunderbird's own default layout, or it
 * would show nothing but these columns in Table view. Versions before #365
 * wrote such a layout, with no entry for the subject; it is repaired here.
 * Thunderbird itself always saves an entry for every column.
 *
 * @returns {boolean} whether this actually changed anything
 */
function showColumnsOnce(folder, columnIds, ThreadPaneColumns) {
  const found = folderColumnState(folder);
  if (!found) {
    return false;
  }
  const { info, state } = found;
  const shown = shownColumns(info);
  const wanted = columnIds.filter((id) => !shown.has(id));
  const incomplete = !Object.hasOwn(state, "subjectCol");
  if (wanted.length === 0 && !incomplete) {
    return false;
  }
  if (incomplete) {
    for (const { id, hidden, ordinal } of ThreadPaneColumns.getDefaultColumns(folder)) {
      if (id === STATUS_COLUMN_ID) {
        continue; // Ours, hidden by default: only `columnIds` puts it in a layout.
      }
      state[id] = { visible: !hidden || state[id]?.visible === true, ordinal };
    }
  }
  for (const id of wanted) {
    state[id] = { ...(state[id] || {}), visible: true, ordinal: state[id]?.ordinal ?? 90 };
    shown.add(id);
  }
  info.setCharProperty("columnStates", JSON.stringify(state));
  info.setCharProperty(COLUMNS_SHOWN_KEY, [...shown].join(","));
  return true;
}

function shownColumns(info) {
  let stored = "";
  try {
    stored = info.getCharProperty(COLUMNS_SHOWN_KEY);
  } catch {
    // Nothing recorded.
  }
  return new Set((stored || "").split(",").filter(Boolean));
}

function accountFolder(account, flag) {
  try {
    return account.incomingServer.rootFolder.getFolderWithFlags(flag) || null;
  } catch {
    return null;
  }
}

/**
 * The OceanMail Status column in the account's Sent folder, and
 * Thunderbird's own `priorityCol` (a message's real stored priority, see
 * `space/lib/importance.js`'s Stage 3) in Inbox and Sent, so that a
 * high-priority message can be seen as Important in Table view.
 */
function showAccountColumns(account, ThreadPaneColumns) {
  const inbox = accountFolder(account, Ci.nsMsgFolderFlags.Inbox);
  const sent = accountFolder(account, Ci.nsMsgFolderFlags.SentMail);
  if (inbox) {
    showColumnsOnce(inbox, ["priorityCol"], ThreadPaneColumns);
  }
  if (sent) {
    showColumnsOnce(sent, ["priorityCol", STATUS_COLUMN_ID], ThreadPaneColumns);
  }
}

/**
 * Cleanup: takes the OceanMail Status entry out of the Sent folder's saved
 * layout, since it is there only because this extension put it there. The
 * record that it was shown goes too, so that it comes back with OceanMail,
 * unless the user had hidden it. `priorityCol` is Thunderbird's own column
 * and stays as it is: hiding it could fight a choice the user made.
 */
function removeStatusColumnState(account) {
  const sent = accountFolder(account, Ci.nsMsgFolderFlags.SentMail);
  const found = sent && folderColumnState(sent);
  if (!found || !Object.hasOwn(found.state, STATUS_COLUMN_ID)) {
    return;
  }
  const { info, state } = found;
  const hiddenByUser = state[STATUS_COLUMN_ID]?.visible === false;
  delete state[STATUS_COLUMN_ID];
  info.setCharProperty("columnStates", JSON.stringify(state));
  if (!hiddenByUser) {
    const shown = shownColumns(info);
    shown.delete(STATUS_COLUMN_ID);
    info.setCharProperty(COLUMNS_SHOWN_KEY, [...shown].join(","));
  }
}

let statusColumnRegistered = false;
// Registration happens exactly once (ThreadPaneColumns.addCustomColumn
// throws on a duplicate id), so the textCallback closure below cannot
// capture a per-call `accountsByServerKey` — it would freeze on whichever
// call happened to register it (e.g. an empty map before accounts finish
// provisioning). This module-level binding is updated on every syncFolders()
// call instead, so the already-registered callback always reads the
// current explicit OceanMail account list.
let currentAccountsByServerKey = new Map();
// Login to Message-ID key to column text, also replaced on every syncFolders().
let currentSentStatusByLogin = {};

function ensureStatusColumn(ThreadPaneColumns) {
  if (statusColumnRegistered) {
    return;
  }
  ThreadPaneColumns.addCustomColumn(STATUS_COLUMN_ID, {
    name: "OceanMail Status",
    resizable: true,
    // Hidden by default globally — visibility is granted explicitly, per
    // real Sent folder, only for the exact OceanMail accounts syncFolders()
    // was given (see showAccountColumns above).
    hidden: true,
    sortable: false,
    textCallback(msgHdr) {
      // Defensive: this callback runs for EVERY message row Thunderbird
      // renders anywhere `DEFAULT_COLUMNS` is consulted, not just our own
      // folders, so a thrown error here has a large blast radius (it would
      // not just break our column — see the column-registration comment in
      // ThreadPaneColumns.mjs). Never let it escape.
      try {
        return sentStatusText(msgHdr, currentAccountsByServerKey, currentSentStatusByLogin);
      } catch {
        return "";
      }
    }
  });
  statusColumnRegistered = true;
}

function processDocument(doc, win, accounts, savedFolderNames, extensionBaseURL, MailServices, MailE10SUtils) {
  if (!doc || doc.readyState !== "complete" || !doc.getElementById("folderTree")) {
    return 0;
  }
  ensureStyle(doc);
  applyLocalFoldersPolicy(win, accounts.length);
  // NOTE: every row for a given account carries the SAME data-server-key
  // (folder-tree-row.mjs sets it generically, not only on the account
  // root), so this selector alone matches every folder under the account,
  // not just its root row. The `folder.isServer` check below is what
  // actually narrows this down to the one true root row per account — do
  // not remove it.
  const accountsByServerKey = new Map(accounts.map((a) => [a.incomingServer.key, a]));
  // Refreshed every pass so the select listener's Sent-folder detection
  // always reflects the current explicit OceanMail account list, never a
  // stale snapshot from whenever the listener was first wired.
  doc._oceanmailAccountsByServerKey = accountsByServerKey;
  wireSelectListener(doc, extensionBaseURL, MailServices, MailE10SUtils);

  let inserted = 0;
  const serverRows = doc.querySelectorAll('li[is="folder-tree-row"][data-server-key]');
  for (const serverRow of serverRows) {
    const account = accountsByServerKey.get(serverRow.dataset.serverKey);
    if (!account) {
      // Not one of the explicit OceanMail accounts passed into syncFolders
      // — never touched (project-lead correction, PR #7 review).
      continue;
    }
    const folder = resolveRowFolder(serverRow, MailServices);
    if (!folder?.isServer) {
      continue;
    }
    const { inserted: rowInserted, row: availableRow } = ensureAvailableRow(
      doc,
      serverRow,
      account,
      extensionBaseURL
    );
    inserted += rowInserted;
    positionAvailableAndSaved(doc, serverRow, availableRow, MailServices, savedFolderNameFor(savedFolderNames, account.key));
  }
  return inserted;
}

// Own-property lookup: an account key such as "constructor" must never
// resolve to something inherited.
function savedFolderNameFor(savedFolderNames, accountKey) {
  if (!savedFolderNames || !Object.prototype.hasOwnProperty.call(savedFolderNames, accountKey)) {
    return null;
  }
  const name = savedFolderNames[accountKey];
  return typeof name === "string" && name ? name : null;
}

function forEach3PaneDocument(callback) {
  let windowCount = 0;
  let tabCount = 0;
  for (const win of Services.wm.getEnumerator("mail:3pane")) {
    windowCount++;
    const tabmail = win.document.getElementById("tabmail");
    if (!tabmail) {
      continue;
    }
    for (const tabInfo of tabmail.tabInfo) {
      const chromeBrowser = tabInfo.chromeBrowser;
      if (!chromeBrowser || chromeBrowser.currentURI?.spec !== "about:3pane") {
        continue;
      }
      tabCount++;
      callback(chromeBrowser.contentDocument, chromeBrowser.contentWindow);
    }
  }
  return { windowCount, tabCount };
}

var oceanmailMailFolders = class extends ExtensionAPI {
  getAPI(context) {
    const extensionBaseURL = context.extension.baseURI.spec;

    return {
      oceanmailMailFolders: {
        /**
         * @param {string[]} oceanmailAccountIds - exact Thunderbird account
         *   keys returned by `oceanmailAccounts.ensureAccount()`. Only
         *   these accounts are ever touched — never inferred from generic
         *   IMAP-ness (project-lead correction, PR #7 review).
         * @param {Object<string, string>} [savedFolderNames] - account key to
         *   the name of that account's marked Saved folder (#97). An
         *   account without an entry gets no Saved row positioned.
         * @param {Object<string, Object<string, string>>} [sentStatusByLogin] -
         *   account login to Message-ID key to Sent-column text (#221). An
         *   account without an entry shows "Status unavailable".
         */
        async syncFolders(oceanmailAccountIds, savedFolderNames, sentStatusByLogin) {
          const { MailServices } = ChromeUtils.importESModule(
            "resource:///modules/MailServices.sys.mjs"
          );
          const { MailE10SUtils } = ChromeUtils.importESModule(
            "resource:///modules/MailE10SUtils.sys.mjs"
          );
          const { ThreadPaneColumns } = ChromeUtils.importESModule(
            "chrome://messenger/content/ThreadPaneColumns.mjs"
          );

          const idSet = new Set(oceanmailAccountIds || []);
          const accounts = MailServices.accounts.accounts.filter((a) => idSet.has(a.key));
          currentAccountsByServerKey = new Map(accounts.map((a) => [a.incomingServer.key, a]));
          currentSentStatusByLogin =
            sentStatusByLogin && typeof sentStatusByLogin === "object" ? sentStatusByLogin : {};

          try {
            ensureStatusColumn(ThreadPaneColumns);
            for (const account of accounts) {
              showAccountColumns(account, ThreadPaneColumns);
            }
            ThreadPaneColumns.refreshCustomColumn(STATUS_COLUMN_ID);
          } catch (err) {
            console.error("[oceanmailMailFolders] status column registration failed:", err);
          }

          let rowsInserted = 0;
          const docErrors = [];
          try {
            const paneWindows = [];
            if (idSet.size > 0 && accounts.length === 0) {
              forEach3PaneDocument((_doc, win) => paneWindows.push(win));
            }
            restoreLocalFoldersWhenNoAccountLeft(paneWindows, idSet.size, accounts.length);
          } catch (err) {
            docErrors.push(String(err) + (err?.stack ? `\n${err.stack}` : ""));
          }
          const { windowCount, tabCount } = forEach3PaneDocument((doc, win) => {
            try {
              rowsInserted += processDocument(doc, win, accounts, savedFolderNames, extensionBaseURL, MailServices, MailE10SUtils);
            } catch (err) {
              docErrors.push(String(err) + (err?.stack ? `\n${err.stack}` : ""));
            }
          });

          return { windowCount, tabCount, accountCount: accounts.length, rowsInserted, docErrors };
        }
      }
    };
  }

  onShutdown(isAppShutdown) {
    if (isAppShutdown) {
      return;
    }
    try {
      forEach3PaneDocument((doc) => {
        if (!doc) {
          return;
        }
        for (const row of doc.querySelectorAll("[data-oceanmail-pseudo]")) {
          row.remove();
        }
        doc.getElementById(PSEUDO_OVERLAY_ID)?.remove();
        doc.getElementById(SENT_BANNER_ID)?.remove();
        doc.getElementById(PSEUDO_STYLE_ID)?.remove();
        doc.body?.classList.remove(PSEUDO_BODY_CLASS);
        unwireSelectListener(doc);
      });
      // Give the profile back the Local Folders visibility it had before
      // OceanMail hid it (issue #11).
      const paneWindows = [];
      forEach3PaneDocument((_doc, win) => paneWindows.push(win));
      restoreLocalFoldersVisibility(paneWindows);
      // Remove this extension's own column-state entry from every OceanMail
      // account's Sent folder — a stock-Thunderbird uninstall/disable of
      // OceanMail must leave no residue in that folder's saved layout, not
      // just unregister the global column definition (project-lead
      // correction, PR #7 review).
      for (const account of currentAccountsByServerKey.values()) {
        removeStatusColumnState(account);
      }
      if (statusColumnRegistered) {
        const { ThreadPaneColumns } = ChromeUtils.importESModule(
          "chrome://messenger/content/ThreadPaneColumns.mjs"
        );
        ThreadPaneColumns.removeCustomColumn(STATUS_COLUMN_ID);
        statusColumnRegistered = false;
      }
      currentAccountsByServerKey = new Map();
      currentSentStatusByLogin = {};
    } catch (err) {
      console.error("[oceanmailMailFolders] cleanup on shutdown failed:", err);
    }
  }
};
