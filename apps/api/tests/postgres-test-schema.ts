import type { PostgresDatabase } from "../src/db/postgres.js";

/** Only for an isolated test database. pg_trgm is database-wide, so its operator
 * classes must survive cleanup of any one of the per-test schemas. */
export async function createFixtureSchema(admin: PostgresDatabase, schema: string) {
  if (!/^[a-z]+_[a-f0-9]{32}$/.test(schema)) throw new Error("Invalid test schema");
  await admin.transaction(async () => {
    await admin.exec("SELECT pg_advisory_xact_lock(1498696531, 1413567307)");
    await admin.exec("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public");
    await admin.exec("CREATE SCHEMA " + schema);
  })();
}
