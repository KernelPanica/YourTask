import { afterEach, beforeEach, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { readYourDashWorkload } from "../src/integrations/yourdash-workload.js";
import { insertLoadTickets } from "./load-tickets.js";
let app: FastifyInstance, admin: Client, anna: Client, viewer: typeof users.$inferSelect, annaId: string, benId: string;
beforeEach(async () => {
  app = await createTestApp({
    workloadCapacity: { fields: { startMinute: "start_minutes", endMinute: "end_minutes", substitute: "backup" } },
  });
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
  const ben = (await signIn(app, { login: "ben" })).user;
  const id = async (c: Client) => (await c.request("GET", "/api/v1/me")).json().user.id as string;
  annaId = await id(anna);
  benId = await id(ben);
  const adminId = await id(admin);
  await app.db.prepare("UPDATE users SET is_test=0 WHERE id IN (?,?,?)").run(adminId, annaId, benId);
  await app.db.prepare("UPDATE users SET wip_limit=2 WHERE id=?").run(annaId);
  viewer = (await orm(app.db).select().from(users).where(eq(users.id, adminId)).get())!;
  await send("POST", "/api/v1/feature-teams", {
    name: "Synthetic capacity team",
    pmId: adminId,
    memberIds: [annaId, benId],
  });
});
afterEach(async () => app?.close());
async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await admin.request(method, path, body, await csrf(admin));
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
}
async function create(title: string, typeId = "type-task", extra: Record<string, unknown> = {}) {
  const { startDate, endDate, people, values, ...rest } = extra;
  const absence = typeId === "type-absence";
  const item = await send<Ticket>("POST", "/api/v1/tickets", {
    spaceId: "space-production",
    title,
    typeId,
    ...rest,
    ...(absence ? { startDate, endDate, people, values } : {}),
  });
  return absence
    ? item
    : send<Ticket>("PATCH", `/api/v1/tickets/${item.key}`, {
        version: item.version,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        ...(people ? { people } : {}),
        ...(values ? { values } : {}),
      });
}
const read = (q = "", actor = viewer) =>
  readYourDashWorkload(app.db, ticketService(app.db, "AOS"), actor, { q, from: "2027-01-01", to: "2027-01-31" });

