// Desktop preview shell.
//
// One page (`index.html?page=preview`) that reaches every preview screen
// from a single list of links, so a reviewer can walk the whole Desktop
// preview without a running Station or a configured account.
//
// This is not a second application shell. Decision 0007 keeps Thunderbird's
// native Spaces toolbar as the only primary navigation, and this page does
// not replace it: it is one page-local table of contents, reached from a
// link on the Station page, laid out as a strip above the screen rather than
// a rail beside it. Real product destinations (Mail, Station, Emergency)
// still open from native chrome.
//
// Screens come from two places:
//   - BUILT_IN_SCREENS: views already in this repository, mounted the same
//     way space.js mounts them, with a sample account where a view is
//     account-scoped.
//   - The Station preview screens (`STATION_PREVIEW_SCREENS`, exported by
//     ./station-preview-view.js). That module may not be in the build yet,
//     so it is loaded with a guarded dynamic import: if it is missing or
//     fails to load, the shell shows one "not in this build" entry instead
//     and every other screen still works.
//
// Every screen states its data source ("Sample data", "Reads the paired
// Station", ...) in the shell, before the view's own notices. All DOM built
// here uses createElement/textContent; nothing from a URL is rendered as
// markup.

import { mountAvailableView } from "./available-view.js";
import { mountSentStatusView } from "./sent-status-view.js";
import { mountDashboardView } from "./dashboard-view.js";
import { mountEmergencyView } from "./emergency-view.js";
import { mountWelcomeView } from "./welcome-view.js";
import { mountNotificationSettingsView } from "./notification-settings-view.js";
import { createPreferencesStore, createInMemoryStorageArea } from "../lib/preferences.js";
import { claimContainer, whileLive } from "../lib/mount-guard.js";

/** Account used by account-scoped views in the preview. Not a real account. */
export const SAMPLE_ACCOUNT = Object.freeze({ email: "preview@example.test", name: "Sample account" });

/**
 * Data-source labels. `kind` picks the badge style; `label` is the badge
 * text; `text` says what the screen does and does not show.
 */
export const SOURCES = Object.freeze({
  sample: { kind: "fixture", label: "Sample data", text: "Every value on this screen is invented. Nothing is read from or sent to a Station." },
  station: { kind: "info", label: "Reads the paired Station", text: "Reads the Station only through this computer's pairing. Not paired, the screen reads nothing and shows what is not reported." },
  local: { kind: "neutral", label: "Local only", text: "Works on this computer only. Nothing is sent over the radio link." },
  static: { kind: "neutral", label: "Static text", text: "Fixed text; no data." },
  preview: { kind: "fixture", label: "Not saved", text: "Settings on this screen start from the defaults and are forgotten when you leave it. Nothing is read from or sent to a Station." },
  missing: { kind: "warning", label: "Not in this build", text: "This build does not include these screens yet." }
});

export const BUILT_IN_SCREENS = Object.freeze([
  {
    id: "welcome",
    group: "Start",
    title: "Welcome",
    source: "static",
    mount: (container, { navigate }) => mountWelcomeView(container, { closePage: () => navigate("dashboard") })
  },
  {
    id: "dashboard",
    group: "Station",
    title: "Dashboard",
    source: "station",
    mount: (container, { isCurrent }) => mountDashboardView(container, isCurrent)
  },
  {
    id: "available",
    group: "Mail",
    title: "Available",
    source: "sample",
    mount: (container) => mountAvailableView(container, SAMPLE_ACCOUNT)
  },
  {
    id: "sent",
    group: "Mail",
    title: "Sent status",
    source: "sample",
    mount: (container) => mountSentStatusView(container, SAMPLE_ACCOUNT)
  },
  {
    id: "emergency",
    group: "Emergency",
    title: "Emergency draft",
    source: "local",
    mount: (container) => mountEmergencyView(container)
  },
  {
    id: "settings",
    group: "Settings",
    title: "Notifications",
    source: "preview",
    // A fresh in-memory store per mount: changes here are not saved.
    mount: (container) =>
      mountNotificationSettingsView(container, createPreferencesStore(createInMemoryStorageArea()))
  }
]);


