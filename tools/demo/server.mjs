// Демо YourTask: отдельная временная SQLite и локальные заглушки YourSpace и YourWiki.
// Запуск: npm run build && node tools/demo/server.mjs, затем node tools/demo/seed.mjs.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Reject an installation environment before touching any data or loading the API.
for (const [name, allowed] of Object.entries({
  NODE_ENV: ["development", "test"],
  YOURTASK_PROFILE: ["development"],
  YOURTASK_DATABASE_TYPE: ["integrated", "sqlite"],
  YOURTASK_SESSION_TYPE: ["integrated"],
  YOURTASK_CACHE_TYPE: ["integrated"],
  YOURTASK_DATABASE_URL: [],
  YOURTASK_DATABASE_URL_FILE: [],
  YOURTASK_DATABASE_PATH: [],
  YOURTASK_ATTACHMENTS_PATH: [],
  YOURTASK_SESSION_URL: [],
  YOURTASK_SESSION_URL_FILE: [],
})) {
  if (process.env[name] && !allowed.includes(process.env[name])) {
    throw new Error(`YourTask demo requires an isolated development environment. Unset ${name}.`);
  }
}
// Do not inherit real mail, storage, integrations or notification destinations.
for (const name of Object.keys(process.env)) {
  if (/^(YOURTASK|YOURSPACE|YOURWIKI|YOURDASH|YWS)_/.test(name)) delete process.env[name];
}
const dataDir = mkdtempSync(join(tmpdir(), "yourtask-demo-"));
process.once("exit", () => rmSync(dataDir, { recursive: true, force: true }));
process.env.NODE_ENV = "development";
process.env.YOURTASK_PROFILE = "development";
process.env.YOURTASK_DATABASE_TYPE = "integrated";
process.env.YOURTASK_DATABASE_PATH = join(dataDir, "yourtask.db");
process.env.YOURTASK_PUBLIC_URL = "http://localhost:3300";
process.env.YOURTASK_LOG_LEVEL = "warn";
// Переключатель сайтов: заглушка YourSpace показывает эти сайты (адреса — для примера).
process.env.YOURSPACE_YOURWIKI_URL = "http://localhost:3200/";
process.env.YOURSPACE_YOURDASH_URL = "http://localhost:3400/";
process.env.HOST = "127.0.0.1";
process.env.PORT = "3300";
await import("../../apps/api/dist/index.js");
