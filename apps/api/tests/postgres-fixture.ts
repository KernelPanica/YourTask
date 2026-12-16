import { randomUUID } from "node:crypto";
import { createApp, type CreateAppOptions } from "../src/app.js";
import { migrate, type Database } from "../src/db/index.js";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";
/** Each regression app gets a private native schema, preserving ordinary test isolation. */
export async function createPostgresTestApp(url: string, options: CreateAppOptions) {
  const schema = "fixture_" + randomUUID().replaceAll("-", "");
  const admin = new PostgresSliceDatabase(url);
  admin.exec(`CREATE SCHEMA ${schema}`);
  const selected = new URL(url);
  selected.searchParams.set("options", "-csearch_path=" + schema + ",public");
  const db = new PostgresSliceDatabase(selected.href);
  try {
    const app = await createApp({
      ...options,
      ...(process.env.TEST_POSTGRES_LOG_LEVEL && options.config
        ? { config: { ...options.config, logLevel: process.env.TEST_POSTGRES_LOG_LEVEL } }
        : {}),
      databaseProbe: { database: db as unknown as Database, migrate },
    });
    app.addHook("onClose", async () => {
      await db.close();
      admin.exec(`DROP SCHEMA ${schema} CASCADE`);
      await admin.close();
    });
    return app;
  } catch (error) {
    await db.close();
    admin.exec(`DROP SCHEMA ${schema} CASCADE`);
    await admin.close();
    throw error;
  }
}
