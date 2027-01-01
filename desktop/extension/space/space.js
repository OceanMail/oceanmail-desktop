// OceanMail page bootstrap.
//
// Per Decision 0007 (native Thunderbird shell): this file does not drive a
// full application shell with its own primary/secondary navigation.
// Station is opened by its own native Spaces-toolbar button
// (background.js), which sets `?page=station` on this same index.html.
// Emergency is not part of Desktop (ADR-030, #340); an old
// `?page=emergency` URL falls through to the Station page like any
// unknown page. Per Decision 0008 (account-scoped Mail views) and the
// owner's final mail-model decision (no user-facing Outbox — Sent carries
// delivery status instead): Available and Sent-status are not Spaces at
// all — they are opened by experiment/mail-folders.js loading this same
// index.html with `?page=available|sent&account=<email>&accountName=<name>`
// (and `&accountLogin=<login>`, which the Station knows the account by, #82)
// into a content region it manages inside Thunderbird's native Mail
// 3-pane, once per OceanMail account (Available from its own pseudo-folder
// row; Sent-status from a banner shown on the account's real, native Sent
// folder). This file reads those query parameters, mounts exactly the
// right page (scoped to the right account where relevant), and wires only
// page-local controls (theme, and — Station page only — the Watch/Compact
// density toggle). It never renders navigation between pages/accounts;
// that is exclusively the native Spaces toolbar's and native folder pane's
// job.
//
// One exception, for review only: `?page=preview` mounts the Desktop preview
// (views/preview-shell.js), a page-local list of links to every preview
// screen. It is reached from a link on the Station page, not from the native
// Spaces toolbar, and it does not replace any native destination.

import { createPreferencesStore, createInMemoryStorageArea } from "./lib/preferences.js";
import { createStatusBarRefresher } from "./lib/status-bar-refresh.js";
import { createPairedClientCache, watchPairing } from "./lib/paired-client.js";
import {
  openDashboard,
  listenForOpenDashboard,
  takePendingOpenDashboard,
  focusDashboard,
  STATUS_BAR_CHANNEL
} from "./lib/status-bar-nav.js";
import { mountAvailableStationView } from "./views/available-station-view.js";
import { mountSentStationView } from "./views/sent-station-view.js";
import { mountDashboardView } from "./views/dashboard-view.js";
import { mountWatchView } from "./views/watch-view.js";
import { mountStationView } from "./views/station-view.js";
import { mountWelcomeView } from "./views/welcome-view.js";
import { mountStationPreview } from "./views/station-preview-view.js";
import { mountStationPairing } from "./views/station-pairing-view.js";
import { mountNotificationSettingsView } from "./views/notification-settings-view.js";
import { createPairingService } from "../station/pairing-service.js";
import { createStationClientHandler } from "./station-wiring.js";
import {
  BUILT_IN_SCREENS,
  loadStationPreviewScreens,
  mountPreviewShell,
  orderScreens
} from "./views/preview-shell.js";

const PAGE_TITLES = {
  preview: "Desktop preview",
  available: "Available",
  sent: "Sent status",
  station: "Station",
  welcome: "Welcome",
  settings: "Notifications",
  "station-preview": "Station preview"
};

const ACCOUNT_VIEWS = Object.assign(Object.create(null), {
  available: mountAvailableStationView,
  sent: mountSentStationView
});

const storageArea =
  typeof browser !== "undefined" && browser.storage && browser.storage.local
    ? browser.storage.local
    : createInMemoryStorageArea();
const preferences = createPreferencesStore(storageArea);

const queryParams = new URLSearchParams(window.location.search);
const page = queryParams.get("page") || "station";
// Present only for account-scoped pages (Available/Outbox), set by
// experiment/mail-folders.js from the real Thunderbird account it found —
// never invented/defaulted here, so a missing value is a visible bug rather
// than silently falling back to some other account's data.
const account = queryParams.has("account")
  ? {
      email: queryParams.get("account"),
      name: queryParams.get("accountName") || queryParams.get("account"),
      // #82: the account's login, which the Station keys Sent status by.
      login: queryParams.get("accountLogin") || null
    }
  : null;

