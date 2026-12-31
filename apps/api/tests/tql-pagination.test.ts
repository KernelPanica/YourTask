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
    const batch = new SearchBatch();
    const viewers = [anna, ben, anna];
    const spy = vi.spyOn(app.db, "prepare");
    // On a one-ticket database a page may finish before the next request
    // compiles. Synchronize just before the scan, retaining the actual scopes.
    const ready = Promise.withResolvers<void>();
    let arrived = 0;
    const real = tickets.access.sqlReadScope;
    const scopes = vi.spyOn(tickets.access, "sqlReadScope").mockImplementation(async (...args) => {
      const scope = await real(...args);
      if (++arrived === 3) ready.resolve();
      await ready.promise;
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
      const pages = spy.mock.calls.filter(([sql]) => sql.includes("count(*) OVER () AS total"));
      expect(pages).toHaveLength(2);
      for (const [sql] of pages) expect(sql).toContain("SELECT t.number, count(*) OVER");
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

test("person-group membership inside OR retains negative/missing semantics and current hidden-card ACL", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const anna = (await signIn(app, { login: "anna" })).user;
  const headers = await csrf(admin);
  const people = (await admin.request("GET", "/api/v1/people")).json().items as {
    id: string;
    catalog?: { username?: string };
  }[];
  const benId = people.find((p) => p.catalog?.username === "ben")!.id;
  const annaId = people.find((p) => p.catalog?.username === "anna")!.id;
  for (const [path, name, key] of [
    ["guilds", "Pagination membership guild", "PageGuild"],
    ["feature-teams", "Pagination membership team", "PageTeam"],
  ]) {
    const response = await admin.request("POST", `/api/v1/${path}`, { name, key, memberIds: [benId] }, headers);
    expect(response.statusCode, response.body).toBe(201);
  }
  const cards: Ticket[] = [];
  for (const title of ["Matching member", "Other member", "Missing people", "Later hidden member"]) {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      { spaceId: "space-production", typeId: "type-task", title },
      headers,
    );
    expect(response.statusCode, response.body).toBe(201);
    cards.push(response.json());
  }
  for (const [index, personId] of [
    [0, benId],
    [1, annaId],
    [3, benId],
  ] as const) {
    for (const role of ["assignee", "watcher", "tester", "customer"]) {
      await app.db
        .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES(?,?,?,0)")
        .run(cards[index]!.id, personId, role);
    }
  }
  const scope = `key in (${cards.map((c) => c.key).join(", ")})`;
  const found = async (q: string) => {
    const response = await anna.request("GET", `/api/v1/search?q=${encodeURIComponent(`${scope} and (${q})`)}&limit=1`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as SearchResult<TicketSummary>;
  };
  for (const role of ["assignee", "watcher", "reviewer", "customer"]) {
    for (const [part, group] of [
      ["guild", "PageGuild"],
      ["team", "PageTeam"],
    ]) {
      const positive = await found(`key = ${cards[2]!.key} or ${role}.${part} = ${group}`);
      expect(positive.total).toBe(3);
      expect(positive.items.map((t) => t.key)).toEqual([cards[3]!.key]);
      const negative = await found(`${role}.${part} != ${group}`);
      expect(negative.total).toBe(2); // A missing person must remain a non-member, not SQL NULL.
      expect(negative.items.map((t) => t.key)).toEqual([cards[2]!.key]);
    }
  }
  const hidden = await admin.request(
    "PUT",
    `/api/v1/tickets/${cards[3]!.key}/visibility`,
    { version: cards[3]!.version, visibility: "hidden", allow: [] },
    headers,
  );
  expect(hidden.statusCode, hidden.body).toBe(200);
  const after = await found(`key = ${cards[2]!.key} or assignee.guild = PageGuild`);
  expect(after.total).toBe(2);
  expect(after.items.map((t) => t.key)).toEqual([cards[2]!.key]);
  expect(JSON.stringify(after.items)).not.toContain(cards[3]!.title);
  expect(JSON.stringify(after.items)).not.toContain(cards[3]!.key);
});

test("canonical text pagination excludes redirect sources while retaining exact totals and offsets", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  const created: Ticket[] = [];
  for (let i = 0; i < 3; i++) {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      {
        spaceId: "space-production",
        typeId: "type-story",
        title: "canonicalpaginationprobe " + i,
      },
      headers,
    );
    expect(response.statusCode, response.body).toBe(201);
    created.push(response.json());
  }
  const search = async (offset: number) => {
    const response = await admin.request(
      "GET",
      "/api/v1/search?q=" + encodeURIComponent('text ~ "canonicalpaginationprobe"') + "&limit=1&offset=" + offset,
    );
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as SearchResult<TicketSummary>;
  };
  expect((await search(0)).total).toBe(3);
  const viewer = (await admin.request("GET", "/api/v1/me")).json().user.id;
  await app.db
    .prepare("INSERT INTO ticket_redirects(source_id,target_id,created_by,created_at) VALUES(?,?,?,1)")
    .run(created[1]!.id, created[0]!.id, viewer);
  for (const [offset, expected] of [
    [0, created[2]!.id],
    [1, created[0]!.id],
    [2, undefined],
  ] as const) {
    const page = await search(offset);
    expect(page.total).toBe(2);
    expect(page.items.map(({ id }) => id)).toEqual(expected ? [expected] : []);
  }
});

