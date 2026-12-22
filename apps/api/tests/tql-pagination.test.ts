import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { SearchResult, Ticket, TicketSummary } from "@yourtask/contracts";
import { createTestApp, csrf, seedFieldValues, signIn } from "./helpers.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql.js";
import { SearchBatch } from "../src/tickets/search-queue.js";
import { createRestartableTestFixture } from "./database-fixture.js";
import { openDatabase } from "../src/db/index.js";
import Sqlite from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let app: FastifyInstance;
let fixture: Awaited<ReturnType<typeof createRestartableTestFixture>> | undefined;
let databaseDirectory: string | undefined;
afterEach(async () => {
  try {
    await app?.close();
  } finally {
    await fixture?.close();
  }
  fixture = undefined;
  if (databaseDirectory) rmSync(databaseDirectory, { recursive: true, force: true });
  databaseDirectory = undefined;
});

test("reused pages account for local writes, other connections and rolled back transactions", async () => {
  databaseDirectory = mkdtempSync(join(tmpdir(), "yourtask-tql-pagination-"));
  const databasePath = join(databaseDirectory, "test.db");
  fixture = await createRestartableTestFixture();
  app = await fixture.createApp({ databasePath });
  const admin = (await signIn(app, { login: "admin" })).user;
  const me = (await admin.request("GET", "/api/v1/me")).json();
  const viewer = (await orm(app.db).select().from(users).where(eq(users.id, me.user.id)).get())!;
  const tickets = ticketService(app.db, "AOS");
  expect(await tickets.access.canReadAll(await tickets.access.context(viewer), new Set())).toBe(true);
  const service = tqlService(app.db, tickets);
  const query = await service.parse('text ~ "sharedfreshness"');
  const page = async () => await service.match(viewer, query, { page: { offset: 0, limit: 10 } });
  expect((await page()).total).toBe(0);
  expect((await page()).total).toBe(0);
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
  expect((await page()).ids).toEqual([ticket.id]);
  const separate = fixture.databaseUrl ? openDatabase(databasePath, fixture.databaseUrl) : new Sqlite(databasePath);
  try {
    await separate.prepare("UPDATE tickets SET title = 'outside change' WHERE id = ?").run(ticket.id);
  } finally {
    await separate.close();
  }
  expect(await page()).toMatchObject({ ids: [], total: 0 });
  const rolledBack = new Error("rollback");
  await expect(
    async () =>
      await app.db.transaction(async () => {
        await app.db.prepare("UPDATE tickets SET title = 'sharedfreshness' WHERE id = ?").run(ticket.id);
        expect(await page()).toMatchObject({ ids: [ticket.id], total: 1 });
        throw rolledBack;
      })(),
  ).rejects.toThrow(rolledBack);
  expect(await page()).toMatchObject({ ids: [], total: 0 });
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
  const viewer = (await orm(app.db).select().from(users).where(eq(users.id, me.user.id)).get())!;
  const tickets = ticketService(app.db, "AOS");
  const service = tqlService(app.db, tickets);
  const compare = async (q = 'text ~ "Page" order by created asc') => {
    const all = await service.match(viewer, await service.parse(q), {});
    for (const offset of [0, 1, 4, 9]) {
      const response = await anna.request("GET", `/api/v1/search?q=${encodeURIComponent(q)}&limit=2&offset=${offset}`);
      expect(response.statusCode, response.body).toBe(200);
      const result = response.json() as SearchResult<TicketSummary>;
      expect(result.total).toBe(all.ids.length);
      expect(result.items.map(({ id }) => id)).toEqual(all.ids.slice(offset, offset + 2));
    }
  };
  expect(await tickets.access.canReadAll(await tickets.access.context(viewer), new Set())).toBe(true);
  await compare();
  await compare('text ~ "Page"');
  const field = (await app.db.prepare("SELECT id, key FROM ticket_fields WHERE key = 'estimate_days'").get()) as {
    id: string;
    key: string;
  };
  await seedFieldValues(app, created[0]!.id, { estimate_days: 5 });
  await compare("estimate_days = 5");
  const masked = await admin.request(
    "PUT",
    `/api/v1/access/masks/${field.id}`,
    { profileIds: ["profile-member"] },
    headers,
  );
  expect(masked.statusCode, masked.body).toBe(204);
  expect(await tickets.access.canReadAll(await tickets.access.context(viewer), new Set([field.key]))).toBe(false);
  await compare("estimate_days = 5");
  const maskedResult = await service.search(viewer, { q: "estimate_days = 5" });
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
  await compare('text ~ "Page"');
  expect(await tickets.access.canReadAll(await tickets.access.context(viewer), new Set())).toBe(false);
  await compare();
  // Removing the global view grant must immediately disable the proof, without a stale permission cache.
  await app.db.prepare("DELETE FROM access_grants WHERE subject_kind = 'everyone'").run();
  expect(await tickets.access.canReadAll(await tickets.access.context(viewer), new Set())).toBe(false);
  await compare();
});