/**
 * Loads the Station preview screens, if this build has them.
 *
 * @param {() => Promise<object>} [importer] - loads the module; tests pass a fake.
 * @returns {Promise<{status: "loaded"|"missing", screens: object[], error?: string}>}
 */
export async function loadStationPreviewScreens(importer = () => import("./station-preview-view.js")) {
  let mod;
  try {
    mod = await importer();
  } catch (err) {
    return { status: "missing", screens: [missingStationScreen()], error: String(err?.message || err) };
  }
  const list = mod && Array.isArray(mod.STATION_PREVIEW_SCREENS) ? mod.STATION_PREVIEW_SCREENS : null;
  const usable = list ? list.filter((s) => s && typeof s.id === "string" && typeof s.mount === "function") : [];
  if (usable.length === 0) {
    return { status: "missing", screens: [missingStationScreen()], error: "STATION_PREVIEW_SCREENS not exported" };
  }
  const data = typeof mod.sampleData === "function" ? () => mod.sampleData() : () => undefined;
  return {
    status: "loaded",
    screens: usable.map((s) => ({
      id: `station-${s.id}`,
      group: "Station",
      title: s.title || s.id,
      source: "sample",
      // A fresh copy of the sample data per mount, as the screens expect.
      mount: (container) => {
        const sample = data();
        return s.mount(container, sample === undefined ? {} : { data: sample });
      }
    }))
  };
}

function missingStationScreen() {
  return {
    id: "station-preview",
    group: "Station",
    title: "Link, evidence and approvals",
    source: "missing",
    mount: (container) => {
      container.replaceChildren(
        el("h1", "", "Station preview screens"),
        el(
          "p",
          "gap-note",
          "The Station link and radio, evidence trail and approval screens are not in this build yet. They appear here as soon as the build includes views/station-preview-view.js."
        )
      );
    }
  };
}

/**
 * All screens in navigation order: built-ins, with the Station screens
 * placed right after the Dashboard.
 */
export function orderScreens(builtIns, stationScreens) {
  const out = [];
  for (const screen of builtIns) {
    out.push(screen);
    if (screen.id === "dashboard") out.push(...stationScreens);
  }
  if (!builtIns.some((s) => s.id === "dashboard")) out.push(...stationScreens);
  return out;
}