// Set once the Station page's Dashboard section has rendered (#29);
// declared before init() runs.
let stationDashboardReady = false;
// Bumped by renderStationDashboardSection; declared before init() runs.
let dashboardSectionGeneration = 0;
// Paired device client for the Station page, or null (see mountStationPage).
let deviceClient = null;
// The Station page's pairing card (a promise: a change that comes while it
// mounts is looked at once it has).
let pairingCard = null;
// The restored pairing's client on every other page.
const pairedClient = createPairedClientCache(restorePairing);
// Background work never steals focus (DT-13): the refresh only rewrites the
// bar in place; see lib/status-bar-refresh.js.
const refreshStatusPill = createStatusBarRefresher({
  doc: document,
  getClient: statusBarClient,
  online: () => (typeof navigator !== "undefined" ? navigator.onLine : undefined)
});

init();

async function init() {
  const prefs = await preferences.load();
  applyTheme(prefs.theme);

  const titleSuffix = account ? `${PAGE_TITLES[page] || page} — ${account.name}` : PAGE_TITLES[page] || "Station";
  document.title = `OceanMail — ${titleSuffix}`;
  document.getElementById("page-title").textContent = titleSuffix;

  wireTopbar();
  const watchToggle = document.getElementById("watch-toggle");
  if (page === "station") {
    watchToggle.hidden = false;
    applyWatchToggleUI(prefs.watchMode);
  } else {
    watchToggle.hidden = true;
  }

  watchPairing(typeof browser !== "undefined" ? browser.storage : undefined, onPairingChanged);
  await mountPage();

  wireStatusPill();
  await refreshStatusPill();
  setInterval(refreshStatusPill, 30_000);
}

// ---------------------------------------------------------------------------
// Page mounting
// ---------------------------------------------------------------------------

async function mountPage() {
  const root = document.getElementById("page-root");
  if (page === "preview") {
    await mountPreviewPage(root);
  } else if (ACCOUNT_VIEWS[page]) {
    await mountAccountPage();
  } else if (page === "welcome") {
    mountWelcomeView(root, { closePage: closeThisTab });
  } else if (page === "settings") {
    // Notification categories (DT-15). Page-local settings, not navigation.
    await mountNotificationSettingsView(root, preferences);
  } else if (page === "station-preview") {
    // Desktop preview: Station screens on sample data only. `#link`,
    // `#evidence` or `#approvals` picks the screen.
    const preview = mountStationPreview(root, {
      screen: window.location.hash.slice(1),
      onScreenChange: (id) => history.replaceState(null, "", `#${id}`)
    });
    window.addEventListener("hashchange", () => preview.show(window.location.hash.slice(1)));
  } else {
    await mountStationPage(root);
  }
}

// Desktop preview: every preview screen behind one page-local list of links
// (views/preview-shell.js). The URL hash names the screen.
async function mountPreviewPage(root) {
  const station = await loadStationPreviewScreens();
  if (station.status === "missing") {
    console.info("[OceanMail] Station preview screens not in this build:", station.error);
  }
  const shell = mountPreviewShell(root, {
    screens: orderScreens(BUILT_IN_SCREENS, station.screens),
    hash: window.location.hash,
    onNavigate: (id) => history.replaceState(null, "", `#${id}`)
  });
  window.addEventListener("hashchange", () => {
    if (window.location.hash.slice(1) !== shell.current()) shell.show(window.location.hash, { focus: true });
  });
  await shell.ready;
}

// Opens the Desktop preview in a new tab. A plain link is the fallback
// outside Thunderbird.
function wirePreviewLink(root) {
  const link = root.querySelector("#open-preview");
  if (!link) return;
  link.addEventListener("click", async (event) => {
    if (typeof browser === "undefined" || !browser.tabs) return;
    event.preventDefault();
    try {
      await browser.tabs.create({ url: browser.runtime.getURL("space/index.html?page=preview") });
    } catch (err) {
      console.error("[OceanMail] failed to open Desktop preview:", err);
    }
  });
}

// Opens another OceanMail page (`?page=<name>`) in a new tab. A plain link
// is the fallback outside Thunderbird.
function wirePageLink(root, selector, name) {
  const link = root.querySelector(selector);
  if (!link) return;
  link.addEventListener("click", async (event) => {
    if (typeof browser === "undefined" || !browser.tabs) return;
    event.preventDefault();
    try {
      await browser.tabs.create({ url: browser.runtime.getURL(`space/index.html?page=${name}`) });
    } catch (err) {
      console.error(`[OceanMail] failed to open ${name} page:`, err);
    }
  });
}

