import { grantScenarioRights, makeReader } from "./scenario-rights.js";
import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AppNotification, Me, SearchResult, Ticket, TicketSummary } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => app?.close());

async function get<T>(user: Client, path: string) {
  const response = await user.request("GET", path);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as T;
}

async function send<T>(user: Client, method: string, path: string, body: unknown, status: number) {
  const response = await user.request(method, path, body, await csrf(user));
  expect(response.statusCode, response.body).toBe(status);
  return response.json() as T;
}

const personId = async (user: Client) => (await get<Me>(user, "/api/v1/me")).user.id;
const search = (user: Client, query: string) =>
  get<SearchResult<TicketSummary>>(user, `/api/v1/search?q=${encodeURIComponent(query)}`);

test("tracks absences, protects reasons and notifies the subject's managers", async () => {
  app = await createTestApp();
  const { user: admin } = await signIn(app, { login: "admin" });
  const { user: subject } = await signIn(app, { login: "anna" });
  const { user: pm } = await signIn(app, { login: "ben" });
  const { user: outsider } = await signIn(app, { login: "vera" });
  const [adminId, annaId, pmId, outsiderId] = await Promise.all([admin, subject, pm, outsider].map(personId));
  // Real accounts cannot see test tickets. Vera acts as an ordinary test participant here.
  await app.db.prepare("UPDATE users SET is_test = 1 WHERE id = ?").run(outsiderId);
  await makeReader(app, outsider);
  await send(admin, "POST", "/api/v1/feature-teams", { name: "Фичекоманда А", pmId, memberIds: [annaId] }, 201);
  await send(admin, "POST", "/api/v1/guilds", { name: "Колодец А", leadId: adminId, memberIds: [annaId] }, 201);
  await grantScenarioRights(admin, subject, "space-production", { create: ["all"], edit: ["own"], dates: ["own"] });
  const reason = "private vacation note";
  const request = {
    spaceId: "space-production",
    typeId: "type-absence",
    title: "Отсутствие",
    startDate: "2026-11-18",
    endDate: "2026-11-22",
    values: { absence_reason: reason },
    people: { assigneeIds: [annaId] },
  };
  await send(outsider, "POST", "/api/v1/tickets", request, 403);
  await send(subject, "POST", "/api/v1/tickets", { ...request, startDate: "2026-11-23" }, 400);
  const absence = await send<Ticket>(subject, "POST", "/api/v1/tickets", request, 201);
  const route = `/api/v1/tickets/${absence.key}`;
  expect(absence.statusId).toBe("status-absence-planned");
  expect(absence.people.assignees.map(({ id }) => id)).toEqual([annaId]);
  expect(absence.people.watchers.map(({ id }) => id)).toEqual(expect.arrayContaining([adminId, pmId]));
  expect(absence.values.absence_reason).toBe(reason);

  const publicView = await get<Ticket>(outsider, route);
  expect(publicView.title).toContain("Анна Тестова");
  expect(publicView).toMatchObject({ startDate: request.startDate, endDate: request.endDate });
  expect(publicView.masked).toContain("absence_reason");
  expect(JSON.stringify(publicView)).not.toContain(reason);
  await send(outsider, "PATCH", route, { version: absence.version, endDate: "2026-11-25" }, 403);
  expect((await get<Ticket>(pm, route)).values.absence_reason).toBe(reason);
  // A lead in another group sees dates only. Joining and leaving the actual group
  // must affect the next read even when the ticket itself has not changed.
  const guild = await send<{ id: string }>(
    admin,
    "POST",
    "/api/v1/guilds",
    { name: "Scope check", leadId: outsiderId, memberIds: [] },
    201,
  );
  expect((await get<Ticket>(outsider, route)).masked).toContain("absence_reason");
  await send(admin, "PATCH", "/api/v1/guilds/" + guild.id, { memberIds: [annaId] }, 200);
  expect((await get<Ticket>(outsider, route)).values.absence_reason).toBe(reason);
  await send(admin, "PATCH", "/api/v1/guilds/" + guild.id, { memberIds: [] }, 200);
  expect(JSON.stringify(await get<Ticket>(outsider, route))).not.toContain(reason);

  const changedReason = "new private vacation note";
  const changed = await send<Ticket>(
    subject,
    "PATCH",
    route,
    { version: absence.version, endDate: "2026-11-23", values: { absence_reason: changedReason } },
    200,
  );
  const history = JSON.stringify(await get(outsider, `${route}/history`));
  expect(history).not.toContain("absence_reason");
  expect(history).not.toContain(reason);
  expect((await search(subject, "type = Absence and assignee = me()")).items.map(({ key }) => key)).toContain(
    absence.key,
  );
  expect((await search(subject, `absence_reason = "${changedReason}"`)).items.map(({ key }) => key)).toContain(
    absence.key,
  );
  expect((await search(outsider, `absence_reason = "${changedReason}"`)).items).toEqual([]);

  for (const manager of [pm, admin]) {
    const { items } = await get<{ items: AppNotification[] }>(manager, "/api/v1/notifications");
    const notices = items.filter((item) => item.tickets.some(({ key }) => key === absence.key));
    expect(notices.map(({ kind }) => kind)).toEqual(expect.arrayContaining(["absence_created", "absence_changed"]));
    expect(JSON.stringify(notices)).not.toContain(reason);
    expect(JSON.stringify(notices)).not.toContain(changedReason);
  }
  const done = await send<Ticket>(
    subject,
    "POST",
    `${route}/transition`,
    { version: changed.version, statusId: "status-absence-done", outcome: "done" },
    200,
  );
  expect(done.statusId).toBe("status-absence-done");
  expect(await get(outsider, `${route}/status-history`)).toMatchObject({ items: [] });
  await send(pm, "POST", "/api/v1/tickets", request, 201);
});
