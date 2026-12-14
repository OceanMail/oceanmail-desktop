# Roadmap and design-finding recovery, DT-02 and DT-09 to DT-13 (#15)

Status: **current**, evidence at main `166c7da` (2026-12-14). This note records
what Desktop #15 (reconciliation reference M-20 / DT-02; DT-09; DT-10; DT-11;
DT-12; DT-13) could recover. For each topic the issue names, it gives the status
against the accepted decisions, and it lists what could not be recovered. It is an
evidence record, not a completion claim. It authorizes nothing: no deployment,
no settings change, no archive deletion and no radio work.

## Which DT numbers

The DT numbers in #15 are **finding numbers from the reconciliation report**.
They belong to the same series as #10 (DT-01), #11 (DT-05), #12 (DT-06),
#13 (DT-07) and #14 (DT-04). They are **not** the Desktop interface task IDs
that use the same labels, which are a different list:

| Interface task (not a #15 finding) | Landed in |
|---|---|
| DT-02 status bar opens the Dashboard | #140 |
| DT-09 Sent reads "Queued at Station" | #137 |
| DT-10 transfer direction as arrow plus words | #143, #153 |
| DT-13 background work never steals focus | #142 |

The report's own text for findings DT-02 and DT-09 to DT-13 is not in this
repository, in `oceanmail-project`, or in any document either links to.
Appendix A3 is not there either. So the findings can't be matched to their
sources one to one by ID. This note does not invent their content. It checks
each **topic** the #15 body names instead (Starbuck's note on GitHub #15,
checked again here).

## Topics named in #15

| Topic | Status on main | Authority and evidence |
|---|---|---|
| Shell and navigation rail | **Superseded.** Thunderbird's native chrome is the shell, and there is no second OceanMail navigation rail and no OceanMail Space as the primary shell. The preview index (#139) is a page opened from the Station page. It is not a second shell. | [Decision 0007](../../docs/decisions/0007-native-thunderbird-shell.md) |
| Outbox | **Superseded.** There is no user-facing Outbox. Sent carries the Station's delivery status (#137, #192). Thunderbird's own Local Folders, with its Outbox, is hidden only in profiles that hold OceanMail accounts (`d342b26`, #196). | [Decision 0008](../../docs/decisions/0008-account-scoped-mail-views-and-native-iconography.md), [`MAIL_MODEL_CORRECTION.md`](MAIL_MODEL_CORRECTION.md) |
| Packaging and provenance | **Done for the current scope.** Thunderbird `153.9.0esr` is checksum-pinned (#186), and versions are consistency-tested (#183). The extension `updates.json` carries a SHA-256 (#188). The Thunderbird `update.xml` names Mozilla's signed MARs (#190, #194). Mozilla's files are untouched. | Project ADR-018, [`desktop/packaging/README.md`](../packaging/README.md) |
| Chrome polish | **Partly done, by decision.** Branding is in the theme, extension, launcher and installer. Window titles and menus keep Thunderbird's names because Mozilla's files stay untouched. Any further renaming needs a project decision. | Project ADR-018; "Known gaps" in [`desktop/packaging/README.md`](../packaging/README.md) |
| Scope authority | **Documented.** Program-level scope and authority are in `oceanmail-project`, under project ADR-001. Desktop [Decision 0001](../../docs/decisions/0001-documentation-and-repository-authority.md) is superseded for that role and kept as history. Desktop scope is [`docs/SCOPE.md`](../../docs/SCOPE.md). | Project ADR-001, Decision 0001 (superseded 2026-09-11) |
| Location semantics | **Documented at the architecture level, with no Desktop feature yet.** A Station's or vessel's position is not a person's shared location. Emergency OMail carries the best-known position with its source and freshness. User-facing location sharing is in scope as a separate behaviour. | [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) "Location privacy boundary", [`docs/design/emergency-behavior.md`](../../docs/design/emergency-behavior.md), [`docs/SCOPE.md`](../../docs/SCOPE.md) |

The superseded lines in [`docs/ROADMAP.md`](../../docs/ROADMAP.md) (the
top-level Space, the 0.1-derived shell, the Outbox and the far-left navigation)
are now marked *Superseded* there and point to Decisions 0007 and 0008. Their
text is kept as history.

## Source loss versus expiry

| Item | Kind | Why |
|---|---|---|
| Shell, rail, Outbox requirements | **Expired** | Overtaken by accepted Decisions 0007 and 0008, which name what they replace. |
| Decision 0001 as program authority | **Expired** | Replaced by project ADR-001 on 2026-09-11. |
| DT-11, DT-12 | **Source lost** | No document available to this repository states either finding. Nothing shows that they expired. |
| Appendix A3 | **Source lost** | It was never supplied with the report and is not linked from any document. |

## Unfinished work and who owns it

| Work | Owner | Bounded by |
|---|---|---|
| Rename window titles and menus beyond the current branding | A project decision first (`owner-question`), and then the Desktop ship | ADR-018 keeps Mozilla's files untouched, so this needs a decision before any task. |
| Desktop user-facing location sharing | No Desktop task yet. It waits on a Station and project design for consented, scoped, revocable and expiring sharing. | `docs/ARCHITECTURE.md` "Location privacy boundary" |
| DT-11, DT-12, appendix A3 | Whoever holds the original reconciliation report | GitHub #15 stays open for these three only. |

## Exclusions

- DT-11 and DT-12 are not described here, because no source states them.
- The content of appendix A3 is not reconstructed.
- The interface tasks DT-02, DT-09, DT-10 and DT-13 above are not evidence for
  the report findings with the same numbers.
