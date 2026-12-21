# Desktop implementation evidence and work records

This directory contains **Desktop/Thunderbird implementation evidence**, active implementation trackers, compatibility proofs, correction records, tranche progress logs, and UI review material.

It is not a second product-design authority tree. Accepted Desktop product semantics and architecture remain under `../../docs/`, subject to organization-level authority in `OceanMail/oceanmail-project`.

## Index

Every note in this directory, with its status as the note itself states it. Status: **current** (describes today's implementation), **historical** (kept for provenance; reconcile against current notes before relying on it) or **reference** (not a spec).

### Current implementation references

Use these when a task depends on implementation-specific state or evidence:

- [`MAIL_MODEL_CORRECTION.md`](MAIL_MODEL_CORRECTION.md) (current): the account-scoped Mail model and the corrections that established it. Accepted decisions and current `../../docs/` design remain higher authority.
- [`STATION_API_CONTRACT_GAPS.md`](STATION_API_CONTRACT_GAPS.md) (current): active tracker for Station API capabilities and gaps Desktop runs into.
- [`THUNDERBIRD_BASELINE.md`](THUNDERBIRD_BASELINE.md) (current): the pinned Thunderbird baseline and integration evidence.
- [`STATION_COMPATIBILITY_PROOF.md`](STATION_COMPATIBILITY_PROOF.md) (current, with historical findings marked inline): compatibility evidence for Desktop and Station behaviour.
- [`EXPERIMENT_API_INVENTORY.md`](EXPERIMENT_API_INVENTORY.md) (current, status 2026-12-07): the Experiment APIs the extension declares, and the checklist for each ESR move.
- [`MACOS_DOCK_ICON.md`](MACOS_DOCK_ICON.md) (current, desktop #292): ways to show OceanMail's icon and name in the macOS Dock without editing Mozilla's files, with the CI trial and a recommendation.
- [`PHASE4J_AUTH_INTEGRATION.md`](PHASE4J_AUTH_INTEGRATION.md) (current): the opt-in laboratory Station client adapter (`createLabAuthClient`). It is not a production login mechanism.
- [`AVAILABLE_PLANNER_HARDENING.md`](AVAILABLE_PLANNER_HARDENING.md) (current): the client-side Available fixture planner's rules against the accepted Available logical contract. It covers client planning only, with no Station Available API.
- [`LIVE_ACCEPTANCE_EVIDENCE.md`](LIVE_ACCEPTANCE_EVIDENCE.md) (current): what is proved and what is still open for coexistence, cleanup, accessibility and the Dashboard/Watch render race (#14), with the live lab checks each area still needs.
- [`ROADMAP_RECOVERY_EVIDENCE.md`](ROADMAP_RECOVERY_EVIDENCE.md) (current): what #15 could recover for findings DT-02 and DT-09 to DT-13, which roadmap items are superseded, which sources are lost (DT-11, DT-12, appendix A3), and who owns the unfinished work.

### Historical work records

These files are retained for provenance and implementation history. They should not be read as current product state without reconciling them against later decisions/designs and the current implementation references above:

- [`TRANCHE2_PROGRESS.md`](TRANCHE2_PROGRESS.md) (historical): Tranche 2 save-state.
- [`TRANCHE3_PROGRESS.md`](TRANCHE3_PROGRESS.md) (historical, partially superseded): Tranche 3 save-state, partly replaced by the native-Thunderbird-shell correction and later Mail-model work.
- [`TRANCHE3_CORRECTION_NOTES.md`](TRANCHE3_CORRECTION_NOTES.md) (historical): running log of the native-Thunderbird-shell correction, superseded for current Mail-model state by `MAIL_MODEL_CORRECTION.md`.
- [`ui-review/README.md`](ui-review/README.md) (historical): live verification on 2026-09-10 against Thunderbird 140.14.0esr. It's evidence, not product authority.

### Design references

- [`design/README.md`](design/README.md) (reference, not a spec): the early dashboard mockup (`old-dashboard-mockup.png`) and the ideas worth borrowing from it. It predates current decisions.

## Maintenance rule

Progress and correction logs are allowed to remain as durable evidence after work lands, but they must be clearly marked historical/superseded when they cease to describe current state. Do not create an accumulating chain of parallel "current" correction notes. When later work replaces a record:

1. preserve the old file when its evidence/provenance remains useful;
2. mark its status explicitly;
3. point to the current successor document;
4. keep accepted product/design decisions in `../../docs/`, not in progress logs.

A historical record may contain statements that were true when written but are now stale. Preserve those statements as history rather than silently rewriting chronology; add status/supersession framing instead.
