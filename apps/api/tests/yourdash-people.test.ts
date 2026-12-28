import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import { listYourDashPeople } from "../src/integrations/yourdash-people.js";

let db: Database;
beforeEach(async () => {
  db = openDatabase(":memory:");
  await migrate(db);
});
afterEach(async () => await db.close());

async function person(id: string, subject: string | null = `sub-${id}`, isTest = 0, deactivated: number | null = null) {
  await db
    .prepare(
      `INSERT INTO users (id, yourspace_subject, name, is_test, deactivated_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, 1)`,
    )
    .run(id, subject, id, isTest, deactivated);
}
async function team(id: string, pm: string, members: string[], isTest = 0) {
  await db
    .prepare(
      `INSERT INTO feature_teams (id, name, pm_id, is_test, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1)`,
    )
    .run(id, id, pm, isTest);
  for (const member of members) {
    await db
      .prepare("INSERT INTO feature_team_members (team_id, user_id, created_at) VALUES (?, ?, 1)")
      .run(id, member);
  }
}
async function guild(id: string, lead: string, members: string[], isTest = 0) {
  await db
    .prepare(
      `INSERT INTO guilds (id, name, lead_id, is_test, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1)`,
    )
    .run(id, id, lead, isTest);
  for (const member of members) {
    await db.prepare("INSERT INTO guild_members (guild_id, user_id, created_at) VALUES (?, ?, 1)").run(id, member);
  }
}

test("PM and guild lead see observed history only within currently managed groups", async () => {
  for (const id of ["viewer", "both", "outsider", "team-only", "guild-only"]) await person(id);
  await team("managed-team", "viewer", ["both", "team-only"]);
  await guild("managed-guild", "viewer", ["both", "guild-only"]);
  await team("other-team", "outsider", ["viewer", "both", "outsider"]);
  await guild("other-guild", "outsider", ["viewer", "both"]);
  const result = await listYourDashPeople(db, "sub-viewer");
  expect(result?.items.map((item) => item.subject)).toEqual([
    "sub-both",
    "sub-guild-only",
    "sub-team-only",
    "sub-viewer",
  ]);
  expect(result?.items[0]).toEqual({
    id: "both",
    subject: "sub-both",
    name: "both",
    wipLimit: null,
    membership: expect.objectContaining({ coverageFrom: expect.any(String), intervals: expect.any(Array) }),
    teams: [{ id: "managed-team", name: "managed-team" }],
    guilds: [{ id: "managed-guild", name: "managed-guild" }],
  });
  expect(result?.items.at(-1)?.teams).toEqual([
    { id: "managed-team", name: "managed-team" },
    { id: "other-team", name: "other-team" },
  ]);
  expect(result?.items.at(-1)?.guilds).toEqual([
    { id: "managed-guild", name: "managed-guild" },
    { id: "other-guild", name: "other-guild" },
  ]);
  await db.prepare("UPDATE feature_teams SET pm_id = 'outsider' WHERE id = 'managed-team'").run();
  await db.prepare("DELETE FROM guild_members WHERE user_id = 'both'").run();
  expect((await listYourDashPeople(db, "sub-viewer"))?.items.map((item) => item.id)).toEqual([
    "both",
    "guild-only",
    "viewer",
  ]);
  const former = (await listYourDashPeople(db, "sub-viewer"))!.items.find((p) => p.id === "both")!;
  expect(former.membership!.intervals.every((i) => i.kind !== "guild" || i.until !== null)).toBe(true);
});

test("test, deactivated and unlinked people and test groups are excluded", async () => {
  await person("viewer");
  await person("test", "sub-test", 1);
  await person("inactive", "sub-inactive", 0, 10);
  await person("unlinked", null);
  await person("empty", "");
  await person("hidden");
  await team("team", "viewer", ["test", "inactive", "unlinked", "empty"]);
  await team("test-team", "viewer", ["viewer", "hidden"], 1);
  await guild("test-guild", "viewer", ["viewer", "hidden"], 1);
  expect(await listYourDashPeople(db, "sub-viewer")).toEqual({
    items: [
      {
        id: "viewer",
        subject: "sub-viewer",
        name: "viewer",
        wipLimit: null,
        membership: expect.objectContaining({ coverageFrom: expect.any(String), intervals: expect.any(Array) }),
        teams: [{ id: "team", name: "team" }],
        guilds: [],
      },
    ],
  });
  for (const subject of ["missing", "sub-test", "sub-inactive", ""]) {
    expect(await listYourDashPeople(db, subject)).toBeNull();
  }
});

test("superadmin role grants no additional directory scope", async () => {
  await person("viewer");
  await person("outsider");
  await db.prepare("UPDATE users SET role = 'superadmin', wip_limit = 4 WHERE id = 'viewer'").run();
  await team("team", "outsider", ["outsider"]);
  expect(await listYourDashPeople(db, "sub-viewer")).toEqual({
    items: [
      {
        id: "viewer",
        subject: "sub-viewer",
        name: "viewer",
        wipLimit: 4,
        membership: expect.objectContaining({ coverageFrom: expect.any(String), intervals: expect.any(Array) }),
        teams: [],
        guilds: [],
      },
    ],
  });
});

test("membership triggers observe direct writes and rollback without interpreting old created_at as join date", async () => {
  await person("viewer");
  await person("member");
  await team("observed", "viewer", ["member"]);
  const coverage = (
    (await db.prepare("SELECT started_at FROM membership_history_coverage WHERE id=1").get()) as { started_at: number }
  ).started_at;
  let events = (await db.prepare("SELECT * FROM membership_history WHERE user_id='member'").all()) as {
    event: string;
    at: number;
  }[];
  expect(events.map((e) => e.event)).toEqual(["join"]);
  expect(events[0]!.at).toBeGreaterThanOrEqual(coverage);
  expect(events[0]!.at).toBeGreaterThan(1);
  const rollback = new Error("rollback");
  await expect(
    db.transaction(async () => {
      await db.prepare("DELETE FROM feature_team_members WHERE user_id='member'").run();
      throw rollback;
    })(),
  ).rejects.toBe(rollback);
  expect((await db.prepare("SELECT event FROM membership_history WHERE user_id='member'").all()).length).toBe(1);
  await db.prepare("DELETE FROM feature_team_members WHERE user_id='member'").run();
  const former = (await listYourDashPeople(db, "sub-viewer"))!.items.find((p) => p.id === "member");
  expect(former!.teams).toEqual([]);
  expect(former!.membership!.intervals[0]!.until).not.toBeNull();
  await db.prepare("INSERT INTO feature_team_members(team_id,user_id,created_at) VALUES('observed','member',1)").run();
  events = (await db.prepare("SELECT * FROM membership_history WHERE user_id='member' ORDER BY id").all()) as {
    event: string;
    at: number;
  }[];
  expect(events.map((e) => e.event)).toEqual(["join", "leave", "join"]);
  await db.prepare("UPDATE feature_teams SET pm_id='member' WHERE id='observed'").run();
  expect((await listYourDashPeople(db, "sub-viewer"))!.items.map((p) => p.id)).toEqual(["viewer"]);
});
