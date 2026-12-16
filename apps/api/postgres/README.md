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
- The PostgreSQL flavor installs the pg driver and the synchronous repository adapter in the product image. Built-in and Redis sessions are independently selectable.

Set `YOURTASK_DATABASE_TYPE=postgres` in the Compose environment before building. Supply a connection with `YOURTASK_DATABASE_URL` or mount a secret at `YOURTASK_DATABASE_URL_FILE`. The app takes a migration lock and validates the ledger before accepting requests. An installation created with SQLite requires a separate data transfer to switch engines. The regular upgrade and recovery tests preserve the selected engine.

The Compose acceptance tests use PostgreSQL 16, an encrypted dump and real attachment bytes. For commands see `deploy/standalone/README.md` and `deploy/BACKUP.md`. The import CLI dry run and offline identity-link utility still depend on SQLite. The inventory includes intentional SQLite branches as well as ports that need regression coverage.

Development checks from the product root:

```sh
npm ci --prefix tools/database-postgres --omit=dev --ignore-scripts
sh tools/database-postgres/test.sh # disposable PostgreSQL + Redis, native dump/restore
node --import tsx apps/api/scripts/generate-postgres.ts
# Apply the baseline to a fresh disposable PostgreSQL database:
psql "$TEST_POSTGRES_URL" -v ON_ERROR_STOP=1 --single-transaction -f apps/api/postgres/0000_baseline.sql
psql "$TEST_POSTGRES_URL" -v ON_ERROR_STOP=1 --single-transaction -f apps/api/postgres/0001_ticket_search.sql
psql "$TEST_POSTGRES_URL" -v ON_ERROR_STOP=1 --single-transaction -f apps/api/postgres/0002_product_json.sql
TEST_POSTGRES_URL=postgres://... npm test --workspace @yourtask/api -- tests/postgres-dimensions.test.ts tests/postgres-app-probe.test.ts tests/postgres-product.test.ts
```

The generator applies canonical SQLite migrations to a temporary in-memory
schema at development time. It does not read user data. The baseline is a draft:
freeze published migration files and add subsequent migrations once PostgreSQL
support is released, rather than regenerating an already applied baseline.
