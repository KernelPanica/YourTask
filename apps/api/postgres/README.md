# PostgreSQL migration progress

YourTask can be built with PostgreSQL or SQLite as its primary database. The selected engine is part of the image profile.

Verified on PostgreSQL 16:

- `0000_baseline.sql` creates the 87 current product tables, constraints, indexes and
  migration defaults in a single transaction. It uses native PostgreSQL JSON index expressions and deferrable foreign keys.
  `0001_ticket_search.sql` owns literal substring helpers and trigram indexes.
- `0002_product_json.sql` supplies explicitly selected PostgreSQL JSON primitives for
  scalar/array field values and ID lists; query rewriting remains forbidden in the client.
- The full-app product slice exercises ticket create/edit, stale-version conflicts,
  parent linking/closure/numbering, field and team/guild updates, comment create/list/search,
  TQL text/team/stream/number filters and sorting, board projections and hidden-ticket
  filtering for a non-admin. SQL aliases preserve camelCase names on PostgreSQL.
- Both integrated and Redis session repositories pass the product HTTP scenario,
  OIDC callback/logout, and revocation observed by a second app instance. Redis-mode
  sessions leave the PostgreSQL sessions table empty. The fixture uses a test-only
  installed-session-module selection, without modifying an installation build.
- The actual dimension repository and HTTP plugin execute create, update, read
  and delete against PostgreSQL. Reopening its connection preserves changes;
  duplicate-key transactions roll back and become the product's 409 conflict.
- The PostgreSQL flavor installs the pg driver and asynchronous repository adapter in the product image. Built-in and Redis sessions are independently selectable.

Set `YOURTASK_DATABASE_TYPE=postgres` in the Compose environment before building. Supply a connection with `YOURTASK_DATABASE_URL` or mount a secret at `YOURTASK_DATABASE_URL_FILE`. The app takes a migration lock and validates the ledger before accepting requests. An installation created with SQLite requires a separate data transfer to switch engines. The regular upgrade and recovery tests preserve the selected engine.

The Compose acceptance tests use PostgreSQL 16, an encrypted dump and real attachment bytes. For commands see `deploy/standalone/README.md` and `deploy/BACKUP.md`. The import CLI dry run and offline identity-link utility still depend on SQLite. The inventory includes intentional SQLite branches as well as ports that need regression coverage.

Development checks from the product root:

```sh
npm ci --prefix tools/database-postgres --omit=dev --ignore-scripts
sh tools/database-postgres/test.sh
node --import tsx apps/api/scripts/generate-postgres.ts
npm test --workspace @yourtask/api -- tests/domain-boundaries.test.ts
# Set TEST_POSTGRES_URL to a disposable database for PostgreSQL-specific tests.
npm test --workspace @yourtask/api -- tests/postgres-dimensions.test.ts tests/postgres-app-probe.test.ts tests/postgres-product.test.ts tests/postgres-migrations.test.ts
```

Set `TEST_POSTGRES_SUITE_URL` to a disposable PostgreSQL instance to run the shared
API fixtures against PostgreSQL. Without the variable, shared fixtures use SQLite.
PostgreSQL-specific tests use `TEST_POSTGRES_URL` and may be skipped when unset.
See [async storage](../../../docs/async-storage.md) for transaction boundaries and
runtime packaging checks.

Migrations `0008_role_directory.sql` through `0010_notification_feed.sql` extend
the ledger after the earlier product migrations. Apply migrations through the
startup migration runner in order. The generator uses a temporary in-memory
SQLite schema and does not read user data. Freeze applied migrations and add
subsequent files for schema changes.

## Directory filters on existing installations

Migration `0013_directory_filter_index.sql` adds a GIN expression index for
the team, involved teams and stream fields. It preserves the ticket payload.
It uses a regular index build inside the migration transaction. Allow for a
write pause and temporary disk usage on a large installation. Measure on a
restored copy before upgrading. No SQLite migration is needed for this index.
The old and new filter semantics, including missing and null values, are
compared in `tests/postgres-migrations.test.ts`.

## Text search and concurrent reads

Migration `0014_search_normalization.sql` keeps the keys in both substring
indexes. Plain ASCII and the listed Cyrillic characters take a short path.
Accents, combining marks and other Unicode text use the original normalizer.
The migration reapplies each expression's statistics target to refresh index
metadata on existing connections. A regular upgrade from before 0013 still
needs the write pause described above.

The board and TQL routes use the same two PostgreSQL scan slots. While waiting,
up to two board views or four searches for the same input can join a group.
After admission, every caller resolves their own permissions. Only identical
SQL with identical values, including the proven visibility scope, sort order,
page and Done cutoff, can share an in-flight lookup of IDs and counts. Each
viewer loads their own response. Complex access rules use independent scans.
The group closes to new callers before work starts. Transactions and SQLite
skip grouping.

For the default ordering, PostgreSQL can count matches over just the unique
ticket numbers and resolve text IDs after pagination. This keeps the window
small on broad searches. The optimization applies to pages of up to 200 rows.
Larger pages, including board views, read IDs directly to avoid one extra
index lookup per returned card. Explicit sort orders also use the direct path.

To reproduce the mixed run, use a disposable PostgreSQL instance and run from
`apps/api` with `TEST_POSTGRES_SUITE_URL` set to its connection URL.

```sh
YT30_LOAD=1 ../../node_modules/.bin/vitest run --maxWorkers=1 tests/tql-load.test.ts tests/boards-load.test.ts
```

The test uses 100,000 tickets and three waves of 40 requests by different
people. Each wave opens ten boards, runs ten searches, opens ten tickets and
creates ten children of one parent. Timings cover the in-process HTTP API.
Response counts and uniqueness are checked after timing. Use the same host
limits and a fresh fixture when comparing revisions.

## Parent suggestions

Short titles (up to three distinct search terms) use the existing
`tickets_substring_search` index from migration 0001. Each matching term
counts once per ticket. For longer input, the query normalizes the scoped
text once per row and keeps the best candidates. Both paths apply the
space, visibility, archive and deletion filters before the candidate limit.
The service still checks access and field visibility before showing results.

Run `tests/postgres-text-search.test.ts` for ranking and filtering,
`tests/parent-suggestions.test.ts` for the service, and
`tests/tql-load.test.ts` against a disposable PostgreSQL instance for the
100,000-ticket time limit. Do not warm the index or analyze the fixture by
hand before the timed test.
