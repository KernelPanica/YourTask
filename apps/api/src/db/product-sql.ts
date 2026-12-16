import type { Database } from "./index.js";
import { isPostgresDatabase } from "./capabilities.js";

/** Repository-selected JSON primitives. No query rewriting occurs in the database client. */
export const jsonEach = (db: Database) => (isPostgresDatabase(db) ? "yourtask_json_each" : "json_each");
export const jsonExtract = (db: Database) => (isPostgresDatabase(db) ? "yourtask_json_value" : "json_extract");

/** Preserve SQLite insertion order where repositories historically used rowid. */
export const rowIdentity = (db: Database, prefix = "") => `${prefix}${isPostgresDatabase(db) ? "id" : "rowid"}`;
export const least = (db: Database) => (isPostgresDatabase(db) ? "least" : "min");
