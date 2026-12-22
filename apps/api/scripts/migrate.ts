import { loadConfig } from "../src/config.js";
import { migrate, openDatabase } from "../src/db/index.js";
import { seedTestData } from "../src/testing/seed.js";

/** npm run db:migrate — применяет миграции; npm run db:seed — ещё и тестовые данные (не в production). */
const config = loadConfig();
const seed = process.argv.includes("--seed");
if (seed && config.profile === "production") throw new Error("Test data cannot be seeded in production");
const db = openDatabase(config.databasePath, config.databaseUrl);
try {
  await migrate(db);
  console.log("Migrations applied to " + (db.dialect === "postgres" ? "PostgreSQL" : config.databasePath));
  if (seed) {
    await seedTestData(db);
    console.log("Test space and test users are in place");
  }
} finally {
  await db.close();
}
