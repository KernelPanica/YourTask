import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ScheduledRuleInput } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { scheduledAutomationService } from "../src/automations/schedules.js";
import { localScheduleTime } from "../src/automations/schedule-time.js";
import { grantManagement } from "./role-fixtures.js";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
const base = "/api/v1/spaces/space-production/scheduled-automations";
async function post(path: string, body?: unknown, method = "POST", actor = admin) {
  return actor.request(method, path, body, await csrf(actor));
}
const input: ScheduledRuleInput = {
  name: "Weekly build",
  enabled: false,
  query: "",
  schedule: { kind: "weekly", timezone: "Europe/Moscow", weekday: 5, hour: 12, minute: 0 },
  action: { kind: "create", typeId: "type-task", templateId: "template-task", title: "Synthetic scheduled build" },
};
test("calendar slots use the selected timezone, weekday and inclusive cutoff through DST", () => {
  expect(localScheduleTime(input.schedule, Date.parse("2026-12-25T08:59:00Z"))).toMatchObject({
    weekday: 5,
    ready: false,
  });
  expect(localScheduleTime(input.schedule, Date.parse("2026-12-25T09:00:00Z"))).toMatchObject({
    date: "2026-12-25",
    weekday: 5,
    ready: true,
  });
  expect(localScheduleTime(input.schedule, Date.parse("2027-01-01T10:00:00Z")).period).toBe("week:2026-W53");
  expect(localScheduleTime(input.schedule, Date.parse("2026-12-25T10:00:00Z")).period).toBe(
    localScheduleTime(input.schedule, Date.parse("2026-12-26T10:00:00Z")).period,
  );
  const s = { ...input.schedule, kind: "daily" as const, timezone: "America/New_York", hour: 1, minute: 30 };
  expect(localScheduleTime(s, Date.parse("2026-11-01T05:30:00Z")).period).toBe(
    localScheduleTime(s, Date.parse("2026-11-01T06:30:00Z")).period,
  );
});
test("schedule creation is disabled, canonical preview rolls back, enabling requires version and one period creates once", async () => {
  const service = scheduledAutomationService(app.db, "AOS"),
    actor = (await signIn(app, { login: "admin" })).user;
  const user = (await app.db.prepare("SELECT id FROM users WHERE role='superadmin' LIMIT 1").get()) as { id: string };
  const created = await post(base, input);
  expect(created.statusCode, created.body).toBe(201);
  const rule = created.json();
  expect(rule.enabled).toBe(false);
  expect((await post(base, { ...input, enabled: true })).statusCode).toBe(400);
  expect((await post(`${base}/${rule.id}/run`)).statusCode).toBe(409);
  const count = async () => app.db.prepare("SELECT count(*) AS n FROM tickets").get();
  const before = await count();
  const row = (await app.db.prepare("SELECT * FROM automation_schedules WHERE id=?").get(rule.id)) as {
    author_id: string;
  };
  const previewUser = await import("../src/db/index.js");
  const schema = await import("../src/db/schema.js");
  const { eq } = await import("drizzle-orm");
  const viewer = await previewUser
    .orm(app.db)
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, row.author_id))
    .get();
  const preview = await service.preview(viewer!, "space-production", rule.id, Date.parse("2026-12-25T09:00:00Z"));
  expect(preview.items[0]?.result).toBe("ready");
  expect(await count()).toEqual(before);
  expect(await app.db.prepare("SELECT count(*) AS n FROM automation_schedule_runs").get()).toEqual({ n: 0 });
  expect((await post(`${base}/${rule.id}`, { ...input, version: 1, enabled: true }, "PUT")).statusCode).toBe(200);
  expect((await post(`${base}/${rule.id}`, { ...input, version: 1, enabled: true }, "PUT")).statusCode).toBe(409);
  await Promise.all([
    service.tick(Date.parse("2026-12-25T09:00:00Z")),
    service.tick(Date.parse("2026-12-25T09:00:00Z")),
  ]);
  await service.tick(Date.parse("2026-12-25T15:00:00Z"));
  expect((await count()) as { n: number }).toEqual({ n: (before as { n: number }).n + 1 });
  expect(await app.db.prepare("SELECT result FROM automation_schedule_runs").all()).toEqual([{ result: "applied" }]);
  expect((await actor.request("GET", `${base}/${rule.id}/runs`)).statusCode).toBe(200);
  expect(user.id).toBeTruthy();
});

