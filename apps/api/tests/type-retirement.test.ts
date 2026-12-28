import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket, TicketType, Space } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance;
afterEach(async () => app?.close());
test("retirement is previewed, explicit and reversible; existing tickets and history stay unchanged", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const get = async <T>(path: string) => (await admin.request("GET", path)).json() as T;
  const send = async (client: Client, path: string, body: unknown) =>
    client.request("POST", path, body, await csrf(client));
  const types = (await get<{ items: TicketType[] }>("/api/v1/ticket-types")).items;
  const source = types.find((type) => type.key === "build")!;
  const target = types.find((type) => type.key === "epic")!;
  const space = (await get<{ items: Space[] }>("/api/v1/spaces")).items.find((item) => item.slug === "core")!;
  const create = () =>
    send(admin, "/api/v1/tickets", { typeId: source.id, spaceId: space.id, title: "Synthetic preserved build" });
  const created = await create();
  expect(created.statusCode, created.body).toBe(201);
  const ticket = created.json() as Ticket;
  const history = await get(`/api/v1/tickets/${ticket.key}/history`);
  const path = `/api/v1/ticket-types/${source.id}`;
  type Preview = { version: number; previewToken: string; creationEnabled: boolean; tickets: { total: number } };
  const preview = await get<Preview>(`${path}/retirement-preview?targetTypeId=${target.id}`);
  expect(preview.creationEnabled).toBe(true);
  expect(preview.tickets.total).toBeGreaterThan(0);
  expect((await get<Ticket>(`/api/v1/tickets/${ticket.key}`)).version).toBe(ticket.version);
  const member = (await signIn(app, { login: "anna" })).user;
  const input = {
    version: preview.version,
    previewToken: preview.previewToken,
    targetTypeId: target.id,
    creationDisabled: true,
  };
  expect((await send(member, `${path}/retirement`, input)).statusCode).toBe(403);
  const retired = await send(admin, `${path}/retirement`, input);
  expect(retired.statusCode, retired.body).toBe(200);
  expect((await create()).statusCode).toBe(409);
  const catalogue = await get<{ items: TicketType[] }>("/api/v1/ticket-types");
  expect(catalogue.items.find((item) => item.id === source.id)?.creationEnabled).toBe(false);
  expect(await get(`/api/v1/tickets/${ticket.key}/history`)).toEqual(history);
  expect((await get<Ticket>(`/api/v1/tickets/${ticket.key}`)).typeId).toBe(source.id);
  expect((await send(admin, `${path}/retirement`, input)).statusCode).toBe(409);
  const next = retired.json() as Preview;
  expect(
    (
      await send(admin, `${path}/retirement`, {
        version: next.version,
        previewToken: next.previewToken,
        targetTypeId: target.id,
        creationDisabled: false,
      })
    ).statusCode,
  ).toBe(200);
  expect((await create()).statusCode).toBe(201);
});
