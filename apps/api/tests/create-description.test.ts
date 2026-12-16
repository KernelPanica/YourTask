import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board, Space, Ticket, TicketType } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());

async function post(url: string, body: unknown) {
  return admin.request("POST", url, body, await csrf(admin));
}

test("space and board creation persist descriptions and keep template defaults when omitted", async () => {
  const { items: spaces } = (await admin.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>();
  const { items: types } = (await admin.request("GET", "/api/v1/ticket-types")).json<{ items: TicketType[] }>();
  const spaceId = spaces.find((space) => space.slug === "core")!.id;
  const typeId = types.find((type) => type.key === "story")!.id;
  const boardResponse = await post("/api/v1/boards", { name: "Description check", query: "", spaceId });
  expect(boardResponse.statusCode, boardResponse.body).toBe(201);
  const board = boardResponse.json<Board>();
  for (const url of ["/api/v1/tickets", `/api/v1/boards/${board.id}/tickets`]) {
    const base = { spaceId, typeId, title: "Description check", templateId: "template-story" };
    const unwrap = (response: Awaited<ReturnType<typeof post>>) => {
      expect(response.statusCode, response.body).toBe(201);
      const body = response.json();
      return (body.ticket ?? body) as Ticket;
    };
    const fromTemplate = unwrap(await post(url, base));
    expect(fromTemplate.description).toContain("## Критерии приёмки");
    const description = "Первая строка\nВторая строка";
    const custom = unwrap(await post(url, { ...base, description }));
    expect(custom.description).toBe(description);
    expect(custom.checklist.map((item) => item.text)).toEqual(fromTemplate.checklist.map((item) => item.text));
    const stored = (await admin.request("GET", `/api/v1/tickets/${custom.key}`)).json<Ticket>();
    expect(stored.description).toBe(description);
    expect(unwrap(await post(url, { ...base, description: "" })).description).toBe("");
    expect(unwrap(await post(url, { ...base, description: "x".repeat(100_000) })).description).toHaveLength(100_000);
    for (const invalid of [{ text: "invalid" }, "x".repeat(100_001)]) {
      expect((await post(url, { ...base, description: invalid })).statusCode).toBe(400);
    }
  }
});
