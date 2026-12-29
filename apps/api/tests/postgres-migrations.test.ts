import { verifyManagerUpgrade } from "./manager-upgrade-fixture.js";
import { verifyBoardReleaseUpgrade } from "./board-upgrade-fixture.js";
import { importLegacySpacePolicies } from "../src/access/upgrade.js";
import { createFixtureSchema } from "./postgres-test-schema.js";
import { copyFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, test } from "vitest";
import { PostgresDatabase } from "../src/db/postgres.js";
import { migratePostgres, postgresMigrationsFolder } from "../src/db/postgres-migrations.js";
const url = process.env.TEST_POSTGRES_URL;
const loadDriver = () =>
  createRequire(new URL("../../../tools/database-postgres/package.json", import.meta.url)).resolve("pg");
async function inMigrationSchema(run: (db: PostgresDatabase, folder: string, schema: string) => Promise<void>) {
  const schema = "migration_" + randomUUID().replaceAll("-", ""),
    admin = new PostgresDatabase(url!, { driverModule: loadDriver() });
  const folder = mkdtempSync(join(tmpdir(), "task-pg-migrations-"));
  await createFixtureSchema(admin, schema);
  const isolated = new URL(url!);
  isolated.searchParams.set("options", "-csearch_path=" + schema + ",public");
  const db = new PostgresDatabase(isolated.href, { driverModule: loadDriver() });
  try {
    await run(db, folder, schema);
  } finally {
    await db.close();
    await admin.exec(`DROP SCHEMA ${schema} CASCADE`);
    await admin.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

test.skipIf(!url)("upgrades the deployed board ledger without replaying column migrations", () =>
  inMigrationSchema(async (db, folder) => {
    for (const name of readdirSync(postgresMigrationsFolder).filter((f) => f.endsWith(".sql") && f < "0034_")) {
      copyFileSync(join(postgresMigrationsFolder, name), join(folder, name));
    }
    await migratePostgres(db, folder);
    await verifyBoardReleaseUpgrade(db);
  }),
);

test.skipIf(!url)("migration ledger upgrades atomically, is repeatable and rejects modified history", () =>
  inMigrationSchema(async (db, folder, schema) => {
    writeFileSync(join(folder, "0000_start.sql"), "CREATE TABLE fixture (id text PRIMARY KEY, value text NOT NULL);");
    await db.exec("CREATE TABLE unrelated(id integer)");
    await expect(async () => await migratePostgres(db, folder)).rejects.toThrow(/nonempty foreign/);
    expect(await db.prepare("SELECT to_regclass(?) AS ledger").get(schema + ".yourtask_migrations")).toEqual({
      ledger: null,
    });
    await db.exec("DROP TABLE unrelated");
    await migratePostgres(db, folder);
    await migratePostgres(db, folder);
    await db.prepare("INSERT INTO fixture VALUES (?,?)").run("persist", "before upgrade");
    writeFileSync(join(folder, "0001_upgrade.sql"), "ALTER TABLE fixture ADD COLUMN extra text DEFAULT 'upgraded';");
    await migratePostgres(db, folder);
    expect(await db.prepare("SELECT * FROM fixture").get()).toEqual({
      id: "persist",
      value: "before upgrade",
      extra: "upgraded",
    });
    expect(await db.prepare("SELECT count(*) AS n FROM yourtask_migrations").get()).toEqual({ n: 2 });
    writeFileSync(
      join(folder, "0002_broken.sql"),
      "CREATE TABLE rolled_back(id text); SELECT missing_column FROM fixture;",
    );
    await expect(migratePostgres(db, folder)).rejects.toMatchObject({ code: "42703" });
    expect(await db.prepare("SELECT to_regclass(?) AS name").get(schema + ".rolled_back")).toEqual({ name: null });
    expect(db.inTransaction).toBe(false);
    expect(await db.prepare("SELECT count(*) AS n FROM yourtask_migrations").get()).toEqual({ n: 2 });
    rmSync(join(folder, "0002_broken.sql"));
    writeFileSync(join(folder, "0000_start.sql"), "SELECT 1;");
    await expect(async () => await migratePostgres(db, folder)).rejects.toThrow(/history mismatch/);
    expect(await db.prepare("SELECT count(*) AS n FROM fixture").get()).toEqual({ n: 1 });
  }),
);

test.skipIf(!url)(
  "upgrading a populated notification feed preserves cursors, backfills gaps and advances on edits",
  () =>
    inMigrationSchema(async (db, folder) => {
      const next = "0010_notification_feed.sql";
      for (const migration of readdirSync(postgresMigrationsFolder).filter(
        (name) => name.endsWith(".sql") && name < next,
      )) {
        copyFileSync(join(postgresMigrationsFolder, migration), join(folder, migration));
      }
      await migratePostgres(db, folder);
      await db.exec(
        [
          "INSERT INTO users (id,name,created_at,updated_at) VALUES ('owner','Owner',1,1),('another','Another',1,1)",
          "INSERT INTO notifications (id,user_id,kind,payload,created_at) VALUES ('old','owner','comment','{}',1),('b','owner','comment','{}',2),('a','owner','comment','{}',2),('other','another','comment','{}',2)",
          "INSERT INTO notification_feed_state (notification_id,user_id,revision) VALUES ('old','owner',3)",
          "INSERT INTO notification_feed_counters (user_id,revision) VALUES ('owner',6)",
        ].join(";"),
      );
      copyFileSync(join(postgresMigrationsFolder, next), join(folder, next));
      await migratePostgres(db, folder);
      await migratePostgres(db, folder);
      expect(
        await db.prepare("SELECT notification_id,revision FROM notification_feed_state ORDER BY revision").all(),
      ).toEqual([
        { notification_id: "other", revision: 1 },
        { notification_id: "old", revision: 3 },
        { notification_id: "a", revision: 7 },
        { notification_id: "b", revision: 8 },
      ]);
      await db.prepare("UPDATE notifications SET read_at=3 WHERE id='old'").run();
      expect(
        await db.prepare("SELECT revision FROM notification_feed_state WHERE notification_id='old'").get(),
      ).toEqual({ revision: 9 });
    }),
);

test.skipIf(!url)(
  "lost PostgreSQL transaction never resumes on a different connection, then standalone requests recover",
  async () => {
    const db = new PostgresDatabase(url!, { driverModule: loadDriver() }),
      killer = new PostgresDatabase(url!, { driverModule: loadDriver() });
    const table = "reconnect_" + randomUUID().replaceAll("-", "");
    await db.exec(`CREATE TABLE ${table}(id text PRIMARY KEY)`);
    try {
      const pid = ((await db.prepare("SELECT pg_backend_pid() AS pid").get()) as { pid: number }).pid;
      await expect(
        async () =>
          await db.transaction(async () => {
            await db.prepare(`INSERT INTO ${table} VALUES (?)`).run("must roll back");
            await killer.prepare("SELECT pg_terminate_backend(?)").get(pid);
            await db.prepare(`INSERT INTO ${table} VALUES (?)`).run("must never commit");
          })(),
      ).rejects.toThrow();
      expect(db.inTransaction).toBe(false);
      expect(await db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      await db.transaction(async () => {
        await db.prepare(`INSERT INTO ${table} VALUES (?)`).run("outer");
        await expect(
          async () =>
            await db.transaction(async () => {
              await db.prepare(`INSERT INTO ${table} VALUES (?)`).run("nested");
              throw Error("abort nested");
            })(),
        ).rejects.toThrow("abort nested");
      })();
      expect(await db.prepare(`SELECT id FROM ${table}`).all()).toEqual([{ id: "outer" }]);
    } finally {
      await killer.exec(`DROP TABLE ${table}`);
      await db.close();
      await killer.close();
    }
  },
);

test.skipIf(!url)("old PostgreSQL manager grants are personal after upgrade, including manual revocation", () =>
  inMigrationSchema(async (db, folder) => {
    for (const migration of readdirSync(postgresMigrationsFolder).filter(
      (name) => name.endsWith(".sql") && name < "0008_role_directory.sql",
    )) {
      copyFileSync(join(postgresMigrationsFolder, migration), join(folder, migration));
    }
    await migratePostgres(db, folder);
    await verifyManagerUpgrade(db, async () => {
      await migratePostgres(db, postgresMigrationsFolder);
    });
  }),
);

test.skipIf(!url)("upgrading legacy integrations freezes key scopes and game-design designations once", () =>
  inMigrationSchema(async (db, folder) => {
    for (const migration of readdirSync(postgresMigrationsFolder).filter(
      (name) => name.endsWith(".sql") && name < "0016_",
    ))
      copyFileSync(join(postgresMigrationsFolder, migration), join(folder, migration));
    await migratePostgres(db, folder);
    await db.exec(`
      INSERT INTO users (id,name,email,role,created_at,updated_at)
        VALUES ('old','Old','old@example.invalid','superadmin',1,1);
      INSERT INTO guilds (id,name,key,created_at,updated_at) VALUES ('old-gd','Дизайн','GD',1,1);
      INSERT INTO product_api_keys (id,label,token_hash,audience,operations,owner_id,created_at,expires_at)
        VALUES ('legacy','fixture','fixture','yourtask','["tickets:read"]','old',1,9999999999999);
    `);
    const upgrade = async () => {
      await migratePostgres(db, postgresMigrationsFolder);
      await importLegacySpacePolicies(db, {
        YOURTASK_SUPERADMIN_SPACE_IDS: "space-direction",
        YOURTASK_PM_SPACE_IDS: "space-core",
      });
    };
    await upgrade();
    const operations = async () =>
      JSON.parse(
        (
          (await db.prepare("SELECT operations FROM product_api_keys WHERE id='legacy'").get()) as {
            operations: string;
          }
        ).operations,
      );
    const first = await operations();
    expect(first).toContain("space.space-production");
    expect(first).not.toContain("space.space-direction");
    expect(first).not.toContain("space.space-core");
    await db.exec(`
      UPDATE spaces SET access_policy='open' WHERE id='space-core';
      UPDATE guilds SET key=NULL WHERE id='old-gd';
      INSERT INTO guilds (id,name,key,created_at,updated_at) VALUES ('new-gd','ГД','GD',2,2);
    `);
    await upgrade();
    expect(await operations()).toEqual(first);
    expect(await db.prepare("SELECT id FROM guilds WHERE is_game_design=1").all()).toEqual([{ id: "old-gd" }]);
  }),
);

test.skipIf(!url)("search upgrade preserves old index keys and statistics for plain, accented and mixed text", () =>
  inMigrationSchema(async (db, folder) => {
    for (const name of readdirSync(postgresMigrationsFolder).filter(
      (n) => n.endsWith(".sql") && n < "0014_search_normalization.sql",
    )) {
      copyFileSync(join(postgresMigrationsFolder, name), join(folder, name));
    }
    await migratePostgres(db, folder);
    await db.exec("ALTER INDEX comments_substring_search ALTER COLUMN 1 SET STATISTICS 327");
    const samples = [
      null,
      "",
      "AOS-50000  Ёж №44\r\nСъёмка\t100%!",
      "КАМЕРА — звук и кадр",
      "Йога И\u0306",
      "Crème Brûlée",
      "Cafe\u0301",
      "Ꙗзык مَرْحَبًا 보드 📎",
      "a\u0301\u0308 В\u0300",
      ...Array.from({ length: 0x500 }, (_, i) => "Aa" + String.fromCharCode(i + 1) + "Бб"),
    ];
    const snapshot = async () => ({
      text: await db
        .prepare(
          "SELECT yourtask_search_text(value) AS normalized FROM jsonb_array_elements_text(?::jsonb) WITH ORDINALITY a(value, pos) ORDER BY pos",
        )
        .all(JSON.stringify(samples)),
      indexes: await db
        .prepare(
          `SELECT c.relname,c.relfilenode,coalesce(a.attstattarget,-1) AS target
         FROM pg_class c JOIN pg_attribute a ON c.oid=a.attrelid AND a.attnum=1
         WHERE c.oid IN ('tickets_substring_search'::regclass,'comments_substring_search'::regclass)
         ORDER BY c.relname`,
        )
        .all(),
    });
    const before = await snapshot();
    expect(before.indexes).toHaveLength(2);
    expect(before.text).toHaveLength(samples.length);
    await migratePostgres(db, postgresMigrationsFolder);
    await migratePostgres(db, postgresMigrationsFolder);
    expect(await snapshot()).toEqual(before);
  }),
);

test.skipIf(!url)("directory filters preserve existing scalar, array, null and absent values across upgrade", () =>
  inMigrationSchema(async (db, folder) => {
    for (const name of readdirSync(postgresMigrationsFolder).filter(
      (n) => n.endsWith(".sql") && n < "0013_directory_filter_index.sql",
    )) {
      copyFileSync(join(postgresMigrationsFolder, name), join(folder, name));
    }
    await migratePostgres(db, folder);
    const cases = [
      { team: "A", stream: ["X", "Y"] },
      { involvedTeams: ["A", "B"] },
      { team: "B", stream: [] },
      { team: null },
      {},
    ];
    for (const [index, fields] of cases.entries()) {
      await db
        .prepare(
          "INSERT INTO tickets(id,number,key,space_id,type_id,status_id,title,field_values,created_at,updated_at,status_changed_at) VALUES(?,?,?,'space-core','type-task','status-task-backlog','Index fixture',?,0,0,0)",
        )
        .run("test-" + index, index + 1, "PG-" + (index + 1), JSON.stringify(fields));
    }
    await migratePostgres(db, postgresMigrationsFolder);
    await migratePostgres(db, postgresMigrationsFolder);
    expect(
      await db
        .prepare(
          "SELECT count(*) AS n FROM pg_indexes WHERE schemaname=current_schema() AND indexname='tickets_directory_ids_idx'",
        )
        .get(),
    ).toEqual({ n: 1 });
    for (const field of ["team", "stream", "involvedTeams"]) {
      for (const value of ["A", "B", "Y", "missing"]) {
        const rows = (await db
          .prepare(
            `SELECT key,field_values,
            coalesce(field_values::jsonb -> ?::text,'null'::jsonb) ?| ARRAY[?,?]::text[] AS matched,
            coalesce(jsonb_exists_any(field_values::jsonb -> ?::text,ARRAY[?,?]::text[]),false) AS legacy
            FROM tickets WHERE id LIKE 'test-%' ORDER BY number`,
          )
          .all(field, value, "other", field, value, "other")) as {
          field_values: string;
          matched: boolean;
          legacy: boolean;
        }[];
        expect(rows.map((r) => JSON.parse(r.field_values))).toEqual(cases);
        expect(rows.map((r) => r.matched)).toEqual(rows.map((r) => r.legacy));
      }
    }
    expect(await db.prepare("SELECT ?||'?'||? AS label").get("A", "B")).toEqual({ label: "A?B" });
  }),
);
