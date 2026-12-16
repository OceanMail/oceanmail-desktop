# Available fixture-planner hardening

Status: **current**. The client-side Available fixture planner's rules against the accepted Available logical contract; client planning only, with no Station Available API.

This is client planning behavior only. It does not implement Station Available API work,
persist a plan, authorize a holder, reserve/debit credit, or retrieve content.
All rows, budgets and approval state remain visibly development fixtures.

Corrections against the accepted Available logical contract:

- `setOrder` accepts exactly one permutation of selected work. Duplicate IDs,
  missing/foreign IDs and non-arrays are rejected without partial mutation.
- Selected work includes attachment-only messages. Adding a body or attachment
  to an already-selected message retains its order; removing one component keeps
  the slot while another remains selected. Removing the last component removes
  the slot. Body checkbox state remains separate from selected-work ordering.
- Message hold clears body and attachment choices and removes that message from
  active planning totals/order. Held or ineligible messages cannot gain an
  attachment selection. Clearing/defer remains allowed. Resume never silently
  reselects cleared work; the recipient must select it again under current
  eligibility/budget checks.
- Move actions accept only an integer direction of -1 or +1. Invalid direction
  cannot corrupt the ordering.
- The attachment picker is disabled while its message is held, matching the
  model guard and avoiding an enabled control that can only fail.

The existing row order controls consume the same selected-work order, so
attachment-only selections can now be moved with the same controls. No new
transport priority, automatic Important ordering, RF precedence or account
authorization is introduced. The backend must independently validate all future
real requests; this model is not a security boundary.

STATIC / UNIT: regression coverage for malformed permutations, aliasing, hold
after attachment selection, ineligible/held attachment changes, clear/defer,
attachment-only membership/moves, partial-component removal, invalid direction
and per-instance isolation. A minimal-DOM view test executes the real Hold/Resume
handlers and checks picker disabled/deferred state. Full Node suite and existing
lint apply; the test double is not a live Thunderbird UI check.

STATIC / UNIT, two accounts and remount (#9): `available-view.test.js` mounts
the real view in the DOM double and checks the following:
- switching one container from one account to another shows only the second
  account's rows and an empty plan
- two accounts mounted side by side never share a selection
- a handler left on a replaced view changes nothing on the new view
- remounting an account starts a fresh in-memory plan
- an account with no fixture set of its own gets no other account's rows
- the view adds listeners only to controls it creates and renders through its
  own frame

These are not live Thunderbird checks.

LIVE / PRODUCT, recorded pass: a live planner pass is recorded for 2026-09-21
in the then-pinned Thunderbird 140.14.0esr at Desktop commit `486f06a`. It
covered Hold/Resume, attachment-only ordering, partial component removal and
the disabled attachment picker while held. Per #9, the Available view blob
from that pass is byte-identical to the one at public `main` `c56ea5e`; that
shows the code matches, not an independent look at the pass's screenshots. The pass is
fixture-planner evidence only. It is not backend retrieval, persistence,
authorization or accounting acceptance, and it says nothing about physical
radio or production use.

LIVE / PRODUCT, still open (lab items, #9):
- Two-account isolation in Thunderbird, including switching between the two
  accounts' Available pages and an unrelated account in the same profile.
- Remount and navigation (leaving and reopening Available, a second window)
  with no stale handlers or leaked state.
- A rerun of the recorded cases and the two items above on the current pinned
  Thunderbird (153 ESR) and a current commit, with a sanitized, durable
  summary of source, build and results. No workstation details or paths.

Real backend integration remains Desktop #8. The Project implementation-gates
document should record the same scope; that change belongs to the Project
repository.
