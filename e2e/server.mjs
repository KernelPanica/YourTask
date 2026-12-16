// Запускает собранный YourTask на чистой базе для e2e: профиль development,
// заглушка YourSpace и тестовые данные — как у нового разработчика.
import { rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dataDir = process.env.YOURTASK_E2E_DATA_DIR ?? resolve(root, "test-results", "e2e-data");
// A caller-provided directory must be fresh. Only reset the runner's original scratch path.
if (!process.env.YOURTASK_E2E_DATA_DIR) rmSync(dataDir, { recursive: true, force: true });
const port = process.env.YOURTASK_E2E_PORT ?? "3100";
const tourEnabled = process.env.YOURTASK_E2E_ONBOARDING === "1";

// The acceptance server must never inherit live services, credentials or delivery targets.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("YOURTASK_") || name.startsWith("YOURSPACE_")) delete process.env[name];
}
process.env.NODE_ENV = "development";
// Match the synthetic regulation URL used by the process-hints acceptance test.
process.env.YOURSPACE_YOURWIKI_URL = "https://wiki.example.test/";
process.env.YOURTASK_PROFILE = "development";
process.env.YOURTASK_DATABASE_PATH = resolve(dataDir, "yourtask.db");
process.env.YOURTASK_PUBLIC_URL = `http://127.0.0.1:${port}`;
process.env.YOURTASK_LOG_LEVEL = "warn";
process.env.HOST = "127.0.0.1";
process.env.PORT = port;

const { createApp } = await import("../apps/api/dist/app.js");
const { loadConfig } = await import("../apps/api/dist/config.js");
const app = await createApp({ config: loadConfig() });
// Established acceptance fixtures represent returning users. Dedicated tour runs opt in.
if (!tourEnabled) {
  app.db
    .prepare(
      "INSERT INTO user_onboarding (user_id, visited_at) SELECT id, 0 FROM users WHERE 1=1 ON CONFLICT (user_id) DO NOTHING",
    )
    .run();
}
await app.listen({ host: "127.0.0.1", port: Number(port) });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}
