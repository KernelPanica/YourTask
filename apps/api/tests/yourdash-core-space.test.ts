import { beforeEach, afterEach, test, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Database } from "../src/db/index.js";
import { createTestApp } from "./helpers.js";
import { coreSpaceMembership } from "../src/integrations/core-space-membership.js";
let db: Database, app: FastifyInstance;
beforeEach(async () => {
  app = await createTestApp({ seedTestData: false });
  db = app.db;
  for (const id of ["viewer", "member", "global", "group", "field", "outside"])
    await db.prepare("INSERT INTO users(id,name,created_at,updated_at) VALUES(?,?,0,0)").run(id, id);
  await db
    .prepare(
      "INSERT INTO spaces(id,slug,name,created_at,updated_at) VALUES('chosen','chosen','Synthetic chosen space',0,0)",
    )
    .run();
  for (const [id, subject, space, field] of [
    ["v", "viewer", "chosen", null],
    ["m", "member", "chosen", null],
    ["g", "global", null, null],
    ["f", "field", "chosen", "synthetic"],
  ] as const)
    await db
      .prepare(
        "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,field_key,field_value,profile_id,created_at) VALUES(?,'person',?,?,?,?, 'profile-member',0)",
      )
      .run(id, subject, space, field, field);
  await db.prepare("INSERT INTO feature_teams(id,name,created_at,updated_at) VALUES('team','Core',0,0)").run();
  await db.prepare("INSERT INTO feature_team_members(team_id,user_id,created_at) VALUES('team','group',0)").run();
  await db
    .prepare(
      "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES('team','team','team','chosen','profile-member',0)",
    )
    .run();
});
afterEach(async () => await app?.close());
test("configured authorized Core uses current explicit personal whole-space grants only, regardless of report date", async () => {
  const ids = ["member", "global", "group", "field", "outside"];
  const result = await coreSpaceMembership(db, "viewer", ids, "chosen");
  expect([...result.keys()]).toEqual(ids);
  expect(result.get("member")).toEqual({ spaceId: "chosen", spaceName: "Synthetic chosen space", current: true });
  for (const id of ids.slice(1)) expect(result.get(id)?.current).toBe(false);
  expect([...result.values()].every((m) => !("history" in m))).toBe(true);
  await db.prepare("DELETE FROM access_grants WHERE id='m'").run();
  expect((await coreSpaceMembership(db, "viewer", ids, "chosen")).get("member")?.current).toBe(false);
});
test("unconfigured, unavailable and protected space reveal neither its identity nor membership and never widen population", async () => {
  expect((await coreSpaceMembership(db, "viewer", ["member"])).size).toBe(0);
  expect((await coreSpaceMembership(db, "outside", ["member"], "chosen")).size).toBe(0);
  expect((await coreSpaceMembership(db, "viewer", ["member"], "missing")).size).toBe(0);
  expect([...(await coreSpaceMembership(db, "viewer", ["viewer"], "chosen")).keys()]).toEqual(["viewer"]);
});
