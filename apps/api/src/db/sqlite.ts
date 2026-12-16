import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate as drizzleMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { fileURLToPath } from "node:url";
export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
export function openDatabase(path: string): BetterSqlite3.Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new BetterSqlite3(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  return db;
}

/**
 * Применяет только ещё не применённые миграции; повторный вызов ничего не меняет.
 * Внешние ключи на время миграций выключены (так SQLite разрешает пересобирать таблицы
 * без каскадных удалений), после — проверяется целостность всех ссылок.
 */
export function migrate(db: BetterSqlite3.Database): void {
  db.pragma("foreign_keys = OFF");
  try {
    drizzleMigrate(drizzle(db), { migrationsFolder });
    const violations = db.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) {
      throw new Error(`Migration left ${violations.length} broken foreign key reference(s)`);
    }
  } finally {
    db.pragma("foreign_keys = ON");
  }
}
