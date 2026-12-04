import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import { listYourDashPeople } from "../src/integrations/yourdash-people.js";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db);
});
afterEach(() => db.close());

function person(id: string, subject: string | null = `sub-${id}`, isTest = 0, deactivated: number | null = null) {
  db.prepare(
    `INSERT INTO users (id, yourspace_subject, name, is_test, deactivated_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, 1)`,
  ).run(id, subject, id, isTest, deactivated);
}
function team(id: string, pm: string, members: string[], isTest = 0) {
  db.prepare(
    `INSERT INTO feature_teams (id, name, pm_id, is_test, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1)`,
  ).run(id, id, pm, isTest);
  for (const member of members) {
    db.prepare("INSERT INTO feature_team_members (team_id, user_id, created_at) VALUES (?, ?, 1)").run(id, member);
  }
}
function guild(id: string, lead: string, members: string[], isTest = 0) {
  db.prepare(
    `INSERT INTO guilds (id, name, lead_id, is_test, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1)`,
  ).run(id, id, lead, isTest);
  for (const member of members) {
    db.prepare("INSERT INTO guild_members (guild_id, user_id, created_at) VALUES (?, ?, 1)").run(id, member);
  }
}

test("PM and guild lead see only their current groups, while self includes own groups", () => {
  for (const id of ["viewer", "both", "outsider", "team-only", "guild-only"]) person(id);
  team("managed-team", "viewer", ["both", "team-only"]);
  guild("managed-guild", "viewer", ["both", "guild-only"]);
  team("other-team", "outsider", ["viewer", "both", "outsider"]);
  guild("other-guild", "outsider", ["viewer", "both"]);
  const result = listYourDashPeople(db, "sub-viewer");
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
  db.prepare("UPDATE feature_teams SET pm_id = 'outsider' WHERE id = 'managed-team'").run();
  db.prepare("DELETE FROM guild_members WHERE user_id = 'both'").run();
  expect(listYourDashPeople(db, "sub-viewer")?.items.map((item) => item.id)).toEqual(["guild-only", "viewer"]);
});

test("test, deactivated and unlinked people and test groups are excluded", () => {
  person("viewer");
  person("test", "sub-test", 1);
  person("inactive", "sub-inactive", 0, 10);
  person("unlinked", null);
  person("empty", "");
  person("hidden");
  team("team", "viewer", ["test", "inactive", "unlinked", "empty"]);
  team("test-team", "viewer", ["viewer", "hidden"], 1);
  guild("test-guild", "viewer", ["viewer", "hidden"], 1);
  expect(listYourDashPeople(db, "sub-viewer")).toEqual({
    items: [
      {
        id: "viewer",
        subject: "sub-viewer",
        name: "viewer",
        wipLimit: null,
        teams: [{ id: "team", name: "team" }],
        guilds: [],
      },
    ],
  });
  for (const subject of ["missing", "sub-test", "sub-inactive", ""]) {
    expect(listYourDashPeople(db, subject)).toBeNull();
  }
});

test("superadmin role grants no additional directory scope", () => {
  person("viewer");
  person("outsider");
  db.prepare("UPDATE users SET role = 'superadmin', wip_limit = 4 WHERE id = 'viewer'").run();
  team("team", "outsider", ["outsider"]);
  expect(listYourDashPeople(db, "sub-viewer")).toEqual({
    items: [
      {
        id: "viewer",
        subject: "sub-viewer",
        name: "viewer",
        wipLimit: 4,
        teams: [],
        guilds: [],
      },
    ],
  });
});
