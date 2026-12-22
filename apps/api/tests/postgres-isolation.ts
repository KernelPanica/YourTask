import { randomUUID } from "node:crypto";
import { createFixtureSchema } from "./postgres-test-schema.js";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";
import { migratePostgres } from "../src/db/postgres-migrations.js";

/** Never reuse public or another test's journal rows; cleanup drops only this random schema. */
export async function isolatedPostgres(url: string) {
  const schema = "journal_" + randomUUID().replaceAll("-", "");
  const admin = new PostgresSliceDatabase(url);
  try {
    await createFixtureSchema(admin, schema);
  } catch (error) {
    await admin.close();
    throw error;
  }
  const selected = new URL(url);
  selected.searchParams.set("options", "-csearch_path=" + schema + ",public");
  let db = new PostgresSliceDatabase(selected.href);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await db.close();
    } finally {
      try {
        await admin.exec(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await admin.close();
      }
    }
  };
  try {
    await migratePostgres(db);
    return {
      get db() {
        return db;
      },
      url: selected.href,
      async reopen() {
        if (closed) throw new Error("Cannot reopen a dropped fixture");
        await db.close();
        db = new PostgresSliceDatabase(selected.href);
        return db;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