test("refreshing the year-end calendar returns every page once, independent of an interrupted request", async () => {
  const service = ticketService(app.db, "AOS");
  const period = { from: "2026-12-22", to: "2027-01-19", q: "CalendarBatch" };
  await insertLoadTickets(app.db, "space-production", 1001, (i) => ({
    title: "CalendarBatch " + i,
    statusId: "status-story-backlog",
    fields: {},
    assignee: i % 2 ? annaId : benId,
  }));
  const first = await readYourDashWorkload(app.db, service, viewer, period);
  expect(new Set(first.items.map((row) => row.key)).size).toBe(1001);
  expect(first.items.filter((row) => row.assigneeIds.includes(annaId))).toHaveLength(501);
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(
    readYourDashWorkload(app.db, service, viewer, { ...period, signal: cancelled.signal }),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  const again = await readYourDashWorkload(app.db, service, viewer, period);
  expect(again.items).toEqual(first.items);
  expect(again).toMatchObject({ query: period.q, from: period.from, to: period.to });
}, 20_000);

test("workload follows the status policy after renames, including explicit overrides", async () => {
  const task = await create("Status load policy", "type-task", { people: { assigneeIds: [annaId] } });
  const current = async () => (await read(`key = ${task.key}`)).items[0]?.countsLoad;
  await app.db
    .prepare(
      "UPDATE scheme_statuses SET name='Исследование', category='in_progress', waiting=0, counts_load=0 WHERE id=?",
    )
    .run(task.statusId);
  expect(await current()).toBe(false);
  await app.db.prepare("UPDATE scheme_statuses SET name='To Research', counts_load=NULL WHERE id=?").run(task.statusId);
  expect(await current()).toBe(true);
  await app.db.prepare("UPDATE scheme_statuses SET waiting=1 WHERE id=?").run(task.statusId);
  expect(await current()).toBe(false);
  await app.db.prepare("UPDATE scheme_statuses SET counts_load=1 WHERE id=?").run(task.statusId);
  expect(await current()).toBe(true);
});

test("workload keeps typed norms, stable reviewer IDs and overlapping completed absences without private reasons", async () => {
  const task = await create("Shared assignment", "type-task", {
    startDate: "2027-01-02",
    endDate: "2027-01-05",
    people: { assigneeIds: [annaId, benId], reviewerIds: [benId] },
  });
  const absence = await create("Absence", "type-absence", {
    startDate: "2027-01-01",
    endDate: "2027-01-03",
    people: { assigneeIds: [annaId] },
    values: { absence_reason: "secret-never-export" },
  });
  await create("Absence", "type-absence", {
    startDate: "2027-01-03",
    endDate: "2027-01-06",
    people: { assigneeIds: [annaId] },
    values: { absence_reason: "second-private" },
  });
  await send("POST", `/api/v1/tickets/${absence.key}/transition`, {
    version: absence.version,
    statusId: "status-absence-done",
    outcome: "done",
  });
  const result = await read(`key = ${task.key}`);
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.assigneeIds).toEqual(expect.arrayContaining([annaId, benId]));
  expect(result.items[0]?.reviewerIds).toEqual([benId]);
  expect(result.people.find((p) => p.id === annaId)?.concurrentNorm).toBe(2);
  expect(result.absences).toHaveLength(2);
  expect(result.absences.find((a) => a.key === absence.key)?.endDate).toBe("2027-01-03");
  expect(result.items[0]?.absenceRisk).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/secret-never-export|second-private|absence_reason/);
  const moved = await send<Ticket>("PATCH", `/api/v1/tickets/${task.key}`, {
    version: task.version,
    people: { assigneeIds: [benId], reviewerIds: [] },
  });
  expect(moved.people.assignees.map((p) => p.id)).toEqual([benId]);
  expect((await read(`key = ${task.key}`)).items[0]?.absenceRisk).toBe(false);
});
test("an epic inherits a readable child risk even when the child lies outside the TQL selection", async () => {
  const epic = await create("Synthetic epic", "type-epic");
  await create("Outside filtered child", "type-task", {
    parentKey: epic.key,
    startDate: "2027-01-01",
    endDate: "2027-01-03",
    people: { assigneeIds: [annaId] },
  });
  await create("Absence", "type-absence", {
    startDate: "2027-01-02",
    endDate: "2027-01-02",
    people: { assigneeIds: [annaId] },
  });
  const result = await read(`key = ${epic.key}`);
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.absenceRisk).toBe(true);
});
test("hidden absence metadata stays hidden and invalid calendar periods do not become zero capacity", async () => {
  const task = await create("Readable assignment", "type-task", {
    startDate: "2027-01-01",
    endDate: "2027-01-03",
    people: { assigneeIds: [annaId] },
  });
  const leave = await create("Private leave", "type-absence", {
    startDate: "2027-01-01",
    endDate: "2027-01-03",
    people: { assigneeIds: [annaId] },
    values: { absence_reason: "private-hidden-reason" },
  });
  await send("PUT", `/api/v1/tickets/${leave.key}/visibility`, {
    version: leave.version,
    visibility: "hidden",
    allow: [],
  });
  const actor = (await orm(app.db).select().from(users).where(eq(users.id, annaId)).get())!;
  const result = await read(`key = ${task.key}`, actor);
  expect(JSON.stringify(result)).not.toContain(leave.key);
  expect(JSON.stringify(result)).not.toContain("private-hidden-reason");
  expect(result.absences).toEqual([]);
  await expect(
    readYourDashWorkload(app.db, ticketService(app.db, "AOS"), viewer, { q: "", from: "2027-02-30", to: "2027-03-03" }),
  ).rejects.toMatchObject({ code: "validation_failed" });
});
test("workload does not silently stop at a 100-ticket projection batch", async () => {
  for (let i = 0; i < 121; i++) await create(`Synthetic workload batch ${i}`);
  const result = await read();
  expect(result.items).toHaveLength(121);
  expect(new Set(result.items.map((t) => t.key)).size).toBe(121);
}, 20000);

