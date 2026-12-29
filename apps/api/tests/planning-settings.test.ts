import { expect, test } from "vitest";
import { createTestApp, csrf, signIn } from "./helpers.js";
import { calendarPeriods, planning, type Schedule } from "../src/integrations/planning-settings.js";
import { calendarCapacity } from "../src/integrations/workload-capacity.js";
import { listYourDashPeople } from "../src/integrations/yourdash-people.js";

const monday = { week: [[], [[540, 1020]], [], [], [], [], []] };
const tuesday = { week: [[], [], [[540, 1020]], [], [], [], []] };
const rules: Schedule[] = [
  { kind: "team", id: "a", from: "2027-01-01", calendar: monday },
  { kind: "team", id: "b", from: "2027-01-05", calendar: tuesday },
  { kind: "person", id: "p", from: "2027-01-11", calendar: { ...monday, exceptions: { "2027-01-11": [] } } },
];
test("calendar dates protect history, conflicting teams are not summed and personal holidays win", () => {
  const periods = calendarPeriods(rules, "p", ["a", "b"]);
  expect(periods.map((p) => p.source)).toEqual(["team", "conflict", "person"]);
  const hours = (from: string, to = from) => calendarCapacity(undefined, 8, "UTC", [], from, to, periods);
  expect(hours("2026-12-28")).toBeNull();
  expect(hours("2027-01-04")).toBe(8);
  expect(hours("2027-01-04", "2027-01-05")).toBeNull();
  expect(hours("2027-01-11")).toBe(0);
  expect(hours("2027-01-18")).toBe(8);
  expect(calendarPeriods([{ ...rules[0]!, id: "b" }, rules[0]!], "p", ["a", "b"])).toHaveLength(1);
});

test("admin policies round trip with distinct roles, validation, audit and revisions", async () => {
  const app = await createTestApp();
  try {
    const path = "/api/v1/admin/planning";
    const { user: admin } = await signIn(app, { login: "admin" }),
      { user: anna } = await signIn(app, { login: "anna" });
    const db = app.db;
    await db
      .prepare("INSERT INTO spaces(id,slug,name,created_at,updated_at) VALUES('slice-a','slice-a','Example',0,0)")
      .run();
    await db.prepare("INSERT INTO feature_teams(id,name,created_at,updated_at) VALUES('a','Planning A',0,0)").run();
    const updates = { revision: 0, slices: [{ spaceId: "slice-a", label: "Delivery" }], schedules: [rules[0]] };
    expect((await anna.request("GET", path)).statusCode).toBe(403);
    expect((await anna.request("PUT", path, updates, await csrf(anna))).statusCode).toBe(403);
    const save = (value: unknown) => admin.request("PUT", path, value, csrfValue);
    const csrfValue = await csrf(admin);
    expect((await save({ ...updates, schedules: [{ ...rules[0], calendar: { week: [] } }] })).statusCode).toBe(400);
    const result = await save(updates);
    expect(result.statusCode, result.body).toBe(200);
    expect((await save(updates)).statusCode).toBe(409);
    expect((await admin.request("GET", path)).json()).toMatchObject({ ...updates, revision: 1 });
    expect(await planning(db)).toMatchObject({ revision: 1 });
    expect(await db.prepare("SELECT id FROM security_events WHERE action='planning.settings'").all()).toHaveLength(1);
    await db.prepare("UPDATE users SET is_test=0 WHERE yourspace_subject='ys-test-anna'").run();
    const annaId = (await anna.request("GET", "/api/v1/me")).json().user.id;
    await db.prepare("UPDATE feature_teams SET pm_id=? WHERE id='a'").run(annaId);
    const roster = () => listYourDashPeople(db, "ys-test-anna", "current");
    expect(JSON.stringify(await roster())).not.toContain("Delivery");
    await db
      .prepare(
        "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES('direct-a','person',?,'slice-a','profile-reader',1)",
      )
      .run(annaId);
    expect((await roster())?.items.find((i) => i.id === annaId)?.spaceMemberships).toEqual([
      { spaceId: "slice-a", spaceName: "Delivery", current: true },
    ]);
  } finally {
    await app.close();
  }
});
