// Desktop #297: space.js mounts a view into the same container again when the
// user comes back to it. The first mount's nodes are gone from the page, but
// its handlers and closures still exist. claimContainer() marks a mount as
// the container's current one and returns a check that turns false once a
// newer mount claims the same container. A view's handlers call it first and
// do nothing when it is false, so a stale handler can neither redraw the new
// mount nor start a browser, Station or storage call.

const current = new WeakMap();

/** @returns {() => boolean} true while this mount is the container's newest. */
export function claimContainer(container) {
  const mount = {};
  current.set(container, mount);
  return () => current.get(container) === mount;
}

/** Wraps `handler` so it runs only while `isLive()` is true. */
export function whileLive(isLive, handler) {
  return (...args) => (isLive() ? handler(...args) : undefined);
}
