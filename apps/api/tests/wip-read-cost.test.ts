import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { SqliteDatabase } from "../src/db/sqlite.js";
import { allLoads } from "../src/wip/loads.js";
let db: SqliteDatabase;
afterEach(async () => db?.close());

test("assignment-first WIP preserves role deduplication, exclusions and scoped team counts", async () => {
  db = new SqliteDatabase(":memory:");
  await db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT,email TEXT,deactivated_at INTEGER,wip_limit INTEGER,is_test INTEGER);
    CREATE TABLE wip_settings(id INTEGER,default_norm INTEGER);
    CREATE TABLE tickets(id TEXT PRIMARY KEY,status_id TEXT,type_id TEXT,field_values TEXT,
      deleted_at INTEGER,archived_at INTEGER,outcome TEXT,cancel_reason TEXT,is_test INTEGER,start_date TEXT,end_date TEXT);
    CREATE TABLE ticket_people(ticket_id TEXT,user_id TEXT,role TEXT);
    CREATE INDEX ticket_people_user_idx ON ticket_people(user_id,role);
    CREATE TABLE scheme_statuses(id TEXT PRIMARY KEY,name TEXT,category TEXT,waiting INTEGER);
    CREATE TABLE ticket_redirects(source_id TEXT);
    CREATE TABLE feature_teams(id TEXT PRIMARY KEY,name TEXT,pm_id TEXT);
    CREATE TABLE feature_team_members(team_id TEXT,user_id TEXT);
    CREATE TABLE guilds(id TEXT,lead_id TEXT);
    CREATE TABLE guild_members(guild_id TEXT,user_id TEXT);
    INSERT INTO users VALUES ('one','One','one@example.test',NULL,2,0),('two','Two','two@example.test',NULL,2,1);
    INSERT INTO wip_settings VALUES (1,3);
    INSERT INTO scheme_statuses VALUES ('active','Doing','in_progress',0),('waiting','Waiting','in_progress',1),
      ('done',' Done ','in_progress',0),('research',' TO RESEARCH ','in_progress',0),('queue','Queue','todo',0);
    INSERT INTO feature_teams VALUES ('team','Team','two');
  `);
  await db.exec(readFileSync(new URL("../drizzle/0071_status_load.sql", import.meta.url), "utf8"));
  await db.exec("UPDATE scheme_statuses SET name='New queue label' WHERE id='research'");
  for (let i = 0; i < 12; i++) {
    await db
      .prepare(`INSERT INTO tickets(id,status_id,type_id,field_values,is_test) VALUES (?,'active','type-task',?,0)`)
      .run(String(i), JSON.stringify(i === 1 ? {} : { team: i === 2 ? "unknown" : "team" }));
    await db
      .prepare(`INSERT INTO ticket_people VALUES (?,'one','assignee'),(?,'one','tester'),(?,'two','tester')`)
      .run(String(i), String(i), String(i));
  }
  for (const [id, sql] of [
    [3, "deleted_at=1"],
    [4, "archived_at=1"],
    [5, "outcome='cancelled'"],
    [6, "type_id='type-absence'"],
    [7, "status_id='waiting'"],
    [8, "status_id='done'"],
    [9, "status_id='research'"],
    [10, "is_test=1"],
  ] as const)
    await db.prepare(`UPDATE tickets SET ${sql} WHERE id=?`).run(String(id));
  await db.prepare("INSERT INTO ticket_redirects VALUES ('11')").run();
  const loads = await allLoads(db, false);
  expect(loads).toHaveLength(1);
  expect(loads[0]).toMatchObject({ person: { id: "one" }, load: 3, norm: 2, level: "over" });
  expect(loads[0]!.teams).toEqual(
    expect.arrayContaining([
      { id: "team", name: "Team", count: 1 },
      { id: "unknown", name: null, count: 1 },
      { id: null, name: null, count: 1 },
    ]),
  );
  expect(await allLoads(db, false, Date.now(), ["one", "one"])).toEqual(loads);
  expect(await allLoads(db, false, Date.now(), ["two"])).toEqual([]);
  expect(await allLoads(db, false, Date.now(), [])).toEqual([]);
  expect(await allLoads(db, false, Date.now(), Array(1001).fill("one"))).toEqual(loads);
  expect((await allLoads(db, true)).map((x) => x.load)).toEqual([4, 4]);
});

test("overload scans initialize state once, batch reads and reset stale edges only once", async () => {
  const { createTestApp, signIn } = await import("./helpers.js");
  const { scanOverload } = await import("../src/wip/notifications.js");
  const app = await createTestApp();
  try {
    await signIn(app, { login: "anna" });
    await app.db.prepare("UPDATE wip_settings SET digest_hour=8 WHERE id=1").run();
    const now = Date.UTC(2026, 11, 1, 13);
    await scanOverload(app.db, now);
    const states = (await app.db.prepare("SELECT user_id FROM overload_state").all()) as { user_id: string }[];
    expect(states.length).toBeGreaterThan(0);
    const prepare = app.db.prepare.bind(app.db);
    const queries: string[] = [];
    app.db.prepare = (sql) => {
      queries.push(sql);
      return prepare(sql);
    };
    await scanOverload(app.db, now + 60_000);
    expect(queries.filter((sql) => /SELECT .*FROM overload_state/.test(sql))).toHaveLength(1);
    expect(queries.filter((sql) => /(?:INSERT INTO|UPDATE) overload_state/.test(sql))).toEqual([]);
    await app.db
      .prepare("UPDATE overload_state SET overloaded=1,pending=1,entered_at=1 WHERE user_id=?")
      .run(states[0]!.user_id);
    queries.length = 0;
    await scanOverload(app.db, now + 120_000);
    expect(queries.filter((sql) => /(?:INSERT INTO|UPDATE) overload_state/.test(sql))).toHaveLength(1);
    expect(
      await app.db
        .prepare("SELECT overloaded,pending,entered_at FROM overload_state WHERE user_id=?")
        .get(states[0]!.user_id),
    ).toEqual({ overloaded: 0, pending: 0, entered_at: null });
    queries.length = 0;
    await scanOverload(app.db, now + 180_000);
    expect(queries.filter((sql) => /(?:INSERT INTO|UPDATE) overload_state/.test(sql))).toEqual([]);
  } finally {
    await app.close();
  }
});
