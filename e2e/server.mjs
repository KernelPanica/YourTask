// Запускает собранный YourTask на чистой базе для e2e: профиль development,
// заглушка YourSpace и тестовые данные — как у нового разработчика.
import { rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dataDir = process.env.YOURTASK_E2E_DATA_DIR ?? resolve(root, "test-results", "e2e-data");
// A caller-provided directory must be fresh. Only reset the runner's original scratch path.
if (!process.env.YOURTASK_E2E_DATA_DIR) rmSync(dataDir, { recursive: true, force: true });
const port = process.env.YOURTASK_E2E_PORT ?? "3100";

// The acceptance server must never inherit live services, credentials or delivery targets.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("YOURTASK_") || name.startsWith("YOURSPACE_")) delete process.env[name];
}
process.env.NODE_ENV = "development";
process.env.YOURTASK_PROFILE = "development";
process.env.YOURTASK_DATABASE_PATH = resolve(dataDir, "yourtask.db");
process.env.YOURTASK_PUBLIC_URL = `http://127.0.0.1:${port}`;
process.env.YOURTASK_LOG_LEVEL = "warn";
process.env.HOST = "127.0.0.1";
process.env.PORT = port;

await import("../apps/api/dist/index.js");
