## Card order and workflow

New boards default to manual order. Existing boards and templates retain their configured sort.
In manual mode the middle of a card swaps two items in the same status, and its edges insert
before or after. The move menu also offers one-step changes. A different column changes the
source card's status through the existing workflow, with the same permissions and WIP checks.

`POST /api/v1/boards/:id/order` accepts `order` and optionally `expected`, an ordered
array of `{ key, version }` from the last read. A changed card version or stale sequence
returns a conflict. The browser refreshes the board without retrying the write. Only rank
rows that need different values are written. No ticket status is changed by this endpoint.

The board response marks status exclusions from the scheme's strict order and absence rules.
Entry requirements that depend on the full ticket are still checked on the actual move.

## Board selection

Board selection first matches access-aware IDs, counts old Done separately, and pages
fresh full-access tickets in TQL order. Only the displayed page (at most 1,000 IDs)
is hydrated. Overflow counts all remaining eligible cards; title-only cards never
consume slots or contribute to either board counter.

Whole-space view/visibility grants support SQL pagination through
`access/sql-read-scope.ts`. Its restriction predicate includes inherited restrictions,
rework features and allow-list exemptions. Scoped roles, queried field masks and
private absence reasons use the ACL evaluator in batches of 500 candidates. That
fallback still examines every narrow candidate to preserve exact counts, but retains
only the requested page's access decisions. It does not fetch complete ticket rows.

Lane and chip conditions compile into one SQL CASE projection over the displayed
page and reuse its access decisions. Every condition has its own queried-field set;
masks and absence-reason privacy still apply. The selected board page supplies
archive visibility, so filtering an explicitly archived board remains consistent.

`tests/boards-selection.test.ts` checks hydration bounds, filter statement counts,
overflow/Done totals, ACL fallback paging and SQL/evaluator visibility equivalence.
