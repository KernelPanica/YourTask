import { randomUUID } from "node:crypto";
import { createFixtureSchema } from "./postgres-test-schema.js";
import { createApp, type CreateAppOptions } from "../src/app.js";
import { testConfig } from "../src/config.js";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";

/** Use the regular app database entry point, with one disposable schema per fixture. */
export async function createPostgresTestScope(url: string) {
  const schema = "fixture_" + randomUUID().replaceAll("-", "");
  const admin = new PostgresSliceDatabase(url);
  const destroy = async () => {
    try {
      await admin.exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    } finally {
      await admin.close();
    }
  };
  try {
    await createFixtureSchema(admin, schema);
    const selected = new URL(url);
    selected.searchParams.set("options", "-csearch_path=" + schema + ",public");
    return {
      databaseUrl: selected.href,
      close: destroy,
      createApp: (options: CreateAppOptions) =>
        createApp({
          ...options,
          config: {
            ...(options.config ?? testConfig()),
            ...(process.env.TEST_POSTGRES_LOG_LEVEL ? { logLevel: process.env.TEST_POSTGRES_LOG_LEVEL } : {}),
            databaseUrl: selected.href,
          },
        }),
    };
  } catch (error) {
    await destroy();
    throw error;
  }
}

/** A single-use fixture drops its schema when the application closes. */
export async function createPostgresTestApp(url: string, options: CreateAppOptions) {
  const scope = await createPostgresTestScope(url);
  try {
    const app = await scope.createApp(options);
    // Fastify runs onClose in reverse registration order. A hook registered
    // here could drop tables before the background jobs and pool have closed.
    const close = app.db.close.bind(app.db);
    let closing: Promise<void> | undefined;
    app.db.close = () => (closing ??= close().finally(scope.close));
    return app;
  } catch (error) {
    await scope.close();
    throw error;
  }
}
