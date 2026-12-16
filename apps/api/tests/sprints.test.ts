import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function send(method: string, url: string, payload?: unknown, user = admin) {
  return user.request(method, url, payload, await csrf(user));
}
async function setup() {
  const spaceId = (app.db.prepare("SELECT id FROM spaces WHERE slug = 'production'").get() as { id: string }).id;
  const board = await send("POST", "/api/v1/boards", { name: "Sprint board", query: "", spaceId });
  expect(board.statusCode, board.body).toBe(201);
  const base = `/api/v1/boards/${board.json().id}/sprints`;
  const make = async (name: string) => {
    const result = await send("POST", base, { name, goal: "Release", startDate: "2026-12-01", endDate: "2026-12-14" });
    expect(result.statusCode, result.body).toBe(201);
    return result.json();
  };
  const ticket = await send("POST", "/api/v1/tickets", { spaceId, typeId: "type-task", title: "Sprint work" });
  expect(ticket.statusCode, ticket.body).toBe(201);
  return { board: board.json(), base, make, ticket: ticket.json() };
}

test("PM lifecycle, exclusive active sprint, chosen carryover and immutable ACL-filtered snapshot", async () => {
  const { board, base, make, ticket } = await setup();
  const first = await make("First");
  const next = await make("Next");
  expect((await send("PATCH", `${base}/${first.id}`, { goal: "Finish release" })).json().goal).toBe("Finish release");
  expect((await send("PUT", `${base}/${first.id}/tickets/${ticket.key}`)).statusCode).toBe(200);
  expect((await send("PUT", `${base}/${next.id}/tickets/${ticket.key}`)).statusCode).toBe(409);
  expect((await send("POST", `${base}/${first.id}/start`)).statusCode).toBe(200);
  expect((await send("POST", `${base}/${next.id}/start`)).statusCode).toBe(409);
  expect(
    (await admin.request("GET", `/api/v1/boards/${board.id}?sprintId=active`))
      .json()
      .cards.map((t: { id: string }) => t.id),
  ).toEqual([ticket.id]);
  const failed = await send("POST", `${base}/${first.id}/close`, {
    targetSprintId: next.id,
    carryTicketKeys: ["YT-UNKNOWN"],
  });
  expect(failed.statusCode).toBe(400);
  const original = app.db.prepare("SELECT status_id FROM tickets WHERE id = ?").get(ticket.id) as { status_id: string };
  const done = app.db.prepare("SELECT id FROM scheme_statuses WHERE category = 'done' LIMIT 1").get() as { id: string };
  app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(done.id, ticket.id);
  expect(
    (await send("POST", `${base}/${first.id}/close`, { targetSprintId: next.id, carryTicketKeys: [ticket.key] }))
      .statusCode,
  ).toBe(400);
  app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(original.status_id, ticket.id);
  expect(
    (await send("POST", `${base}/${first.id}/close`, { targetSprintId: next.id, carryTicketKeys: [ticket.key] }))
      .statusCode,
  ).toBe(200);
  app.db.prepare("UPDATE tickets SET title = 'Changed after close' WHERE id = ?").run(ticket.id);
  const list = (await admin.request("GET", base)).json().items;
  expect(list.find((s: { id: string }) => s.id === first.id).tickets[0].title).toBe("Sprint work");
  expect(list.find((s: { id: string }) => s.id === next.id).tickets[0].title).toBe("Changed after close");
  expect((await send("PATCH", `${base}/${first.id}`, { name: "Rewrite" })).statusCode).toBe(409);
  expect((await send("DELETE", `${base}/${first.id}/tickets/${ticket.key}`)).statusCode).toBe(409);
  expect((await send("POST", `${base}/${first.id}/start`)).statusCode).toBe(409);
  expect((await send("POST", `${base}/${next.id}/start`)).statusCode).toBe(200);
  expect((await send("DELETE", `${base}/${next.id}/tickets/${ticket.key}`)).statusCode).toBe(204);
});

test("members cannot manage sprints; PM scope, date validation, cross-board carry and hidden snapshot ACL", async () => {
  const { base, make, ticket } = await setup();
  const sprint = await make("Secure");
  const member = (await signIn(app, { login: "pavel" })).user;
  expect((await send("POST", base, { name: "Unauthorized" }, member)).statusCode).toBe(403);
  expect(
    (await send("PATCH", `${base}/${sprint.id}`, { startDate: "2026-12-20", endDate: "2026-12-01" })).statusCode,
  ).toBe(400);
  expect((await send("PUT", `${base}/${sprint.id}/tickets/${ticket.key}`)).statusCode).toBe(200);
  expect((await send("POST", `${base}/${sprint.id}/start`, undefined, member)).statusCode).toBe(403);
  expect((await send("POST", `${base}/${sprint.id}/start`)).statusCode).toBe(200);
  const other = await setup();
  const foreign = await other.make("Foreign");
  expect(
    (await send("POST", `${base}/${sprint.id}/close`, { targetSprintId: foreign.id, carryTicketKeys: [ticket.key] }))
      .statusCode,
  ).toBe(404);
  expect((await send("POST", `${base}/${sprint.id}/close`, {})).statusCode).toBe(200);
  app.db.prepare("UPDATE tickets SET visibility = 'hidden' WHERE id = ?").run(ticket.id);
  app.db.prepare("INSERT INTO ticket_restrictions (ticket_id, source_id) VALUES (?, ?)").run(ticket.id, ticket.id);
  const response = await member.request("GET", base);
  expect(response.statusCode).toBe(200);
  expect(response.json().items[0].tickets).toEqual([]);
});

test("team PM can manage own scoped work but cannot add another team's work", async () => {
  const { base, ticket } = await setup();
  const pm = (await signIn(app, { login: "ben" })).user;
  const team = app.db.prepare("SELECT id FROM feature_teams WHERE name = 'Лисы'").get() as { id: string };
  app.db.prepare("UPDATE tickets SET field_values = ? WHERE id = ?").run(JSON.stringify({ team: team.id }), ticket.id);
  const create = await send("POST", base, { name: "PM sprint", startDate: "2026-12-01", endDate: "2026-12-14" }, pm);
  expect(create.statusCode, create.body).toBe(201);
  const path = `${base}/${create.json().id}`;
  expect((await send("PUT", `${path}/tickets/${ticket.key}`, undefined, pm)).statusCode).toBe(200);
  const other = app.db.prepare("SELECT id FROM feature_teams WHERE name <> 'Лисы' LIMIT 1").get() as { id: string };
  app.db.prepare("UPDATE tickets SET field_values = ? WHERE id = ?").run(JSON.stringify({ team: other.id }), ticket.id);
  expect((await send("POST", `${path}/start`, undefined, pm)).statusCode).toBe(403);
  expect((await send("PATCH", path, { goal: "Unauthorized change" }, pm)).statusCode).toBe(403);
});
