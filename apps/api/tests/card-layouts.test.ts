import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Space, TicketField, TicketType } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance;
afterEach(async () => app?.close());
test("card field groups inherit by type and override by space with permissions and optimistic versions", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const get = async <T>(path: string) => (await admin.request("GET", path)).json() as T;
  const types = (await get<{ items: TicketType[] }>("/api/v1/ticket-types")).items;
  const type = types.find((item) => item.key === "story")!;
  const fields = (await get<{ items: TicketField[] }>("/api/v1/fields")).items.filter((field) =>
    type.fieldIds.includes(field.id),
  );
  const space = (await get<{ items: Space[] }>("/api/v1/spaces")).items.find((item) => item.slug === "core")!;
  const path = `/api/v1/ticket-types/${type.id}/card-layout`;
  const save = async (client: Client, url: string, version: number, groups: unknown) =>
    client.request("PUT", url, { version, groups }, await csrf(client));
  const groups = [{ id: "work", name: "Work", fieldKeys: [fields[0]!.key], collapsed: true }];
  expect((await save(admin, path, 0, groups)).statusCode).toBe(200);
  expect((await get<{ groups: unknown }>(path)).groups).toEqual(groups);
  const scoped = `${path}?spaceId=${space.id}`;
  expect(await get(scoped)).toMatchObject({ groups, inherited: true, version: 0 });
  expect((await save(admin, scoped, 0, [{ ...groups[0], name: "Space work" }])).statusCode).toBe(200);
  expect((await save(admin, scoped, 0, groups)).statusCode).toBe(409);
  expect((await save(admin, scoped, 1, [{ ...groups[0], fieldKeys: ["nonexistent"] }])).statusCode).toBe(400);
  const member = (await signIn(app, { login: "anna" })).user;
  expect((await save(member, path, 1, groups)).statusCode).toBe(403);
});
