import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn } from "./helpers.js";
import { ticketService } from "../src/tickets/service.js";

let app: FastifyInstance;
afterEach(async () => app?.close());

test("appending a root preserves fractional positions and ignores deleted tickets and children", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  const create = async (parentKey?: string) => {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      {
        spaceId: "space-production",
        typeId: parentKey ? "type-task" : "type-story",
        title: "Position fixture",
        parentKey,
      },
      headers,
    );
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as Ticket;
  };
  const first = await create();
  const last = await create();
  const child = await create(first.key);
  const removed = await create();
  const setPosition = app.db.prepare("UPDATE tickets SET root_position = ?, deleted_at = ? WHERE id = ?");
  await setPosition.run(-2.5, null, first.id);
  await setPosition.run(4.25, null, last.id);
  await setPosition.run(999, null, child.id);
  await setPosition.run(9999, 1, removed.id);
  const numbering = ticketService(app.db, "AOS").numbering;
  expect(await numbering.rootPosition("space-production")).toBe(5.25);
  expect(await numbering.rootPosition("space-production", first.id)).toBe(-3);
  expect(await numbering.rootPosition("space-production", "missing")).toBe(5.25);
  await app.db.prepare("UPDATE tickets SET root_position = NULL WHERE id IN (?, ?)").run(first.id, last.id);
  expect(await numbering.rootPosition("space-production")).toBe(1);
  expect(await numbering.rootPosition("space-core")).toBe(1);
});