test("text pages preserve normalized literals, comment deletion and redirected aliases", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  const cards: Ticket[] = [];
  for (const title of ["Literal %_! ДЁРГАЕТСЯ", "oldcanonicalprobe"]) {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      { spaceId: "space-production", typeId: "type-story", title },
      headers,
    );
    expect(response.statusCode, response.body).toBe(201);
    cards.push(response.json());
  }
  const [master, source] = cards as [Ticket, Ticket];
  const actor = (await admin.request("GET", "/api/v1/me")).json().user.id;
  await app.db
    .prepare("INSERT INTO import_ticket_aliases(ticket_id,alias) VALUES(?,?)")
    .run(source.id, "redirectedaliasneedle");
  await app.db
    .prepare("INSERT INTO ticket_redirects(source_id,target_id,created_by,created_at) VALUES(?,?,?,1)")
    .run(source.id, master.id, actor);
  const comment = await admin.request(
    "POST",
    `/api/v1/tickets/${master.key}/comments`,
    { body: "commentonlyneedle" },
    headers,
  );
  expect(comment.statusCode, comment.body).toBe(201);
  const find = async (q: string) => {
    const response = await admin.request("GET", "/api/v1/search?q=" + encodeURIComponent(q) + "&limit=1");
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as SearchResult<TicketSummary>;
  };
  for (const expression of [
    `key = ${master.key} or key = ${source.key}`,
    'key = "RedirectedAliasNeedle"',
    `key in ("${master.key}", "redirectedaliasneedle")`,
  ]) {
    const result = await find(expression);
    expect(result.total, expression).toBe(1);
    expect(
      result.items.map((row) => row.id),
      expression,
    ).toEqual([master.id]);
  }
  expect((await find(`key = ${master.key} and key not in ("redirectedaliasneedle")`)).total).toBe(0);
  expect((await find(`key = ${master.key} and key != ${source.key}`)).total).toBe(0);
  for (const term of ["дергается", "%_!", "commentonlyneedle", "redirectedaliasneedle"]) {
    const result = await find("text ~ " + JSON.stringify(term));
    expect(result.total, term).toBe(1);
    expect(
      result.items.map((x) => x.id),
      term,
    ).toEqual([master.id]);
  }
  expect((await find('text ~ "дергается" and key = "' + source.key + '"')).items.map((x) => x.id)).toEqual([master.id]);
  expect((await find('text ~ "дергается" and key != "' + master.key + '"')).total).toBe(0);
  await app.db.prepare("UPDATE ticket_comments SET deleted_at=1 WHERE id=?").run(comment.json().id);
  expect((await find('text ~ "commentonlyneedle"')).total).toBe(0);
});