// Closes the tab this page is in (the first-run welcome tab).
async function closeThisTab() {
  try {
    const tab = typeof browser !== "undefined" && browser.tabs ? await browser.tabs.getCurrent() : null;
    if (tab) {
      await browser.tabs.remove(tab.id);
      return;
    }
  } catch {
    // fall through to window.close()
  }
  window.close();
}

// The pages of one mail account, read from the Station through the paired
// device client (the same restored pairing the status bar reads through).
async function mountAccountPage() {
  await ACCOUNT_VIEWS[page](document.getElementById("page-root"), requireAccount(), { getClient: statusBarClient });
}

function requireAccount() {
  if (!account) {
    // Should be unreachable: mail-folders.js always sets `account` for
    // these two pages. Fail loudly rather than silently showing no
    // account's — or worse, an implicitly-shared — data.
    throw new Error(`OceanMail: page=${page} requires an account, but none was provided in the URL`);
  }
  return account;
}

async function mountStationPage(root) {
  root.innerHTML = `
    <h1>Station</h1>
    <p class="page-lead">Your boat's OceanMail Station carries mail over the
      radio link. Pair this computer with it once; then this page shows the
      link and, for operators, what happened to a message.</p>
    <div id="station-pairing-section"></div>
    <div id="station-section"></div>
    <hr class="section-divider" />
    <div id="station-dashboard-section"></div>
    <p class="gap-note"><a id="open-preview" href="index.html?page=preview" target="_blank" rel="noopener">Open the Desktop preview</a>:
      every preview screen in one place, most of them on sample data.</p>
    <p class="gap-note"><a id="open-settings" href="index.html?page=settings" target="_blank" rel="noopener">Notification settings</a>:
      choose which notices OceanMail shows on this computer.</p>
  `;
  wirePreviewLink(root);
  wirePageLink(root, "#open-settings", "settings");
  // ADR-013 device client, set by the pairing card once paired/restored.
  // Module-level so the Dashboard mount (renderStationDashboardSection) reads
  // through the same paired client.
  deviceClient = null;
  const stationView = mountStationView(root.querySelector("#station-section"), { statusClient: () => deviceClient });
  if (typeof browser !== "undefined" && browser.oceanmailStationTrust && browser.permissions) {
    const service = createPairingService({
      storage: browser.storage.local,
      idb: indexedDB,
      permissions: browser.permissions,
      trust: browser.oceanmailStationTrust,
      fetchImpl: (...args) => fetch(...args),
      subtle: crypto.subtle
    });
    pairingCard = mountStationPairing(root.querySelector("#station-pairing-section"), {
      service,
      onClient: createStationClientHandler({
        getClient: () => deviceClient,
        setClient: (client) => {
          deviceClient = client;
        },
        refreshStatusPill,
        resetLinkPanels: () => stationView.resetLinkPanels(),
        sectionRendered: () => dashboardSectionGeneration > 0,
        renderSection: renderStationDashboardSection
      })
    });
    await pairingCard;
  }
  await renderStationDashboardSection();
  stationDashboardReady = true;
  // #29: a status bar click on another page that opened this page cold.
  if (takePendingOpenDashboard(statusBarStore(), Date.now())) focusDashboard(document);
}

// dashboardSectionGeneration (declared above init()) is bumped on every call
// so a call superseded by a newer one (e.g. the user clicking the
// Watch/Dashboard toggle again before the first click's Station reads have
// resolved) can detect that and discard its now-stale result instead of
// overwriting what the newer call already rendered.
async function renderStationDashboardSection() {
  const container = document.getElementById("station-dashboard-section");
  if (!container) {
    return;
  }
  const generation = ++dashboardSectionGeneration;
  const isCurrent = () => generation === dashboardSectionGeneration;
  const prefs = await preferences.load();
  if (prefs.watchMode) {
    await mountWatchView(container, isCurrent, { statusClient: () => deviceClient });
  } else {
    await mountDashboardView(container, isCurrent, { statusClient: () => deviceClient });
  }
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  if (theme === "system") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
  const isDark = resolveIsDark(theme);
  const toggle = document.getElementById("theme-toggle");
  toggle.setAttribute("aria-pressed", String(isDark));
  toggle.textContent = isDark ? "☀" : "🌙";
  toggle.title = isDark ? "Switch to light mode" : "Switch to night mode";
}

