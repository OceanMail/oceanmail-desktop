// DT-02: the persistent link status bar opens the Dashboard.
//
// The Dashboard is the section below the link panels on the Station page
// (#station-dashboard-section). From the Station page the bar moves focus to
// that section's heading. From any other OceanMail page it opens the Station
// space and asks that page, over a same-origin BroadcastChannel, to do the
// same. The request is a convenience, never a state change.
//
// Cold start (desktop #29): when the Station page is not loaded yet, nothing
// listens on the channel when the message is posted, so the message alone is
// lost. The bar therefore also leaves a short-lived pending request in
// same-origin storage before it opens the space, and the Station page takes
// that request once its Dashboard section has rendered. A request older than
// PENDING_MAX_AGE_MS is dropped, so a later, unrelated visit to Station opens
// at the top as usual.
//
// When Watch mode is on, the same section shows the Watch view instead. The
// bar does not change that preference; it goes to whatever the operator chose.

export const STATUS_BAR_CHANNEL = "oceanmail-status-bar";
export const OPEN_DASHBOARD = "open-dashboard";
export const PENDING_KEY = "oceanmail.statusBar.openDashboardAt";
export const PENDING_MAX_AGE_MS = 30000;

// Storage is a convenience too: a store that is missing or throws (for
// example storage turned off) only means the cold-start case opens at the top.
function setPending(store, at) {
  try { store?.setItem(PENDING_KEY, String(at)); } catch { /* best effort */ }
}
function clearPending(store) {
  try { store?.removeItem(PENDING_KEY); } catch { /* best effort */ }
}

/**
 * On the Station page, once the Dashboard section has rendered: takes a
 * pending request left by the bar on another page. The request is removed
 * whatever its age.
 * @param {Storage | null} store
 * @param {number} now - milliseconds, as Date.now()
 * @returns {boolean} true if a request younger than PENDING_MAX_AGE_MS was waiting
 */
export function takePendingOpenDashboard(store, now) {
  let raw = null;
  try { raw = store?.getItem(PENDING_KEY) ?? null; } catch { return false; }
  if (raw === null) return false;
  clearPending(store);
  const at = Number(raw);
  if (!Number.isFinite(at)) return false;
  const age = now - at;
  return age >= 0 && age <= PENDING_MAX_AGE_MS;
}

/**
 * Moves focus to the Dashboard section's heading on this page (in Watch mode,
 * Watch's hidden heading), or to the section itself, named, if it has none.
 * @param {Document} doc
 * @returns {boolean} true if the section was found
 */
export function focusDashboard(doc) {
  const section = doc.getElementById("station-dashboard-section");
  if (!section) return false;
  const heading = section.querySelector("h1, h2");
  const target = heading || section;
  // Without a heading the section itself takes focus; give it a name so a
  // screen reader announces where focus went (#354).
  if (!heading && !section.hasAttribute("aria-label")) section.setAttribute("aria-label", "Dashboard");
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  if (typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "start" });
  target.focus();
  return true;
}

/**
 * The element that has focus in the document `node` is in.
 * @param {Node} node
 * @returns {Element | null}
 */
export function focusedElement(node) {
  return (node.ownerDocument ?? globalThis.document)?.activeElement ?? null;
}

/**
 * Replaces a view's content, and keeps focus on its heading (#369). When
 * the status bar has put focus on the old content's first h1 or h2 (for
 * example the "Loading…" state's heading), the finished render would
 * remove that node and drop focus to the page. Then the new first h1 or h2
 * takes focus. A render whose heading did not have focus moves nothing.
 * Focus is read from the container's own document (#381), which is not the
 * global one when a view is mounted in another window or frame.
 * @param {Element} container
 * @param {Node[]} nodes - the new content
 */
export function replaceKeepingHeadingFocus(container, nodes) {
  const old = container.querySelector("h1, h2");
  const hadFocus = Boolean(old) && focusedElement(container) === old;
  container.replaceChildren(...nodes);
  if (!hadFocus) return;
  const heading = container.querySelector("h1, h2");
  // New content without a heading: focus is not moved, so the browser drops
  // it to the page. Every view that uses this renders a heading; nothing else
  // in the content is known to be a sensible place for focus.
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus();
}

/**
 * Handles activation of the status bar (click, Enter or Space on the button).
 * @param {object} opts
 * @param {string} opts.page - this page's ?page= value
 * @param {Document} opts.doc
 * @param {() => Promise<void>} opts.openStationSpace
 * @param {{ postMessage: Function } | null} opts.channel
 * @param {Storage | null} [opts.store] - same-origin storage for the cold-start request
 * @param {() => number} [opts.now]
 */
export async function openDashboard({ page, doc, openStationSpace, channel, store = null, now = Date.now }) {
  if (page === "station") {
    focusDashboard(doc);
    return;
  }
  // Left before the space opens, so a Station page that starts loading
  // during openStationSpace() already finds it.
  setPending(store, now());
  await openStationSpace();
  if (channel) channel.postMessage({ type: OPEN_DASHBOARD });
}

/**
 * On the Station page: focus the Dashboard when another page asks. Before
 * the Dashboard section has rendered (isReady() false) the message is left
 * alone: the pending request it came with is taken after the render
 * (takePendingOpenDashboard), so focus lands on the rendered heading.
 * @param {{ addEventListener: Function }} channel
 * @param {Document} doc
 * @param {{ store?: Storage | null, isReady?: () => boolean }} [opts]
 */
export function listenForOpenDashboard(channel, doc, { store = null, isReady = () => true } = {}) {
  channel.addEventListener("message", (event) => {
    if (!(event && event.data && event.data.type === OPEN_DASHBOARD)) return;
    if (!isReady()) return;
    clearPending(store);
    focusDashboard(doc);
  });
}
