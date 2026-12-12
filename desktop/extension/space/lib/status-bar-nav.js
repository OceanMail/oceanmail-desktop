// DT-02: the persistent link status bar opens the Dashboard.
//
// The Dashboard is the section below the link panels on the Station page
// (#station-dashboard-section). From the Station page the bar moves focus to
// that section's heading. From any other OceanMail page it opens the Station
// space and asks that page, over a same-origin BroadcastChannel, to do the
// same. If the Station page was not loaded yet, nothing is listening and it
// opens at the top: the request is a convenience, never a state change.
//
// When Watch mode is on, the same section shows the Watch view instead. The
// bar does not change that preference; it goes to whatever the operator chose.

export const STATUS_BAR_CHANNEL = "oceanmail-status-bar";
export const OPEN_DASHBOARD = "open-dashboard";

/**
 * Moves focus to the Dashboard section's heading on this page.
 * @param {Document} doc
 * @returns {boolean} true if the section was found
 */
export function focusDashboard(doc) {
  const section = doc.getElementById("station-dashboard-section");
  if (!section) return false;
  const target = section.querySelector("h1, h2") || section;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "start" });
  target.focus();
  return true;
}

/**
 * Handles activation of the status bar (click, Enter or Space on the button).
 * @param {object} opts
 * @param {string} opts.page - this page's ?page= value
 * @param {Document} opts.doc
 * @param {() => Promise<void>} opts.openStationSpace
 * @param {{ postMessage: Function } | null} opts.channel
 */
export async function openDashboard({ page, doc, openStationSpace, channel }) {
  if (page === "station") {
    focusDashboard(doc);
    return;
  }
  await openStationSpace();
  if (channel) channel.postMessage({ type: OPEN_DASHBOARD });
}

/**
 * On the Station page: focus the Dashboard when another page asks.
 * @param {{ addEventListener: Function }} channel
 * @param {Document} doc
 */
export function listenForOpenDashboard(channel, doc) {
  channel.addEventListener("message", (event) => {
    if (event && event.data && event.data.type === OPEN_DASHBOARD) focusDashboard(doc);
  });
}