function resolveIsDark(theme) {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
}

// ---------------------------------------------------------------------------
// Watch / Compact mode (Station page only — a density mode, not a nav destination)
// ---------------------------------------------------------------------------

function applyWatchToggleUI(active) {
  const toggle = document.getElementById("watch-toggle");
  toggle.setAttribute("aria-pressed", String(active));
  toggle.title = active ? "Switch to full Dashboard" : "Switch to Watch / compact mode";
}

// ---------------------------------------------------------------------------
// Topbar (page-local only: theme + Station's Watch toggle)
// ---------------------------------------------------------------------------

function wireTopbar() {
  document.getElementById("theme-toggle").addEventListener("click", async () => {
    const prefs = await preferences.load();
    const currentlyDark = resolveIsDark(prefs.theme);
    const next = currentlyDark ? "light" : "dark";
    await preferences.set({ theme: next });
    applyTheme(next);
  });

  if (page === "station") {
    document.getElementById("watch-toggle").addEventListener("click", async () => {
      const prefs = await preferences.load();
      const next = !prefs.watchMode;
      await preferences.set({ watchMode: next });
      applyWatchToggleUI(next);
      await renderStationDashboardSection();
    });
  }

  if (typeof window !== "undefined" && window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", async () => {
      const prefs = await preferences.load();
      if (prefs.theme === "system") {
        applyTheme("system");
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Persistent link status bar
//
// Five fields (models/link-status-bar-model.js): Station, Internet, Radio,
// Grid, queued count. Station says how the paired device client's
// /api/v1/link read went (#69); Radio comes from that read. A read that fails or is not possible (not paired) leaves
// the field "not reported", never filled in.
//  - navigator.onLine is device/OS network-availability, not verified
//    Internet reachability: "unverified", never a confident "Online".
//  - Grid reads "not reported": Station serves no Grid freshness field.
//  - Queued: the count from the paired client's outbound queue summary read
//    (/api/v1/link/outbound-queue/summary), "not reported" when that read
//    fails or is refused, never a count from an earlier read. There are no
//    unauthenticated loopback reads (#81).
// ---------------------------------------------------------------------------

// DT-02: the bar is one button (Tab reaches it; Enter or Space activates
// it) that opens the Dashboard (lib/status-bar-nav.js).
function statusBarStore() {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function wireStatusPill() {
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(STATUS_BAR_CHANNEL) : null;
  if (channel && page === "station") {
    listenForOpenDashboard(channel, document, { store: statusBarStore(), isReady: () => stationDashboardReady });
  }
  document.getElementById("status-pill").addEventListener("click", async () => {
    try {
      await openDashboard({ page, doc: document, openStationSpace, channel, store: statusBarStore() });
    } catch (err) {
      console.error("[OceanMail] failed to open the Dashboard:", err);
    }
  });
}

async function openStationSpace() {
  const spaces = await browser.spaces.query({ name: "oceanmail_station", isSelfOwned: true });
  if (spaces[0]) {
    await browser.spaces.open(spaces[0].id);
  }
}

// On the Station page the pairing card supplies the client (deviceClient).
// Other pages restore the saved pairing, read-only, for this bar and the Sent
// status view, and keep it until the stored pairing changes (#328).
function statusBarClient() {
  return page === "station" ? Promise.resolve(deviceClient) : pairedClient.get();
}

async function restorePairing() {
  if (typeof browser === "undefined" || !browser.oceanmailStationTrust || !browser.permissions) return null;
  return createPairingService({
    storage: browser.storage.local,
    idb: indexedDB,
    permissions: browser.permissions,
    trust: browser.oceanmailStationTrust,
    fetchImpl: (...args) => fetch(...args),
    subtle: crypto.subtle
  }).restore();
}

// #328: a pairing stored, replaced or forgotten, here or in another tab.
function onPairingChanged() {
  if (page === "station") {
    // The card follows it and hands over the new client (onClient).
    pairingCard?.then((card) => card.pairingChanged()).catch(() => {});
    return;
  }
  pairedClient.reset();
  refreshStatusPill().catch(() => {});
  if (ACCOUNT_VIEWS[page]) {
    mountAccountPage().catch((err) => console.error(`[OceanMail] ${page} after a pairing change failed:`, err));
  }
}
