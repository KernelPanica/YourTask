import { writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
const args = process.argv.slice(2);
const at = args.indexOf("--type");
const requested = at < 0 ? "integrated" : args[at + 1];
const type = requested === "sqlite" ? "integrated" : requested;
if (!["integrated", "postgres"].includes(type)) throw Error("Database type must be integrated, sqlite or postgres");
const rootAt = args.indexOf("--root");
const root = resolve(rootAt < 0 ? process.cwd() : args[rootAt + 1]);
const source =
  type === "postgres"
    ? `import { PostgresDatabase } from "./postgres.js";
import { migratePostgres } from "./postgres-migrations.js";
import type { Database } from "./index.js";
export const databaseType = "postgres";
export function openDatabase(_path: string, url?: string): Database {
 if (!url) throw Error("This image requires YOURTASK_DATABASE_TYPE=postgres and YOURTASK_DATABASE_URL");
 return new PostgresDatabase(url) as unknown as Database;
}
export function migrate(db: Database): void { migratePostgres(db as unknown as PostgresDatabase); }
`
    : `import { openDatabase as openSqlite, migrate } from "./sqlite.js";
export const databaseType = "integrated";
export { migrate };
export function openDatabase(path: string, url?: string) {
 if (url) throw Error("This image contains the integrated database; select a PostgreSQL image");
 return openSqlite(path);
}
`;
await writeFile(join(root, "apps/api/src/db/installed-database.ts"), source);
const files =
  type === "postgres"
    ? ["sqlite"]
    : ["postgres", "postgres-migrations", "sdk-postgres-transport", "sdk-postgres-migration-ledger"];
for (const name of files)
  for (const ext of ["js", "d.ts", "js.map", "d.ts.map"])
    await rm(join(root, "apps/api/dist/db", name + "." + ext), { force: true });
await writeFile(join(root, "installation-database.json"), JSON.stringify({ type }) + "\n");