/** The screen for a URL hash, or the first screen when the hash names none. */
export function screenForHash(screens, hash) {
  const id = String(hash || "").replace(/^#/, "");
  return screens.find((s) => s.id === id) || screens[0];
}

/**
 * Mounts the preview shell.
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {object[]} options.screens - from orderScreens().
 * @param {string} [options.hash] - initial URL hash.
 * @param {(id: string) => void} [options.onNavigate] - called with the new
 *   screen id after the user picks a screen, to update the URL.
 * @returns {{show: (id: string, opts?: {focus?: boolean}) => Promise<void>, current: () => string}}
 */
export function mountPreviewShell(container, { screens, hash = "", onNavigate = () => {} } = {}) {
  if (!screens || screens.length === 0) throw new Error("OceanMail preview: no screens");
  // #297: links of an earlier shell in this container do nothing.
  const isLive = claimContainer(container);

  const skip = el("a", "preview-skip", "Skip to screen");
  skip.setAttribute("href", "#preview-screen");
  skip.addEventListener("click", whileLive(isLive, (event) => {
    event.preventDefault?.();
    focusScreen();
  }));

  const intro = el("div", "notice notice-fixture");
  intro.setAttribute("role", "note");
  intro.append(
    el("span", "badge badge-fixture", "Preview"),
    el(
      "span",
      "",
      "Desktop preview. Each screen says where its data comes from; screens marked Sample data show invented values. Open real destinations from the left toolbar."
    )
  );

  const nav = el("nav", "preview-nav");
  nav.setAttribute("aria-label", "Preview screens");
  const links = new Map();
  for (const [group, items] of groupScreens(screens)) {
    const groupId = `preview-group-${slug(group)}`;
    const box = el("div", "preview-nav-group");
    const heading = el("h2", "preview-nav-heading", group);
    heading.id = groupId;
    const list = el("ul", "preview-nav-list");
    list.setAttribute("aria-labelledby", groupId);
    for (const screen of items) {
      const link = el("a", "preview-nav-link", screen.title);
      link.setAttribute("href", `#${screen.id}`);
      if (screen.source === "missing") link.setAttribute("aria-describedby", "preview-missing-note");
      link.addEventListener("click", whileLive(isLive, (event) => {
        event.preventDefault?.();
        show(screen.id, { focus: true, fromUser: true });
      }));
      links.set(screen.id, link);
      const item = el("li", "");
      item.appendChild(link);
      list.appendChild(item);
    }
    box.append(heading, list);
    nav.appendChild(box);
  }
  if (screens.some((s) => s.source === "missing")) {
    const note = el("p", "visually-hidden", "Not in this build yet.");
    note.id = "preview-missing-note";
    nav.appendChild(note);
  }

  // Screens without their own h1 (the Station preview screens start at h2)
  // get the screen title as the page heading, so every screen has one.
  const title = el("h1", "preview-screen-title");
  title.setAttribute("tabindex", "-1");
  const meta = el("p", "preview-screen-meta");
  const region = el("section", "preview-screen");
  region.id = "preview-screen";
  region.setAttribute("tabindex", "-1");
  const body = el("div", "preview-screen-body");
  region.append(title, meta, body);

  container.replaceChildren(skip, intro, nav, region);

  let currentId = null;
  let generation = 0;

  async function show(id, { focus = false, fromUser = false } = {}) {
    const screen = screenForHash(screens, id);
    const mine = ++generation;
    currentId = screen.id;
    for (const [linkId, link] of links) {
      if (linkId === screen.id) link.setAttribute("aria-current", "page");
      else link.removeAttribute?.("aria-current");
    }
    region.setAttribute("aria-label", screen.title);
    title.textContent = screen.title;
    title.hidden = true;
    const source = SOURCES[screen.source] || SOURCES.static;
    meta.replaceChildren(el("span", `badge badge-${source.kind}`, source.label), el("span", "", ` ${source.text}`));

    // Each mount gets a fresh node, so a slower earlier mount that resolves
    // late writes into a detached node instead of over this one.
    const target = el("div", "preview-screen-content");
    body.replaceChildren(target);
    if (fromUser) onNavigate(screen.id);
    try {
      await screen.mount(target, {
        isCurrent: () => mine === generation,
        navigate: (next) => show(next, { focus: true, fromUser: true })
      });
    } catch (err) {
      if (mine !== generation) return;
      target.replaceChildren(
        el("h1", "", screen.title),
        el("p", "gap-note", `This screen could not be shown: ${String(err?.message || err)}`)
      );
    }
    if (mine !== generation) return;
    title.hidden = Boolean(ownHeading());
    if (focus) focusScreen();
  }

  function ownHeading() {
    return typeof body.querySelector === "function" ? body.querySelector("h1") : null;
  }

  function focusScreen() {
    const heading = ownHeading() || (title.hidden ? null : title);
    if (heading) {
      if (!heading.hasAttribute?.("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus?.();
    } else {
      region.focus?.();
    }
  }

  const ready = show(hash);
  return { show, current: () => currentId, ready };
}

function groupScreens(screens) {
  const groups = new Map();
  for (const screen of screens) {
    const group = screen.group || "Other";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(screen);
  }
  return groups;
}

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
