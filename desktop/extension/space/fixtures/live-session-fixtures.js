// `session` of /api/v1/link as the Station writes it (station #810,
// docs/STATION_STATUS_API.md), for tests. Raw, before parseLinkSummary.

export function rawLiveSession(changes = {}) {
  return {
    state: "running",
    side: "placed",
    started_unix: 1_798_441_200,
    updated_unix: 1_798_441_325,
    phase: "items",
    receiving: { items: 2, wanted_bytes: 40_000, received_bytes: 10_000, elapsed_s: 100 },
    sending: {
      items: 1,
      wanted_bytes: 16_000,
      handed_to_modem_bytes: 16_000,
      peer_reported_bytes: 4_000,
      elapsed_s: 200
    },
    modem_backlog_bytes: 12_500,
    ...changes
  };
}
