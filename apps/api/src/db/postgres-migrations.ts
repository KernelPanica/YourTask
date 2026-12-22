import { appliedPrefix } from "@yourworkspace/postgres/migration-ledger";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PostgresDatabase } from "./postgres.js";

export const postgresMigrationsFolder = fileURLToPath(new URL("../../postgres", import.meta.url));
/** Serialize startup across processes; schema and checksummed ledger commit together. */
export async function migratePostgres(db: PostgresDatabase, folder = postgresMigrationsFolder) {
  const files = readdirSync(folder)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (!files.length) throw new Error("No PostgreSQL migrations found");
  const migrations = files.map((version) => {
    const sql = readFileSync(join(folder, version), "utf8");
    return { version, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
  if (db.inTransaction) throw new Error("PostgreSQL migrations require an independent startup transaction");
  await db.transaction(
    async () => {
      // Transaction-level advisory locks release even after process/network failure.
      await db.query("SELECT pg_advisory_xact_lock(1498696531, 1413567307)", [], { timeoutMs: 120000 });
      const target = (await db
        .prepare(
          `SELECT current_schema() AS name,
      EXISTS (SELECT 1 FROM pg_class WHERE relnamespace=current_schema()::regnamespace
              AND relname='yourtask_migrations' AND relkind='r') AS installed,
      EXISTS (SELECT 1 FROM pg_class WHERE relnamespace=current_schema()::regnamespace
              AND relkind IN ('r','p','v','m','S','f')) AS populated`,
        )
        .get()) as {
        name: string | null;
        installed: boolean;
        populated: boolean;
      };
      if (!target.name || target.name.startsWith("pg_") || target.name === "information_schema")
        throw new Error("PostgreSQL requires a writable application schema");
      if (!target.installed && target.populated)
        throw new Error("Refusing to initialize a nonempty foreign PostgreSQL schema");
      await db.query("SELECT set_config('search_path', quote_ident(current_schema()) || ',pg_catalog,public', true)");
      await db.exec(`CREATE TABLE IF NOT EXISTS yourtask_migrations (
      version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
      const applied = (await db
        .prepare("SELECT version, checksum FROM yourtask_migrations ORDER BY version")
        .all()) as {
        version: string;
        checksum: string;
      }[];
      const count = appliedPrefix(migrations, applied);
      for (const migration of migrations.slice(count)) {
        await db.query(migration.sql, [], { timeoutMs: 120000 });
        await db
          .prepare("INSERT INTO yourtask_migrations (version,checksum) VALUES (?,?)")
          .run(migration.version, migration.checksum);
      }
    },
    { timeoutMs: 120_000 },
  )();
}
