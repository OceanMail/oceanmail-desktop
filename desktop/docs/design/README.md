# Design references

## `old-dashboard-mockup.png`: early OceanMail dashboard mockup

An old concept mockup from the project lead. It is a **design reference,
not a spec**: it predates current decisions (for example the native
Thunderbird shell in Decision 0007 and the Emergency workflow rules), its
names, addresses, positions and numbers are made up, and nothing in it is
an accepted requirement. Use it for look and ideas.

Ideas worth borrowing:

- A persistent bottom status bar: Internet, Radio, Grid, TX and RX rate,
  send and receive budgets, Grid credits.
- Dashboard tiles: Grid, Radio and Internet status; active transfer with
  progress, rate and ETA; today's budgets as meters; regional data
  revisions; GPS position; Grid visibility (relays, known contacts, hops);
  stations in range bucketed by freshness (fresh under 10 min, aging 10 to
  60 min, stale over 60 min, no confidence).
- Available Mail with a download-cost estimate against the remaining
  receive budget before downloading.
- Outgoing queue with priority, status, ETA and reorder controls.
- A clear "ALL OMAIL IS PUBLIC RADIO TRAFFIC" banner on messages and in
  chat.
- Contacts with last-heard age and the same freshness colors.
- A Map / Grid view, labelled "communications visualization only, not for
  navigation".
- Station rules settings (relay behavior, gateway) with offline-editable
  notes.

Used so far: the Desktop Station dashboard layout (status tiles, budget
meters, stations-in-range freshness strip). Most tiles still show "not
reported" because the Station API does not expose that data yet; see the
linked issue for the list.
