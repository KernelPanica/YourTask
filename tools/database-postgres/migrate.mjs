import { PostgresSliceDatabase } from "./client.mjs";
import { migratePostgres } from "../../apps/api/src/db/postgres-migrations.ts";
const db = new PostgresSliceDatabase(process.env.TEST_POSTGRES_URL);
try {
  await migratePostgres(db);
} finally {
  await db.close();
}