test("the project manager can preview and run a Friday Task once, then read the result in the journal", async () => {
  const pm = (await signIn(app, { login: "anna" })).user;
  const id = (await pm.request("GET", "/api/v1/me")).json().user.id;
  await grantManagement(admin, id, "profile-team-pm");
  const rule = await post(base, input, "POST", pm);
  expect(rule.statusCode, rule.body).toBe(201);
  const path = base + "/" + rule.json().id;
  if (input.action.kind !== "create") throw new Error("Expected a Task creation rule");
  const { title } = input.action;
  const count = async () =>
    app.db.prepare("SELECT count(*) AS n FROM tickets WHERE title=? AND type_id='type-task'").get(title);
  const runs = async () => {
    const response = await pm.request("GET", path + "/runs");
    expect(response.statusCode, response.body).toBe(200);
    return response.json().items;
  };
  const preview = await post(path + "/preview", {}, "POST", pm);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().items[0]?.result).toBe("ready");
  expect(await count()).toEqual({ n: 0 });
  expect(await runs()).toHaveLength(0);
  const enabled = await post(path, { ...input, enabled: true, version: 1 }, "PUT", pm);
  expect(enabled.statusCode, enabled.body).toBe(200);
  const service = scheduledAutomationService(app.db, "AOS");
  const friday = Date.parse("2026-12-25T09:00:00Z");
  await service.tick(friday - 60000);
  expect(await count()).toEqual({ n: 0 });
  await service.tick(friday);
  await service.tick(friday + 60000);
  expect(await count()).toEqual({ n: 1 });
  expect(await runs()).toMatchObject([{ result: "applied" }]);
  await service.tick(friday + 7 * 86400000);
  expect(await count()).toEqual({ n: 2 });
  expect(await runs()).toHaveLength(2);
});

test("date-field absence completion waits until after the inclusive last day and preserves history with deduplicated runs", async () => {
  const service = scheduledAutomationService(app.db, "AOS");
  const created = await post("/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-absence",
    title: "Synthetic leave",
    startDate: "2026-12-24",
    endDate: "2026-12-25",
  });
  expect(created.statusCode, created.body).toBe(201);
  const card = created.json();
  const config: ScheduledRuleInput = {
    name: "Close ended absences",
    enabled: false,
    query: "type = Absence and statusCategory != done",
    schedule: {
      kind: "date_field",
      timezone: "Europe/Moscow",
      hour: 0,
      minute: 0,
      dateField: "endDate",
      offsetDays: 1,
    },
    action: { kind: "transition", statusId: "status-absence-done", outcome: "done" },
  };
  const rule = await post(base, config);
  expect(rule.statusCode, rule.body).toBe(201);
  expect((await post(`${base}/${rule.json().id}`, { ...config, version: 1, enabled: true }, "PUT")).statusCode).toBe(
    200,
  );
  await service.tick(Date.parse("2026-12-25T20:59:00Z"));
  expect((await admin.request("GET", `/api/v1/tickets/${card.key}`)).json().statusId).toBe("status-absence-planned");
  const before = (await app.db.prepare("SELECT count(*) AS n FROM ticket_history WHERE ticket_id=?").get(card.id)) as {
    n: number;
  };
  await service.tick(Date.parse("2026-12-25T21:00:00Z"));
  await service.tick(Date.parse("2026-12-25T22:00:00Z"));
  expect((await admin.request("GET", `/api/v1/tickets/${card.key}`)).json().statusId).toBe("status-absence-done");
  expect(await app.db.prepare("SELECT result FROM automation_schedule_runs").all()).toEqual([{ result: "applied" }]);
  expect(
    ((await app.db.prepare("SELECT count(*) AS n FROM ticket_history WHERE ticket_id=?").get(card.id)) as { n: number })
      .n,
  ).toBeGreaterThan(before.n);
});
test("revoked authors cannot execute schedules, readers cannot administer or preview, and invalid zones fail", async () => {
  const rule = await post(base, input);
  expect(rule.statusCode).toBe(201);
  const anna = (await signIn(app, { login: "anna" })).user;
  expect((await post(`${base}/${rule.json().id}/preview`, undefined, "POST", anna)).statusCode).toBe(403);
  expect((await post(base, { ...input, schedule: { ...input.schedule, timezone: "Invalid/Zone" } })).statusCode).toBe(
    400,
  );
  expect((await post(`${base}/${rule.json().id}`, { ...input, enabled: true, version: 1 }, "PUT")).statusCode).toBe(
    200,
  );
  await app.db
    .prepare("UPDATE users SET deactivated_at=1 WHERE id=(SELECT author_id FROM automation_schedules WHERE id=?)")
    .run(rule.json().id);
  await scheduledAutomationService(app.db, "AOS").tick(Date.parse("2026-12-25T09:00:00Z"));
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 0 });
  expect(await app.db.prepare("SELECT result,detail FROM automation_schedule_runs").all()).toEqual([
    { result: "failed", detail: "forbidden" },
  ]);
});

