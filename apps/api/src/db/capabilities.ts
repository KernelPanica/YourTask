import type { Database } from "./index.js";
import type { PostgresDatabase } from "./postgres.js";
export function isPostgresDatabase(db: Database): db is PostgresDatabase {
  return db.dialect === "postgres";
}
