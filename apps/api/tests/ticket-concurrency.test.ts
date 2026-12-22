import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { HistoryEntry, Space, Ticket, TicketType } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let headers: Record<string, string>;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  headers = await csrf(admin);
});
afterEach(async () => app?.close());

async function story() {
  const { items: types } = (await admin.request("GET", "/api/v1/ticket-types")).json<{ items: TicketType[] }>();
  const { items: spaces } = (await admin.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>();
  const response = await admin.request(
    "POST",
    "/api/v1/tickets",
    {
      typeId: types.find((type) => type.key === "story")!.id,
      spaceId: spaces.find((space) => space.slug === "core")!.id,
      title: "Concurrent changes",
      templateId: "template-story",
    },
    headers,
  );
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Ticket>();
}

async function history(key: string) {
  const response = await admin.request("GET", `/api/v1/tickets/${key}/history`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ items: HistoryEntry[] }>().items;
}

test("simultaneous same-version PATCHes persist only the winning change and its history", async () => {
  const ticket = await story();
  const before = new Set((await history(ticket.key)).map((entry) => entry.id));
  const patches = [
    { version: ticket.version, title: "First editor", description: "First editor description" },
    { version: ticket.version, title: "Second editor", description: "Second editor description" },
  ];
  // Start both requests before awaiting either response; CSRF setup is already complete.
  const responses = await Promise.all(
    patches.map((patch) => admin.request("PATCH", `/api/v1/tickets/${ticket.key}`, patch, headers)),
  );
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const winner = responses.findIndex((response) => response.statusCode === 200);
  const loser = 1 - winner;
  expect(responses[loser]!.json()).toMatchObject({
    code: "version_conflict",
    current: { version: ticket.version + 1, title: patches[winner]!.title },
  });
  const saved = (await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json<Ticket>();
  expect(saved).toMatchObject({
    version: ticket.version + 1,
    title: patches[winner]!.title,
    description: patches[winner]!.description,
  });
  const changes = (await history(ticket.key)).filter((entry) => !before.has(entry.id));
  expect(changes).toHaveLength(2);
  expect(changes.map((entry) => entry.field).sort()).toEqual(["description", "title"]);
  for (const field of ["title", "description"] as const) {
    expect(changes.find((entry) => entry.field === field)?.to?.raw).toBe(patches[winner]![field]);
    expect(changes.some((entry) => entry.to?.raw === patches[loser]![field])).toBe(false);
  }
});

test("simultaneous archives conflict by version and record only the winning reason", async () => {
  const ticket = await story();
  const before = new Set((await history(ticket.key)).map((entry) => entry.id));
  const reasons = ["postponed", "unmarked"] as const;
  const responses = await Promise.all(
    reasons.map((reason) =>
      admin.request("POST", `/api/v1/tickets/${ticket.key}/archive`, { version: ticket.version, reason }, headers),
    ),
  );
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const winner = responses.findIndex((response) => response.statusCode === 200);
  expect(responses[1 - winner]!.json()).toMatchObject({ code: "version_conflict" });
  const saved = (await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json<Ticket>();
  expect(saved).toMatchObject({
    version: ticket.version + 1,
    statusId: ticket.statusId,
    archived: { reason: reasons[winner] },
  });
  const changes = (await history(ticket.key)).filter((entry) => !before.has(entry.id));
  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({ field: "archived", from: null, to: { raw: reasons[winner] } });
  // The rejected request leaves no extra version behind; a normal follow-up can use the saved version.
  const restored = await admin.request(
    "POST",
    `/api/v1/tickets/${ticket.key}/unarchive`,
    {
      version: saved.version,
    },
    headers,
  );
  expect(restored.statusCode, restored.body).toBe(200);
  expect(restored.json<Ticket>()).toMatchObject({ archived: null, version: ticket.version + 2 });
});

test("simultaneous watcher edits keep rejected identities out of the ticket, conflict snapshot and history", async () => {
  const ticket = await story();
  const response = await admin.request("GET", "/api/v1/people");
  expect(response.statusCode, response.body).toBe(200);
  const people = response.json<{ items: { id: string; name: string }[] }>().items;
  const anna = people.find((person) => person.name === "Анна Тестова")!;
  const ben = people.find((person) => person.name === "Ben Tester")!;
  expect(anna).toBeDefined();
  expect(ben).toBeDefined();
  const before = new Set((await history(ticket.key)).map((entry) => entry.id));
  const patches = [
    { version: ticket.version, title: "Anna watches", people: { watcherIds: [anna.id] } },
    { version: ticket.version, title: "Ben watches", people: { watcherIds: [ben.id] } },
  ];
  const responses = await Promise.all(
    patches.map((patch) => admin.request("PATCH", `/api/v1/tickets/${ticket.key}`, patch, headers)),
  );
  expect(responses.map((item) => item.statusCode).sort()).toEqual([200, 409]);
  const winner = responses.findIndex((item) => item.statusCode === 200);
  const loser = 1 - winner;
  const winnerIds = patches[winner]!.people.watcherIds;
  const loserId = patches[loser]!.people.watcherIds[0]!;
  const conflict = responses[loser]!.json<{ code: string; current: Ticket }>();
  expect(conflict.code).toBe("version_conflict");
  const savedResponse = await admin.request("GET", `/api/v1/tickets/${ticket.key}`);
  expect(savedResponse.statusCode, savedResponse.body).toBe(200);
  const saved = savedResponse.json<Ticket>();
  // Both the conflict payload and the committed representation must describe the same winner.
  for (const current of [responses[winner]!.json<Ticket>(), conflict.current, saved]) {
    expect(current).toMatchObject({ version: ticket.version + 1, title: patches[winner]!.title });
    expect(current.people.watchers.map((person) => person.id)).toEqual(winnerIds);
    expect(current.people.watchers.some((person) => person.id === loserId)).toBe(false);
    expect(current.people.assignees).toEqual(ticket.people.assignees);
    expect(current.people.customer).toEqual(ticket.people.customer);
    expect(current.people.tester).toEqual(ticket.people.tester);
  }
  const changes = (await history(ticket.key)).filter((entry) => !before.has(entry.id));
  expect(changes).toHaveLength(2);
  expect(changes.map((entry) => entry.field).sort()).toEqual(["people.watchers", "title"]);
  expect(changes.find((entry) => entry.field === "title")?.to?.raw).toBe(patches[winner]!.title);
  const watcherChange = changes.find((entry) => entry.field === "people.watchers")!;
  expect(watcherChange.to?.raw).toEqual(winnerIds);
  expect(watcherChange.to?.raw).not.toContain(loserId);
  expect(watcherChange.from?.raw ?? null).toEqual(
    ticket.people.watchers.length ? ticket.people.watchers.map((person) => person.id) : null,
  );
});