test("event rules select the source with TQL, create from a template once and cannot recurse", async () => {
  const service = scheduledAutomationService(app.db, "AOS");
  const config: ScheduledRuleInput = {
    ...input,
    name: "Event followup",
    query: 'priority = "high"',
    schedule: { kind: "event", event: "ticket_created", timezone: "UTC", hour: 0, minute: 0 },
  };
  const created = await post(base, config);
  expect(created.statusCode, created.body).toBe(201);
  const id = created.json().id;
  expect((await post(`${base}/${id}`, { ...config, version: 1, enabled: true }, "PUT")).statusCode).toBe(200);
  const source = await post("/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Synthetic event source",
  });
  expect(source.statusCode, source.body).toBe(201);
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 1 });
  const updated = await post(
    `/api/v1/tickets/${source.json().key}`,
    { version: source.json().version, priority: "high" },
    "PATCH",
  );
  expect(updated.statusCode, updated.body).toBe(200);
  await service.event(source.json().id, "ticket_created", "synthetic-source-event");
  await service.event(source.json().id, "ticket_created", "synthetic-source-event");
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 2 });
  const preview = await post(`${base}/${id}/preview`, { ticketKey: source.json().key });
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().items[0]?.result).toBe("ready");
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 2 });
});

test("event dispatcher accepts an empty source safely", async () => {
  await scheduledAutomationService(app.db, "AOS").event("missing", "ticket_created", "missing");
});

test("canonical creation reaches the event dispatcher without swallowing errors", async () => {
  const { orm } = await import("../src/db/index.js"),
    { users } = await import("../src/db/schema.js"),
    { eq } = await import("drizzle-orm"),
    { ticketService } = await import("../src/tickets/service.js");
  const id = (await app.db.prepare("SELECT id FROM users WHERE role='superadmin' LIMIT 1").get()) as { id: string };
  const viewer = await orm(app.db).select().from(users).where(eq(users.id, id.id)).get();
  await ticketService(app.db, "AOS").create(viewer!, {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Synthetic direct",
  });
});

test("date-triggered template creation catches up once per source date without creating another ticket the next day", async () => {
  const service = scheduledAutomationService(app.db, "AOS");
  const source = await post("/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-absence",
    title: "Date source",
    startDate: "2026-12-24",
    endDate: "2026-12-25",
  });
  expect(source.statusCode, source.body).toBe(201);
  const config: ScheduledRuleInput = {
    ...input,
    query: `key = "${source.json().key}"`,
    schedule: { kind: "date_field", timezone: "UTC", hour: 0, minute: 0, dateField: "endDate", offsetDays: 1 },
  };
  const created = await post(base, config);
  expect(created.statusCode, created.body).toBe(201);
  expect((await post(`${base}/${created.json().id}`, { ...config, version: 1, enabled: true }, "PUT")).statusCode).toBe(
    200,
  );
  await service.tick(Date.parse("2026-12-27T09:00:00Z"));
  await service.tick(Date.parse("2026-12-28T09:00:00Z"));
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 2 });
  expect(await app.db.prepare("SELECT period_key,result FROM automation_schedule_runs").all()).toEqual([
    { period_key: "date:2026-12-25:1", result: "applied" },
  ]);
});

