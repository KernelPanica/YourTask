import { fileURLToPath } from "node:url";
import type BetterSqlite3 from "better-sqlite3";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { BetterSQLiteSession } from "drizzle-orm/better-sqlite3/session";
import { BaseSQLiteDatabase, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import {
  type ExtractTablesWithRelations,
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
} from "drizzle-orm/relations";
import * as schema from "./schema.js";
export { openDatabase, migrate } from "./installed-database.js";
export type Database = BetterSqlite3.Database;
export type Orm = BetterSQLite3Database<typeof schema>;
// Both installed adapters expose synchronous prepared statements. Construct the
// session around that client so loading the ORM does not import a native driver.
const tables = extractTablesRelationalConfig<ExtractTablesWithRelations<typeof schema>>(
  schema,
  createTableRelationsHelpers,
);
const relations = { fullSchema: schema, schema: tables.tables, tableNamesMap: tables.tableNamesMap };
export function orm(db: Database): Orm {
  const dialect = new SQLiteSyncDialect();
  const session = new BetterSQLiteSession<typeof schema, typeof relations.schema>(db, dialect, relations);
  return new BaseSQLiteDatabase<"sync", BetterSqlite3.RunResult, typeof schema>("sync", dialect, session, relations);
}
export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
