import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board, BoardView, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

test("board ticket links are directional, symmetric, fully authorized and batched", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const anna = (await signIn(app, { login: "anna" })).user;
  const headers = await csrf(admin);
  const create = async (title: string) => {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      {
        spaceId: "space-production",
        typeId: "type-story",
        title,
      },
      headers,
    );
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as Ticket;
  };
  const source = await create("Link source");
  const target = await create("Link target");
  const unrelated = await create("No links");
  const hidden = await create("Hidden target");
  const titleOnly = await create("Title only target");
  const deleted = await create("Deleted target");
  const link = async (from: Ticket, to: Ticket, typeId = "link-blocks") => {
    const response = await admin.request(
      "POST",
      `/api/v1/tickets/${from.key}/links`,
      {
        typeId,
        targetKey: to.key,
      },
      headers,
    );
    expect(response.statusCode, response.body).toBe(200);
  };
  await link(source, target);
  await link(source, target, "link-relates");
  for (const ticket of [hidden, titleOnly, deleted]) await link(source, ticket);
  for (const [ticket, visibility] of [
    [hidden, "hidden"],
    [titleOnly, "title_only"],
  ] as const) {
    const current = (await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json() as Ticket;
    const response = await admin.request(
      "PUT",
      `/api/v1/tickets/${ticket.key}/visibility`,
      {
        version: current.version,
        visibility,
      },
      headers,
    );
    expect(response.statusCode, response.body).toBe(200);
  }
  await app.db.prepare("UPDATE tickets SET deleted_at = ? WHERE id = ?").run(Date.now(), deleted.id);
  const response = await admin.request(
    "POST",
    "/api/v1/boards",
    {
      name: "Linked cards",
      query: "type = Story",
      spaceId: "space-production",
    },
    headers,
  );
  expect(response.statusCode, response.body).toBe(201);
  const board = response.json() as Board;
  const prepare = vi.spyOn(app.db, "prepare");
  const read = async (viewer: Client) => {
    prepare.mockClear();
    const response = await viewer.request("GET", `/api/v1/boards/${board.id}`);
    expect(response.statusCode, response.body).toBe(200);
    const queries = prepare.mock.calls.map(([sql]) => sql).filter((sql) => /JOIN ticket_links l/.test(sql));
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("UNION ALL");
    return (response.json() as BoardView).cards;
  };
  const cards = await read(anna);
  expect(cards.find((card) => card.id === source.id)?.links).toEqual([
    { key: target.key, title: target.title, typeKey: "blocks", direction: "out", label: "Блокирует" },
    { key: target.key, title: target.title, typeKey: "relates", direction: "out", label: "Связан с" },
  ]);
  expect(cards.find((card) => card.id === target.id)?.links).toEqual([
    { key: source.key, title: source.title, typeKey: "blocks", direction: "in", label: "Заблокирован" },
    { key: source.key, title: source.title, typeKey: "relates", direction: "in", label: "Связан с" },
  ]);
  expect(cards.find((card) => card.id === unrelated.id)?.links).toBeUndefined();
  const adminCards = await read(admin);
  expect(adminCards.find((card) => card.id === source.id)?.links?.map((link) => link.key)).toContain(hidden.key);
  expect(adminCards.find((card) => card.id === source.id)?.links?.map((link) => link.key)).not.toContain(deleted.key);
  for (let index = 0; index < 8; index += 1) {
    const ticket = await create(`Additional linked card ${index}`);
    await link(source, ticket);
  }
  expect((await read(anna)).find((card) => card.id === source.id)?.links).toHaveLength(10);

  // Endpoints outside the displayed set still need their own ACL evaluation.
  const narrow = await admin.request(
    "POST",
    "/api/v1/boards",
    {
      name: "Single linked card",
      query: `key = ${source.key}`,
      spaceId: "space-production",
    },
    headers,
  );
  expect(narrow.statusCode, narrow.body).toBe(201);
  const narrowRead = async () => {
    const response = await anna.request("GET", `/api/v1/boards/${narrow.json().id}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as BoardView;
  };
  expect((await narrowRead()).cards[0]?.links).toHaveLength(10);
  const current = (await admin.request("GET", `/api/v1/tickets/${target.key}`)).json() as Ticket;
  const hiddenTarget = await admin.request(
    "PUT",
    `/api/v1/tickets/${target.key}/visibility`,
    {
      version: current.version,
      visibility: "hidden",
    },
    headers,
  );
  expect(hiddenTarget.statusCode, hiddenTarget.body).toBe(200);
  // Request-local reuse must never preserve access after a subsequent revocation.
  expect((await narrowRead()).cards[0]?.links).toHaveLength(8);
  expect((await read(anna)).find((card) => card.id === source.id)?.links).toHaveLength(8);
});
