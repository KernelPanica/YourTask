import { afterEach, beforeEach, test, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Database } from "../src/db/index.js";
import { createTestApp } from "./helpers.js";
import { listYourDashPeople } from "../src/integrations/yourdash-people.js";
let db: Database, app: FastifyInstance;
const at = (n: number) => Date.parse(`2026-01-${String(n).padStart(2, "0")}T00:00:00Z`);
beforeEach(async () => {
  app = await createTestApp({ seedTestData: false });
  db = app.db;
  await db.prepare("UPDATE membership_history_coverage SET started_at=? WHERE id=1").run(at(1));
  for (const [id, disabled] of [
    ["viewer", null],
    ["other", null],
    ["former", at(6)],
    ["late", at(25)],
    ["unknown", at(6)],
  ] as const)
    await db
      .prepare("INSERT INTO users(id,yourspace_subject,name,deactivated_at,created_at,updated_at) VALUES(?,?,?,?,0,0)")
      .run(id, "synthetic-" + id, id, disabled);
  await db
    .prepare(
      "INSERT INTO feature_teams(id,name,pm_id,created_at,updated_at) VALUES('group','Synthetic scope','viewer',0,0)",
    )
    .run();
  for (const [id, start, end] of [
    ["former", 2, 6],
    ["late", 20, 25],
  ] as const) {
    await db
      .prepare(
        "INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES('team','group',?,?,'join'),('team','group',?,?,'leave')",
      )
      .run(id, at(start), id, at(end));
  }
});
afterEach(async () => await app?.close());
test("inactive participant appears only in explicit bounded historical activity with observed overlap, and only allowed fields", async () => {
  for (const scope of ["current", "history"] as const)
    expect((await listYourDashPeople(db, "synthetic-viewer", scope))!.items.map((p) => p.id)).toEqual(["viewer"]);
  expect((await listYourDashPeople(db, "synthetic-viewer", "activity"))!.items.map((p) => p.id)).toEqual(["viewer"]);
  const result = await listYourDashPeople(db, "synthetic-viewer", "activity", { from: "2026-01-03", to: "2026-01-04" });
  expect(result!.items.map((p) => p.id).sort()).toEqual(["former", "viewer"]);
  expect(result!.items.find((p) => p.id === "former")).toMatchObject({
    active: false,
    deactivatedAt: "2026-01-06T00:00:00.000Z",
    teams: [],
    guilds: [],
    membership: {
      coverageFrom: "2026-01-01T00:00:00.000Z",
      intervals: [{ from: "2026-01-02T00:00:00.000Z", until: "2026-01-06T00:00:00.000Z" }],
    },
  });
  expect(Object.keys(result!.items.find((p) => p.id === "former")!).sort()).toEqual(
    ["active", "deactivatedAt", "guilds", "id", "membership", "name", "subject", "teams", "wipLimit"].sort(),
  );
  expect(
    (await listYourDashPeople(db, "synthetic-viewer", "activity", {
      from: "2026-01-06",
      to: "2026-01-07",
    }))!.items.some((p) => p.id === "former"),
  ).toBe(false);
  expect(
    (await listYourDashPeople(db, "synthetic-viewer", "activity", {
      from: "2025-12-01",
      to: "2025-12-10",
    }))!.items.some((p) => p.id === "former"),
  ).toBe(false);
});
test("inactive history never broadens manager scope and is removed after scope transfer; inactive viewer denied", async () => {
  const period = { from: "2026-01-03", to: "2026-01-04" };
  expect((await listYourDashPeople(db, "synthetic-other", "activity", period))!.items.map((p) => p.id)).toEqual([
    "other",
  ]);
  await db.prepare("UPDATE feature_teams SET pm_id='other' WHERE id='group'").run();
  expect((await listYourDashPeople(db, "synthetic-viewer", "activity", period))!.items.map((p) => p.id)).toEqual([
    "viewer",
  ]);
  expect(
    (await listYourDashPeople(db, "synthetic-other", "activity", period))!.items.some((p) => p.id === "former"),
  ).toBe(true);
  expect(await listYourDashPeople(db, "synthetic-former", "activity", period)).toBeNull();
  await expect(
    listYourDashPeople(db, "synthetic-viewer", "activity", { from: "2026-01-01", to: "2026-12-31" }),
  ).rejects.toMatchObject({ code: "validation_failed" });
});
test("current Core classification is attached to authorized historical inactive people, without adding them to current roster", async () => {
  await db
    .prepare(
      "INSERT INTO spaces(id,slug,name,created_at,updated_at) VALUES('chosen','chosen','Synthetic chosen space',0,0)",
    )
    .run();
  for (const id of ["viewer", "former"])
    await db
      .prepare(
        "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES(?,'person',?,'chosen','profile-member',0)",
      )
      .run("core-" + id, id);
  const period = { from: "2026-01-03", to: "2026-01-04" };
  const history = await listYourDashPeople(db, "synthetic-viewer", "activity", period, "chosen");
  expect(history!.items.find((p) => p.id === "former")).toMatchObject({
    active: false,
    coreMembership: { spaceId: "chosen", current: true },
  });
  for (const scope of ["current", "history"] as const)
    expect(
      (await listYourDashPeople(db, "synthetic-viewer", scope, period, "chosen"))!.items.some((p) => p.id === "former"),
    ).toBe(false);
  await db.prepare("DELETE FROM access_grants WHERE id='core-former'").run();
  expect(
    (await listYourDashPeople(db, "synthetic-viewer", "activity", period, "chosen"))!.items.find(
      (p) => p.id === "former",
    )?.coreMembership?.current,
  ).toBe(false);
  await db.prepare("DELETE FROM access_grants WHERE id='core-viewer'").run();
  expect(
    (await listYourDashPeople(db, "synthetic-viewer", "activity", period, "chosen"))!.items.every(
      (p) => !p.coreMembership,
    ),
  ).toBe(true);
});
