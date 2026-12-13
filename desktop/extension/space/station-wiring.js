// Station page: what happens when the pairing card hands over a device client
// (#92). Split out of space.js so the wiring can be tested without a page.
//
// The pairing card (views/station-pairing-view.js) calls `onClient` with the
// ADR-013 device client once this computer is paired or a saved pairing is
// restored, and with null when there is none. A different client means a
// different Station (or none), so the handler:
//
// 1. keeps the new client (`setClient`), which every later Station read uses;
// 2. refreshes the link status bar; that refresh handles its own failures,
//    so a rejection here is dropped;
// 3. clears the Station link panels, whose results belong to the old client;
// 4. re-renders the Dashboard section once (the Dashboard, or the Watch view
//    in Watch mode), but only if it has rendered before. Before that the page
//    bootstrap's own first render reads the new client, so a second render
//    here would only duplicate it. A failed re-render is logged with
//    console.error, never left as an unhandled rejection.
//
// The same client handed over again changes nothing.

export function createStationClientHandler({
  getClient,
  setClient,
  refreshStatusPill,
  resetLinkPanels,
  sectionRendered,
  renderSection,
  logError = (...args) => console.error(...args)
}) {
  return function onClient(client) {
    if (client === getClient()) return;
    setClient(client);
    refreshStatusPill().catch(() => {});
    // Results shown so far belong to the previous Station (or to none).
    resetLinkPanels();
    if (sectionRendered()) {
      renderSection().catch((err) => {
        logError("[OceanMail] re-render after pairing change failed:", err);
      });
    }
  };
}
