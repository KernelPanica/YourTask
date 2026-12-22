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
 return new PostgresDatabase(url);
}
export async function migrate(db:Database){ if(db.dialect!=="postgres") throw Error("PostgreSQL required"); await migratePostgres(db); }
`
    : `import { openDatabase as openSqlite } from "./sqlite.js";
import type {Database} from "./index.js";
export const databaseType = "integrated";
export async function migrate(db:Database){if(db.dialect!=="sqlite") throw Error("SQLite required"); await db.migrate();}
export function openDatabase(path: string, url?: string):Database {
 if (url) throw Error("This image contains the integrated database; select a PostgreSQL image");
 return openSqlite(path);
}
`;
await writeFile(join(root, "apps/api/src/db/installed-database.ts"), source);
const files = [
  "sdk-postgres-async-transport",
  "sdk-postgres-migration-ledger",
  ...(type === "postgres" ? ["sqlite"] : ["postgres", "postgres-migrations"]),
];
for (const name of files)
  for (const ext of ["js", "d.ts", "js.map", "d.ts.map"])
    await rm(join(root, "apps/api/dist/db", name + "." + ext), { force: true });
await writeFile(join(root, "installation-database.json"), JSON.stringify({ type }) + "\n");
