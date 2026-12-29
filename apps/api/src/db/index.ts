import { fileURLToPath } from "node:url";
import { drizzle, type SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy";
import * as schema from "./schema.js";
import type { PostgresDatabase } from "./postgres.js";
import type { SqliteDatabase } from "./sqlite.js";

import { migrate as migrateStorage } from "./installed-database.js";
import { upgradeStoredColumns } from "../boards/zones.js";
export { openDatabase } from "./installed-database.js";
export async function migrate(db: Database) {
  await migrateStorage(db);
  await upgradeStoredColumns(db);
}
export type Database = SqliteDatabase | PostgresDatabase;

type Statements = Pick<SqliteRemoteDatabase<typeof schema>, "select" | "insert" | "update" | "delete">;
export interface Orm extends Statements {
  transaction<T>(callback: () => T | Promise<T>): Promise<T>;
}

/** Drizzle's async driver compiles the product's positional queries without loading SQLite in PG builds.
 * The connection owns transaction boundaries, including calls made through the query builder. */
export function orm(db: Database): Orm {
  const builder = drizzle(
    async (sql, params, method) => {
      const statement = db.prepare(sql);
      if (method === "run") {
        await statement.run(...params);
        return { rows: [] };
      }
      const raw = statement.raw();
      if (method === "get") return { rows: (await raw.get(...params)) as unknown[] };
      return { rows: await raw.all(...params) };
    },
    { schema },
  );
  return {
    select: builder.select.bind(builder),
    insert: builder.insert.bind(builder),
    update: builder.update.bind(builder),
    delete: builder.delete.bind(builder),
    transaction: (callback) => db.transaction(callback)(),
  };
}

export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