test("explicit capacity metadata uses stable subjects and never exports absence reasons", async () => {
  const a = await create("Absence", "type-absence", {
    startDate: "2027-01-04",
    endDate: "2027-01-04",
    people: { assigneeIds: [annaId] },
  });
  const subject = (await read()).people.find((p) => p.id === annaId)!.subject;
  const calendar = { week: [[], [[540, 1020]], [[540, 1020]], [[540, 1020]], [[540, 1020]], [[540, 1020]], []] };
  const types = await send<{ items: { id: string; fieldIds: string[] }[] }>("GET", "/api/v1/ticket-types");
  const fields: string[] = [];
  for (const [key, kind] of [
    ["start_minutes", "number"],
    ["end_minutes", "number"],
    ["backup", "person"],
  ]) {
    const field = await send<{ id: string }>("POST", "/api/v1/fields", { key, name: key, kind, multiple: false });
    fields.push(field.id);
  }
  await send("PATCH", "/api/v1/ticket-types/type-absence", {
    fieldIds: [...types.items.find((t) => t.id === "type-absence")!.fieldIds, ...fields],
  });
  await send("PATCH", `/api/v1/tickets/${a.key}`, {
    version: a.version,
    values: { start_minutes: 0, end_minutes: 780, backup: benId, absence_reason: "secret" },
  });
  const saved = await send<Ticket>("GET", `/api/v1/tickets/${a.key}`);
  expect(saved.values).toMatchObject({ start_minutes: 0, end_minutes: 780, backup: benId });
  const rejected = await admin.request(
    "PATCH",
    `/api/v1/tickets/${a.key}`,
    { version: saved.version, values: { start_minutes: -1 } },
    await csrf(admin),
  );
  expect(rejected.statusCode).toBe(400);
  const inverted = await admin.request(
    "PATCH",
    `/api/v1/tickets/${a.key}`,
    { version: saved.version, values: { start_minutes: 900, end_minutes: 600 } },
    await csrf(admin),
  );
  expect(inverted.statusCode).toBe(400);
  const result = await readYourDashWorkload(app.db, ticketService(app.db, "AOS"), viewer, {
    q: "",
    from: "2027-01-01",
    to: "2027-01-31",
    workloadCapacity: {
      calendars: { [subject]: calendar },
      fields: { startMinute: "start_minutes", endMinute: "end_minutes", substitute: "backup" },
    },
  });
  expect(result.people.find((p) => p.id === annaId)?.workCalendar).toEqual(calendar);
  expect(result.absences.find((x) => x.key === a.key)).toMatchObject({
    startMinute: 0,
    endMinute: 780,
    substituteId: benId,
  });
  expect(JSON.stringify(result)).not.toContain("secret");
  await app.db
    .prepare("UPDATE tickets SET field_values=? WHERE key=?")
    .run(JSON.stringify({ start_minutes: 900, end_minutes: 600, backup: "not-visible" }), a.key);
  const invalid = await readYourDashWorkload(app.db, ticketService(app.db, "AOS"), viewer, {
    q: "",
    from: "2027-01-01",
    to: "2027-01-31",
    workloadCapacity: { fields: { startMinute: "start_minutes", endMinute: "end_minutes", substitute: "backup" } },
  });
  expect(invalid.limits).toContain("ABSENCE_CAPACITY_UNKNOWN");
  expect(invalid.absences.find((x) => x.key === a.key)?.substituteId).toBeUndefined();
  expect(invalid.absences.find((x) => x.key === a.key)?.startMinute).toBeUndefined();
});