test("concurrent searches keep per-person exceptions, me() and counts after a visibility change", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  const viewer = async (login: string) => {
    const user = (await signIn(app, { login })).user;
    const id = (await user.request("GET", "/api/v1/me")).json().user.id;
    return (await orm(app.db).select().from(users).where(eq(users.id, id)).get())!;
  };
  const anna = await viewer("anna");
  const ben = await viewer("ben");
  const tickets = ticketService(app.db, "AOS");
  const service = tqlService(app.db, tickets);
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    {
      typeId: "type-story",
      spaceId: "space-production",
      title: "batchvisibility",
    },
    headers,
  );
  expect(created.statusCode, created.body).toBe(201);
  const story = created.json() as Ticket;
  const patch = await admin.request(
    "PATCH",
    `/api/v1/tickets/${story.key}`,
    {
      version: story.version,
      people: { assigneeIds: [anna.id] },
    },
    headers,
  );
  expect(patch.statusCode, patch.body).toBe(200);
  const together = async (q: string, totals: number[]) => {
    const query = await service.parse(q);
    const batch = app.db.dialect === "postgres" ? new SearchBatch() : undefined;
    const viewers = [anna, ben, anna];
    const spy = vi.spyOn(app.db, "prepare");
    // On a one-ticket database a page may finish before the next request
    // compiles. Synchronize just before the scan, retaining the actual scopes.
    const ready = Promise.withResolvers<void>();
    let arrived = 0;
    const real = tickets.access.sqlReadScope;
    const scopes = vi.spyOn(tickets.access, "sqlReadScope").mockImplementation(async (...args) => {
      const scope = await real(...args);
      if (batch) {
        if (++arrived === 3) ready.resolve();
        await ready.promise;
      }
      return scope;
    });
    try {
      const results = await Promise.all(
        viewers.map((person) => service.match(person, query, { page: { offset: 0, limit: 100 }, batch })),
      );
      expect(results.map((page) => page.total)).toEqual(totals);
      expect(results.map((page) => page.ids)).toEqual(totals.map((n) => (n ? [story.id] : [])));
      // Ben can additionally read Core, so the two Anna requests may
      // share one page but Ben's SQL must be independent.
      if (batch) {
        const pages = spy.mock.calls.filter(([sql]) => sql.includes("count(*) OVER () AS total"));
        expect(pages).toHaveLength(2);
        for (const [sql] of pages) expect(sql).toContain("SELECT t.number, count(*) OVER");
      }
    } finally {
      spy.mockRestore();
      scopes.mockRestore();
    }
    const pages = await Promise.all(viewers.map((person) => service.search(person, { q })));
    expect(pages.map((page) => page.total)).toEqual(totals);
    expect(pages.map((page) => page.items.map((item) => item.id))).toEqual(totals.map((n) => (n ? [story.id] : [])));
  };
  await together("batchvisibility", [1, 1, 1]);
  await together('text ~ "batchvisibility" and assignee = me()', [1, 0, 1]);
  const restrict = await admin.request(
    "PUT",
    `/api/v1/tickets/${story.key}/visibility`,
    {
      version: patch.json().version,
      visibility: "hidden",
      allow: [{ kind: "person", id: ben.id }],
    },
    headers,
  );
  expect(restrict.statusCode, restrict.body).toBe(200);
  await together("batchvisibility", [0, 1, 0]);
  const revoke = await admin.request(
    "PUT",
    `/api/v1/tickets/${story.key}/visibility`,
    {
      version: restrict.json().version,
      visibility: "hidden",
      allow: [],
    },
    headers,
  );
  expect(revoke.statusCode, revoke.body).toBe(200);
  await together("batchvisibility", [0, 0, 0]);
});
