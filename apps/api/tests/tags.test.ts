import { grantScenarioRights } from "./scenario-rights.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
const send = async (user: Client, method: string, url: string, body?: unknown) =>
  user.request(method, url, body, await csrf(user));
const create = async (title: string) => {
  const response = await send(admin, "POST", "/api/v1/tickets", {
    title,
    spaceId: "space-production",
    typeId: "type-story",
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json() as Ticket;
};
const tag = async (ticket: Ticket, tags: string[]) => {
  const response = await send(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, { version: ticket.version, tags });
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as Ticket;
};

test("global Cyrillic tag suggestions reuse existing spelling and an admin merges tags with versioned history", async () => {
  const one = await tag(await create("Первый"), ["Веха"]);
  const two = await tag(await create("Второй"), ["milestone", "веха"]);
  expect(two.tags).toEqual(["milestone", "Веха"]);
  const suggestions = await admin.request("GET", "/api/v1/tags?q=%D0%B2%D0%B5%D1%85%D0%B0");
  expect(suggestions.json().items).toEqual(["Веха"]);
  const member = (await signIn(app, { login: "anna" })).user;
  expect((await send(member, "POST", "/api/v1/tags/replace", { from: "milestone", to: "Веха" })).statusCode).toBe(403);
  const merged = await send(admin, "POST", "/api/v1/tags/replace", { from: "milestone", to: "Веха" });
  expect(merged.statusCode, merged.body).toBe(200);
  expect(merged.json()).toEqual({ name: "Веха", changed: 1 });
  const current = (await admin.request("GET", `/api/v1/tickets/${two.key}`)).json() as Ticket;
  expect(current.tags).toEqual(["Веха"]);
  expect(current.version).toBe(two.version + 1);
  expect((await admin.request("GET", `/api/v1/tickets/${one.key}`)).json().tags).toEqual(["Веха"]);
  expect(
    await app.db
      .prepare("SELECT COUNT(*) AS n FROM ticket_history WHERE ticket_id = ? AND source_detail = 'tag maintenance'")
      .get(two.id),
  ).toEqual({ n: 1 });
  const renamed = await send(admin, "POST", "/api/v1/tags/replace", { from: "Веха", to: "Релиз" });
  expect(renamed.statusCode, renamed.body).toBe(200);
  expect((await admin.request("GET", `/api/v1/tickets/${one.key}`)).json().tags).toEqual(["Релиз"]);
});

test("a team participant can add a free global tag", async () => {
  const member = (await signIn(app, { login: "anna" })).user;
  await grantScenarioRights(admin, member, "space-production", { edit: ["all"], tags: ["all"] });
  const people = (await admin.request("GET", "/api/v1/people")).json().items as {
    id: string;
    catalog?: { username?: string };
  }[];
  const anna = people.find((person) => person.catalog?.username === "anna")!;
  const team = await send(admin, "POST", "/api/v1/feature-teams", {
    name: "Команда тегов",
    key: "Tags",
    memberIds: [anna.id],
  });
  expect(team.statusCode, team.body).toBe(201);
  const ticket = await create("Тикет участника");
  const assigned = await send(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    values: { team: team.json().id },
  });
  expect(assigned.statusCode, assigned.body).toBe(200);
  const tagged = await send(member, "PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: assigned.json().version,
    tags: ["Свободный тег"],
  });
  expect(tagged.statusCode, tagged.body).toBe(200);
  const list = (await member.request("GET", "/api/v1/tags?q=%D1%81%D0%B2%D0%BE%D0%B1%D0%BE%D0%B4")).json();
  expect(list.items).toEqual(["Свободный тег"]);
});
