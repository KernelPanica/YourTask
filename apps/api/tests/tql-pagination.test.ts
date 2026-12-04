import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { SearchResult, Ticket, TicketSummary } from "@yourtask/contracts";
import { createTestApp, csrf, signIn } from "./helpers.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql.js";
import Sqlite from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let app: FastifyInstance;
let databaseDirectory: string | undefined;
afterEach(async () => {
  await app?.close();
  if (databaseDirectory) rmSync(databaseDirectory, { recursive: true, force: true });
  databaseDirectory = undefined;
});

test("reused pages account for local writes, other connections and rolled back transactions", async () => {
  databaseDirectory = mkdtempSync(join(tmpdir(), "yourtask-tql-pagination-"));
  const databasePath = join(databaseDirectory, "test.db");
  app = await createTestApp({ databasePath });
  const admin = (await signIn(app, { login: "admin" })).user;
  const me = (await admin.request("GET", "/api/v1/me")).json();
  const viewer = orm(app.db).select().from(users).where(eq(users.id, me.user.id)).get()!;
  const tickets = ticketService(app.db, "AOS");
  expect(tickets.access.canReadAll(tickets.access.context(viewer), new Set())).toBe(true);
  const service = tqlService(app.db, tickets);
  const query = service.parse('text ~ "sharedfreshness"');
  const page = () => service.match(viewer, query, { page: { offset: 0, limit: 10 } });
  expect(page().total).toBe(0);
  expect(page().total).toBe(0);
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    {
      typeId: "type-story",
      spaceId: "space-production",
      title: "sharedfreshness",
    },
    await csrf(admin),
  );
  expect(created.statusCode).toBe(201);
  const ticket = created.json() as Ticket;
  expect(page().ids).toEqual([ticket.id]);
  const separate = new Sqlite(databasePath);
  try {
    separate.prepare("UPDATE tickets SET title = 'outside change' WHERE id = ?").run(ticket.id);
  } finally {
    separate.close();
  }
  expect(page()).toMatchObject({ ids: [], total: 0 });
  const rolledBack = new Error("rollback");
  expect(() =>
    app.db.transaction(() => {
      app.db.prepare("UPDATE tickets SET title = 'sharedfreshness' WHERE id = ?").run(ticket.id);
      expect(page()).toMatchObject({ ids: [ticket.id], total: 1 });
      throw rolledBack;
    })(),
  ).toThrow(rolledBack);
  expect(page()).toMatchObject({ ids: [], total: 0 });
});

test("SQL pagination preserves the complete matcher count, order and ACL after permission changes", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const anna = (await signIn(app, { login: "anna" })).user;
  const headers = await csrf(admin);
  const created: Ticket[] = [];
  for (const title of ["Page alpha", "Page beta", "Page gamma", "Page delta"]) {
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
    created.push(response.json() as Ticket);
  }
  const me = (await anna.request("GET", "/api/v1/me")).json();
  const viewer = orm(app.db).select().from(users).where(eq(users.id, me.user.id)).get()!;
  const tickets = ticketService(app.db, "AOS");
  const service = tqlService(app.db, tickets);
  const compare = async (q = 'text ~ "Page" order by created asc') => {
    const all = service.match(viewer, service.parse(q), {});
    for (const offset of [0, 1, 4, 9]) {
      const response = await anna.request("GET", `/api/v1/search?q=${encodeURIComponent(q)}&limit=2&offset=${offset}`);
      expect(response.statusCode, response.body).toBe(200);
      const result = response.json() as SearchResult<TicketSummary>;
      expect(result.total).toBe(all.ids.length);
      expect(result.items.map(({ id }) => id)).toEqual(all.ids.slice(offset, offset + 2));
    }
  };
  expect(tickets.access.canReadAll(tickets.access.context(viewer), new Set())).toBe(true);
  await compare();
  const field = app.db.prepare("SELECT id, key FROM ticket_fields WHERE key = 'estimate_days'").get() as {
    id: string;
    key: string;
  };
  app.db
    .prepare("UPDATE tickets SET field_values = json_set(field_values, '$.estimate_days', 5) WHERE id = ?")
    .run(created[0]!.id);
  await compare("estimate_days = 5");
  const masked = await admin.request(
    "PUT",
    `/api/v1/access/masks/${field.id}`,
    { profileIds: ["profile-member"] },
    headers,
  );
  expect(masked.statusCode, masked.body).toBe(204);
  expect(tickets.access.canReadAll(tickets.access.context(viewer), new Set([field.key]))).toBe(false);
  await compare("estimate_days = 5");
  const maskedResult = service.search(viewer, { q: "estimate_days = 5" });
  expect(maskedResult.total).toBe(0);
  await admin.request("PUT", `/api/v1/access/masks/${field.id}`, { profileIds: [] }, headers);
  const hidden = created[1]!;
  const visibility = await admin.request(
    "PUT",
    `/api/v1/tickets/${hidden.key}/visibility`,
    {
      version: hidden.version,
      visibility: "hidden",
    },
    headers,
  );
  expect(visibility.statusCode, visibility.body).toBe(200);
  expect(tickets.access.canReadAll(tickets.access.context(viewer), new Set())).toBe(false);
  await compare();
  // Removing the global view grant must immediately disable the proof, without a stale permission cache.
  app.db.prepare("DELETE FROM access_grants WHERE subject_kind = 'everyone'").run();
  expect(tickets.access.canReadAll(tickets.access.context(viewer), new Set())).toBe(false);
  await compare();
});
