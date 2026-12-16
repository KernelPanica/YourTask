import { openDatabase as openSqlite, migrate as migrateSqlite } from "./sqlite.js";
import { PostgresDatabase } from "./postgres.js";
import { migratePostgres } from "./postgres-migrations.js";
import { isPostgresDatabase } from "./capabilities.js";
import type { Database } from "./index.js";
export const databaseType = "integrated" as "integrated" | "postgres";
export function openDatabase(path: string, url?: string): Database {
  return url ? (new PostgresDatabase(url) as unknown as Database) : openSqlite(path);
}
export function migrate(db: Database): void {
  if (isPostgresDatabase(db)) migratePostgres(db as unknown as PostgresDatabase);
  else migrateSqlite(db);
}