test("ticket field schema preserves native zero, numeric text and arrays; empty text clears", async () => {
  const types = await send<{ items: { id: string; fieldIds: string[] }[] }>("GET", "/api/v1/ticket-types");
  const fields: string[] = [];
  for (const [key, kind, multiple] of [
    ["schema_zero", "number", false],
    ["schema_text", "text", false],
    ["schema_people", "person", true],
  ] as const)
    fields.push((await send<{ id: string }>("POST", "/api/v1/fields", { key, name: key, kind, multiple })).id);
  await send("PATCH", "/api/v1/ticket-types/type-task", {
    fieldIds: [...types.items.find((t) => t.id === "type-task")!.fieldIds, ...fields],
  });
  let t = await create("Native field schema");
  t = await send<Ticket>("PATCH", `/api/v1/tickets/${t.key}`, {
    version: t.version,
    values: { schema_zero: 0, schema_text: "00042", schema_people: [annaId, benId] },
  });
  expect(t.values).toMatchObject({ schema_zero: 0, schema_text: "00042", schema_people: [annaId, benId] });
  t = await send<Ticket>("PATCH", `/api/v1/tickets/${t.key}`, { version: t.version, values: { schema_text: "" } });
  expect(t.values.schema_text).toBeUndefined();
  expect(t.values.schema_zero).toBe(0);
  expect(t.values.schema_people).toEqual([annaId, benId]);
});

test("project workload uses effective managers and explicit personal roles without widening the ordinary roster", async () => {
  const db = app.db,
    service = ticketService(db, "AOS");
  const annaViewer = (await orm(db).select().from(users).where(eq(users.id, annaId)).get())!;
  const spaceId = "space-production";
  const request = () =>
    readYourDashWorkload(db, service, annaViewer, { q: "", spaceId, from: "2027-01-01", to: "2027-01-31" });
  await db.prepare("DELETE FROM access_grants").run();
  const issue = async (id: string, person: string, profile: string, space: string | null = spaceId) =>
    db
      .prepare(
        "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES(?,'person',?,?,?,1)",
      )
      .run(id, person, space, profile);
  await issue("reader", benId, "profile-reader");
  await issue("observer", benId, "profile-observer");
  await issue("manager", annaId, "profile-member");
  await issue("general", viewer.id, "profile-administrator", null);
  expect((await read("", annaViewer)).spaces).toHaveLength(0);
  await expect(request()).rejects.toMatchObject({ status: 403 });
  for (const role of ["profile-team-pm", "profile-guild-lead", "profile-space-admin"]) {
    await db.prepare("UPDATE access_grants SET profile_id=? WHERE id='manager'").run(role);
    expect((await read("", annaViewer)).people.map((p) => p.id)).not.toContain(benId);
    const data = await request();
    expect(data.spaceId).toBe(spaceId);
    expect(data.spaces.map((s) => s.id)).toEqual([spaceId]);
    expect(data.people.map((p) => p.id).sort()).toEqual([annaId, benId].sort());
    expect(data.people.find((p) => p.id === benId)).toMatchObject({ teams: [], guilds: [] });
    expect(data.people.find((p) => p.id === benId)).not.toHaveProperty("membership");
  }
  await db.prepare("UPDATE users SET deactivated_at=1 WHERE id=?").run(benId);
  expect((await request()).people.map((p) => p.id)).toEqual([annaId]);
  await db.prepare("UPDATE users SET deactivated_at=NULL WHERE id=?").run(benId);
  await db.prepare("UPDATE spaces SET access_policy='direct' WHERE id=?").run(spaceId);
  await expect(request()).rejects.toMatchObject({ status: 403 });
  await db.prepare("UPDATE access_grants SET issued_as='protected' WHERE id='manager'").run();
  expect((await request()).people.map((p) => p.id)).toEqual([annaId]);
  await db.prepare("UPDATE access_grants SET issued_as='protected' WHERE id='reader'").run();
  expect((await request()).people.map((p) => p.id).sort()).toEqual([annaId, benId].sort());
  await db.prepare("DELETE FROM access_grants WHERE id='manager'").run();
  await expect(request()).rejects.toMatchObject({ status: 403 });
});
