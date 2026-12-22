import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { openDatabase as openSqlite, type SqliteDatabase } from "./sqlite.js";
import { PostgresDatabase } from "./postgres.js";
import { migratePostgres } from "./postgres-migrations.js";
import type { Database } from "./index.js";
export const databaseType = "integrated" as "integrated" | "postgres";
export function openDatabase(path: string): SqliteDatabase;
export function openDatabase(path: string, url?: string): Database;
export function openDatabase(path: string, url?: string): Database {
  if (!url) return openSqlite(path);
  // Source checkouts keep optional drivers in tools/. Image assembly replaces this
  // development entry point with the single, selected driver.
  const tools = createRequire(new URL("../../../../tools/database-postgres/package.json", import.meta.url));
  return new PostgresDatabase(url, { driverModule: pathToFileURL(tools.resolve("pg")).href });
}
export async function migrate(db: Database): Promise<void> {
  if (db.dialect === "postgres") await migratePostgres(db);
  else await db.migrate();
}
