import { createTestApp } from "./helpers.js";
import { createPostgresTestScope } from "./postgres-fixture.js";
import { testConfig, type AppConfig } from "../src/config.js";

/** Own the database across application restarts; close all apps before disposing the scope. */
export async function createRestartableTestFixture() {
  const scope = process.env.TEST_POSTGRES_SUITE_URL
    ? await createPostgresTestScope(process.env.TEST_POSTGRES_SUITE_URL)
    : undefined;
  return {
    databaseUrl: scope?.databaseUrl,
    createApp: (config: Partial<AppConfig> = {}) =>
      scope ? scope.createApp({ webRoot: "/nonexistent", config: testConfig(config) }) : createTestApp(config),
    close: async () => {
      await scope?.close();
    },
  };
}
