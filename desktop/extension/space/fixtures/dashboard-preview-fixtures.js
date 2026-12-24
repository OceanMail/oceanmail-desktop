// FIXTURE DATA: a sample-data preview of the Dashboard's "not reported"
// sections, shaped after the early OceanMail dashboard mockup
// (docs/design/old-dashboard-mockup.png).
//
// oceanmail-station does not report radio state, Grid state, budgets,
// regional data revisions, GPS position, Grid visibility or stations heard
// yet (see issue #46). Until it does, the Dashboard shows those sections as
// "Not reported". The user can switch on a preview that fills them from
// this module so the layout can be reviewed; every value drawn from here is
// marked as demo data in the view. Nothing here is ever mixed into
// buildDashboardModel(), which only describes real Station responses.

export const DASHBOARD_PREVIEW = Object.freeze({
  radio: Object.freeze({ state: "ok", label: "Listening", detail: "PACTOR (HF)" }),
  // Grid ruling (DT-25): the time form "last custody record HH:MMZ", never
  // "Healthy" or "last contact". 2026-12-13 06:12Z.
  grid: Object.freeze({ lastCustodyRecordUnix: 1_797_142_320 }),
  transfer: Object.freeze({
    // Q44 (#310): inbound and bytes moving, so it reads RECEIVING. The kind
    // is its own field and label (#332); the direction words never say it.
    direction: "incoming",
    stage: "moving",
    kind: "charts",
    item: "Pacific region charts",
    doneBytes: 1_500,
    totalBytes: 3_200,
    rateBytesPerSecond: 120,
    etaSeconds: 92,
    mode: "PACTOR 3"
  }),
  budgets: Object.freeze([
    Object.freeze({ label: "Send", used: 63_000, limit: 100_000 }),
    Object.freeze({ label: "Receive", used: 112_000, limit: 200_000 }),
    Object.freeze({ label: "Grid credits", used: null, limit: null, remainingText: "840 KB" })
  ]),
  regions: Object.freeze({
    updatedText: "2 h ago",
    rows: Object.freeze([
      Object.freeze({ name: "Alaska", revision: 393 }),
      Object.freeze({ name: "Pacific", revision: 388 }),
      Object.freeze({ name: "Atlantic", revision: 375 }),
      Object.freeze({ name: "Indian Ocean", revision: 361 })
    ])
  }),
  position: Object.freeze({
    latitudeText: "52°30.2′ N",
    longitudeText: "137°18.4′ W",
    speedKnots: 3.5,
    courseDegrees: 248,
    fixAgeSeconds: 4
  }),
  gridVisibility: Object.freeze({
    eagerRelays: 3,
    knownContacts: 12,
    reluctantRelays: 1,
    hopCount: 4
  }),
  stationsInRange: Object.freeze({ fresh: 8, aging: 3, stale: 1, none: 0 })
});
