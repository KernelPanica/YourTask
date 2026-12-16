import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, test } from "vitest";
import { PostgresDatabase } from "../src/db/postgres.js";
import { migratePostgres } from "../src/db/postgres-migrations.js";
const url = process.env.TEST_POSTGRES_URL;
const loadDriver = () =>
  createRequire(new URL("../../../tools/database-postgres/package.json", import.meta.url)).resolve("pg");
test.skipIf(!url)("migration ledger upgrades atomically, is repeatable and rejects modified history", async () => {
  const schema = "migration_" + randomUUID().replaceAll("-", ""),
    admin = new PostgresDatabase(url!, { driverModule: loadDriver() });
  const folder = mkdtempSync(join(tmpdir(), "task-pg-migrations-"));
  admin.exec(`CREATE SCHEMA ${schema}`);
  const isolated = new URL(url!);
  isolated.searchParams.set("options", "-csearch_path=" + schema + ",public");
  const db = new PostgresDatabase(isolated.href, { driverModule: loadDriver() });
  try {
    writeFileSync(join(folder, "0000_start.sql"), "CREATE TABLE fixture (id text PRIMARY KEY, value text NOT NULL);");
    db.exec("CREATE TABLE unrelated(id integer)");
    expect(() => migratePostgres(db, folder)).toThrow(/nonempty foreign/);
    expect(db.prepare("SELECT to_regclass(?) AS ledger").get(schema + ".yourtask_migrations")).toEqual({
      ledger: null,
    });
    db.exec("DROP TABLE unrelated");
    migratePostgres(db, folder);
    migratePostgres(db, folder);
    db.prepare("INSERT INTO fixture VALUES (?,?)").run("persist", "before upgrade");
    writeFileSync(join(folder, "0001_upgrade.sql"), "ALTER TABLE fixture ADD COLUMN extra text DEFAULT 'upgraded';");
    migratePostgres(db, folder);
    expect(db.prepare("SELECT * FROM fixture").get()).toEqual({
      id: "persist",
      value: "before upgrade",
      extra: "upgraded",
    });
    expect(db.prepare("SELECT count(*) AS n FROM yourtask_migrations").get()).toEqual({ n: 2 });
    writeFileSync(
      join(folder, "0002_broken.sql"),
      "CREATE TABLE rolled_back(id text); SELECT missing_column FROM fixture;",
    );
    expect(() => migratePostgres(db, folder)).toThrow(/missing_column/);
    expect(db.prepare("SELECT to_regclass(?) AS name").get(schema + ".rolled_back")).toEqual({ name: null });
    expect(db.inTransaction).toBe(false);
    expect(db.prepare("SELECT count(*) AS n FROM yourtask_migrations").get()).toEqual({ n: 2 });
    rmSync(join(folder, "0002_broken.sql"));
    writeFileSync(join(folder, "0000_start.sql"), "SELECT 1;");
    expect(() => migratePostgres(db, folder)).toThrow(/history mismatch/);
    expect(db.prepare("SELECT count(*) AS n FROM fixture").get()).toEqual({ n: 1 });
  } finally {
    await db.close();
    admin.exec(`DROP SCHEMA ${schema} CASCADE`);
    await admin.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test.skipIf(!url)(
  "lost PostgreSQL transaction never resumes on a different connection, then standalone requests recover",
  async () => {
    const db = new PostgresDatabase(url!, { driverModule: loadDriver() }),
      killer = new PostgresDatabase(url!, { driverModule: loadDriver() });
    const table = "reconnect_" + randomUUID().replaceAll("-", "");
    db.exec(`CREATE TABLE ${table}(id text PRIMARY KEY)`);
    try {
      const pid = (db.prepare("SELECT pg_backend_pid() AS pid").get() as { pid: number }).pid;
      expect(() =>
        db.transaction(() => {
          db.prepare(`INSERT INTO ${table} VALUES (?)`).run("must roll back");
          killer.prepare("SELECT pg_terminate_backend(?)").get(pid);
          db.prepare(`INSERT INTO ${table} VALUES (?)`).run("must never commit");
        })(),
      ).toThrow();
      expect(db.inTransaction).toBe(false);
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      db.transaction(() => {
        db.prepare(`INSERT INTO ${table} VALUES (?)`).run("outer");
        expect(() =>
          db.transaction(() => {
            db.prepare(`INSERT INTO ${table} VALUES (?)`).run("nested");
            throw Error("abort nested");
          })(),
        ).toThrow("abort nested");
      })();
      expect(db.prepare(`SELECT id FROM ${table}`).all()).toEqual([{ id: "outer" }]);
    } finally {
      killer.exec(`DROP TABLE ${table}`);
      await db.close();
      await killer.close();
    }
  },
);
