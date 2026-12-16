import type { Database } from "./index.js";
/** Explicit engine marker for the PostgreSQL migration probe. Runtime selection remains gated. */
export function isPostgresDatabase(db: Database): boolean {
  return "dialect" in db && db.dialect === "postgres";
}
