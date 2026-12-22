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
async function source() {
  const team = ((await app.db.prepare("SELECT id FROM feature_teams WHERE name = ?").get("Лисы")) as { id: string }).id;
  const spaces = (await admin.request("GET", "/api/v1/spaces")).json().items;
  const spaceId = spaces.find((s: { slug: string }) => s.slug === "production").id;
  const types = (await admin.request("GET", "/api/v1/ticket-types")).json().items;
  const response = await admin.request(
    "POST",
    "/api/v1/tickets",
    { spaceId, typeId: types.find((t: { key: string }) => t.key === "task").id, title: "Milestone source" },
    await csrf(admin),
  );
  expect(response.statusCode, response.body).toBe(201);
  const ticket = response.json();
  await app.db.prepare("UPDATE tickets SET field_values = ? WHERE id = ?").run(JSON.stringify({ team }), ticket.id);
  const done = (await app.db.prepare("SELECT id FROM scheme_statuses WHERE category = 'done' LIMIT 1").get()) as {
    id: string;
  };
  await app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(done.id, ticket.id);
  return { ...ticket, path: `/api/v1/spaces/${spaceId}/milestones` };
}

test("pins once, retains indefinitely after reopening, links by key and unpins", async () => {
  const ticket = await source();
  const headers = await csrf(admin);
  const pin = await admin.request("POST", ticket.path, { ticketKey: ticket.key }, headers);
  expect(pin.statusCode).toBe(201);
  expect(pin.json()).toMatchObject({ ticketKey: ticket.key, title: ticket.title, canManage: true });
  expect((await admin.request("POST", ticket.path, { ticketKey: ticket.key }, headers)).statusCode).toBe(200);
  await app.db.prepare("UPDATE space_milestones SET pinned_at = 1").run();
  const queued = (await app.db.prepare("SELECT id FROM scheme_statuses WHERE category = 'queue' LIMIT 1").get()) as {
    id: string;
  };
  await app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(queued.id, ticket.id);
  expect((await admin.request("GET", ticket.path)).json().items).toHaveLength(1);
  expect((await admin.request("DELETE", `${ticket.path}/${ticket.key}`, undefined, headers)).statusCode).toBe(204);
  expect((await admin.request("GET", ticket.path)).json().items).toEqual([]);
});

test("rejects unfinished sources and non-PM writers; hides inaccessible sources", async () => {
  const ticket = await source();
  const member = (await signIn(app, { login: "anna" })).user;
  expect((await member.request("POST", ticket.path, { ticketKey: ticket.key }, await csrf(member))).statusCode).toBe(
    403,
  );
  expect((await admin.request("POST", ticket.path, { ticketKey: ticket.key }, await csrf(admin))).statusCode).toBe(201);
  await app.db.prepare("UPDATE tickets SET visibility = 'hidden' WHERE id = ?").run(ticket.id);
  await app.db
    .prepare("INSERT INTO ticket_restrictions (ticket_id, source_id) VALUES (?, ?)")
    .run(ticket.id, ticket.id);
  expect((await member.request("GET", ticket.path)).json().items).toEqual([]);
  expect((await member.request("GET", `${ticket.path}?ticketKey=${ticket.key}`)).statusCode).toBe(404);
  const queued = (await app.db.prepare("SELECT id FROM scheme_statuses WHERE category = 'queue' LIMIT 1").get()) as {
    id: string;
  };
  await app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(queued.id, ticket.id);
  expect((await admin.request("POST", ticket.path, { ticketKey: ticket.key }, await csrf(admin))).statusCode).toBe(400);
});

test("PM can manage sources only in the managed team and cannot pin from another space", async () => {
  const ticket = await source();
  const pm = (await signIn(app, { login: "ben" })).user;
  const headers = await csrf(pm);
  expect((await pm.request("GET", `${ticket.path}?ticketKey=${ticket.key}`)).json().canManage).toBe(true);
  expect((await pm.request("POST", ticket.path, { ticketKey: ticket.key }, headers)).statusCode).toBe(201);
  const anotherTeam = (await app.db.prepare("SELECT id FROM feature_teams WHERE name <> ? LIMIT 1").get("Лисы")) as {
    id: string;
  };
  await app.db
    .prepare("UPDATE tickets SET field_values = ? WHERE id = ?")
    .run(JSON.stringify({ team: anotherTeam.id }), ticket.id);
  expect((await pm.request("GET", ticket.path)).json().items[0].canManage).toBe(false);
  expect((await pm.request("POST", ticket.path, { ticketKey: ticket.key }, headers)).statusCode).toBe(403);
  expect((await pm.request("DELETE", `${ticket.path}/${ticket.key}`, undefined, headers)).statusCode).toBe(403);
  const otherSpace = (await app.db.prepare("SELECT id FROM spaces WHERE slug = 'infrastructure'").get()) as {
    id: string;
  };
  expect(
    (
      await admin.request(
        "POST",
        `/api/v1/spaces/${otherSpace.id}/milestones`,
        { ticketKey: ticket.key },
        await csrf(admin),
      )
    ).statusCode,
  ).toBe(404);
});

test("Done is a status category, deleted and hidden space content is not returned", async () => {
  const ticket = await source();
  // A waiting stage named Discovery Done is still in progress.
  const waiting = (await app.db
    .prepare("SELECT id FROM scheme_statuses WHERE name = 'Discovery Done' LIMIT 1")
    .get()) as {
    id: string;
  };
  await app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(waiting.id, ticket.id);
  expect((await admin.request("POST", ticket.path, { ticketKey: ticket.key }, await csrf(admin))).statusCode).toBe(400);
  const done = (await app.db.prepare("SELECT id FROM scheme_statuses WHERE category = 'done' LIMIT 1").get()) as {
    id: string;
  };
  await app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(done.id, ticket.id);
  expect((await admin.request("POST", ticket.path, { ticketKey: ticket.key }, await csrf(admin))).statusCode).toBe(201);
  await app.db.prepare("UPDATE tickets SET deleted_at = ? WHERE id = ?").run(Date.now(), ticket.id);
  expect((await admin.request("GET", ticket.path)).json().items).toEqual([]);
  const member = (await signIn(app, { login: "vera" })).user;
  const privateSpace = (await app.db.prepare("SELECT id FROM spaces WHERE slug = 'core'").get()) as { id: string };
  expect((await member.request("GET", `/api/v1/spaces/${privateSpace.id}/milestones`)).statusCode).toBe(404);
});