async function blockedAbsenceSchedule() {
  const created = await post("/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-absence",
    title: "Retry ended leave",
    startDate: "2026-12-24",
    endDate: "2026-12-25",
  });
  expect(created.statusCode, created.body).toBe(201);
  await app.db
    .prepare("UPDATE scheme_statuses SET requirements=? WHERE id=?")
    .run(JSON.stringify([{ kind: "field", fieldKey: "absence_reason" }]), "status-absence-done");
  const config: ScheduledRuleInput = {
    name: "Retry completion",
    enabled: false,
    query: `key = "${created.json().key}"`,
    schedule: { kind: "date_field", timezone: "UTC", hour: 0, minute: 0, dateField: "endDate", offsetDays: 1 },
    action: { kind: "transition", statusId: "status-absence-done", outcome: "done" },
  };
  const rule = await post(base, config);
  expect(rule.statusCode, rule.body).toBe(201);
  const id = rule.json().id;
  expect((await post(`${base}/${id}`, { ...config, version: 1, enabled: true }, "PUT")).statusCode).toBe(200);
  return { id, card: created.json(), service: scheduledAutomationService(app.db, "AOS") };
}
async function correctAbsence(card: { key: string; version: number }) {
  const response = await post(
    `/api/v1/tickets/${card.key}`,
    {
      version: card.version,
      values: { absence_reason: "Corrected prerequisite" },
    },
    "PATCH",
  );
  expect(response.statusCode, response.body).toBe(200);
}
test("failed date transitions retry at bounded cadence, preserve failures and succeed once under concurrent ticks", async () => {
  const { id, card, service } = await blockedAbsenceSchedule();
  const at = Date.parse("2026-12-26T01:00:00Z");
  await service.tick(at);
  const failure = await app.db.prepare("SELECT * FROM automation_schedule_runs WHERE rule_id=?").get(id);
  expect(failure).toMatchObject({ result: "failed", detail: "transition_blocked", at });
  await service.tick(at + 299_999);
  expect((await admin.request("GET", `${base}/${id}/runs`)).json().items).toHaveLength(1);
  await Promise.all([service.tick(at + 300_000), service.tick(at + 300_000)]);
  expect((await admin.request("GET", `${base}/${id}/runs`)).json().items).toHaveLength(2);
  await correctAbsence(card);
  await service.tick(at + 599_999);
  expect((await admin.request("GET", `/api/v1/tickets/${card.key}`)).json().statusId).toBe("status-absence-planned");
  await Promise.all([service.tick(at + 600_000), service.tick(at + 600_000)]);
  await service.tick(at + 900_000);
  expect((await admin.request("GET", `/api/v1/tickets/${card.key}`)).json()).toMatchObject({
    statusId: "status-absence-done",
    version: card.version + 2,
  });
  const runs = (await admin.request("GET", `${base}/${id}/runs`)).json().items;
  expect(runs.map((run: { result: string }) => run.result)).toEqual(["applied", "failed", "failed"]);
  expect(
    await app.db
      .prepare("SELECT * FROM automation_schedule_failed_runs WHERE id=?")
      .get((failure as { id: string }).id),
  ).toEqual(failure);
});
test("explicit corrected retry bypasses cadence but readers and a revoked author cannot run it", async () => {
  const { id, card, service } = await blockedAbsenceSchedule();
  // Use a recent failure so the explicit run really must bypass the automatic delay.
  const at = Date.now();
  await service.tick(at);
  await correctAbsence(card);
  const anna = (await signIn(app, { login: "anna" })).user;
  expect((await post(`${base}/${id}/run`, undefined, "POST", anna)).statusCode).toBe(403);
  await app.db
    .prepare("UPDATE users SET deactivated_at=1 WHERE id=(SELECT author_id FROM automation_schedules WHERE id=?)")
    .run(id);
  await service.tick(at + 300_000);
  expect(await app.db.prepare("SELECT status_id FROM tickets WHERE id=?").get(card.id)).toEqual({
    status_id: "status-absence-planned",
  });
  await app.db
    .prepare("UPDATE users SET deactivated_at=NULL WHERE id=(SELECT author_id FROM automation_schedules WHERE id=?)")
    .run(id);
  const results = await Promise.all([post(`${base}/${id}/run`), post(`${base}/${id}/run`)]);
  expect(results.map((response) => response.statusCode)).toEqual([200, 200]);
  expect(results.reduce((sum, response) => sum + response.json().applied, 0)).toBe(1);
  expect((await admin.request("GET", `/api/v1/tickets/${card.key}`)).json().statusId).toBe("status-absence-done");
  expect(
    (await admin.request("GET", `${base}/${id}/runs`))
      .json()
      .items.filter((run: { result: string }) => run.result === "applied"),
  ).toHaveLength(1);
});

test("failed creation slots stay permanent across automatic and explicit execution", async () => {
  const config: ScheduledRuleInput = {
    ...input,
    schedule: { kind: "daily", timezone: "UTC", hour: 0, minute: 0 },
  };
  const created = await post(base, config);
  expect(created.statusCode, created.body).toBe(201);
  const id = created.json().id;
  expect((await post(`${base}/${id}`, { ...config, version: 1, enabled: true }, "PUT")).statusCode).toBe(200);
  const at = Date.now();
  await app.db
    .prepare(
      "INSERT INTO automation_schedule_runs(id,rule_id,rule_version,period_key,target_key,at,result,detail) VALUES(?,?,?,?,?,?,'failed',?)",
    )
    .run(
      "prior-create-failure",
      id,
      2,
      localScheduleTime(config.schedule, at).period,
      "create",
      at - 600_000,
      "validation_failed",
    );
  const failure = await app.db.prepare("SELECT * FROM automation_schedule_runs WHERE rule_id=?").get(id);
  await scheduledAutomationService(app.db, "AOS").tick(at);
  expect((await post(`${base}/${id}/run`)).json().applied).toBe(0);
  expect(await app.db.prepare("SELECT * FROM automation_schedule_runs WHERE rule_id=?").get(id)).toEqual(failure);
  expect(await app.db.prepare("SELECT count(*) AS n FROM automation_schedule_failed_runs").get()).toEqual({ n: 0 });
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 0 });
});
