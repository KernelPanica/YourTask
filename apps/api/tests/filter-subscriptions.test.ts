import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { filterSubscriptions } from "../src/tql/subscriptions.js";
import { tqlService } from "../src/tickets/tql.js";
import { ticketService } from "../src/tickets/service.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
const send = async (user: Client, method: string, path: string, body?: unknown) =>
  user.request(method, path, body, await csrf(user));
const scan = () => filterSubscriptions(app.db, tqlService(app.db, ticketService(app.db, "AOS"))).scan();
async function create(title: string) {
  const spaces = (await admin.request("GET", "/api/v1/spaces")).json().items;
  const types = (await admin.request("GET", "/api/v1/ticket-types")).json().items;
  const response = await send(admin, "POST", "/api/v1/tickets", {
    spaceId: spaces.find((s: { slug: string }) => s.slug === "production").id,
    typeId: types.find((t: { key: string }) => t.key === "story").id,
    title,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}
async function filter(query = "priority = highest") {
  const response = await send(admin, "POST", "/api/v1/filters", { name: "Urgent tickets", query });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}
const queued = () =>
  app.db.prepare("SELECT * FROM event_queue WHERE kind = 'filter_matched' AND channel = 'bell'").all() as {
    payload: string;
  }[];
const urgent = (ticket: { id: string }) =>
  app.db.prepare("UPDATE tickets SET priority = 'highest' WHERE id = ?").run(ticket.id);

test("subscription seeds existing matches, groups newcomers and durably deduplicates across scans", async () => {
  const old = await create("Already urgent");
  urgent(old);
  const saved = await filter();
  const path = `/api/v1/filters/${saved.id}/subscription`;
  expect((await admin.request("GET", path)).json()).toEqual({ enabled: false });
  expect((await send(admin, "PUT", path)).json()).toEqual({ enabled: true });
  expect((await send(admin, "PUT", path)).json()).toEqual({ enabled: true });
  scan();
  expect(queued()).toHaveLength(0);
  const first = await create("New urgent 1");
  const second = await create("New urgent 2");
  urgent(first);
  urgent(second);
  scan();
  expect(queued()).toHaveLength(1);
  expect(
    JSON.parse(queued()[0]!.payload)
      .entries.map((e: { ticketId: string }) => e.ticketId)
      .sort(),
  ).toEqual([first.id, second.id].sort());
  scan(); // A fresh service instance emulates worker restart; seen identities live in SQLite.
  expect(queued()).toHaveLength(1);
  app.db.prepare("UPDATE tickets SET priority = 'normal' WHERE id = ?").run(first.id);
  scan();
  urgent(first);
  scan();
  expect(queued()).toHaveLength(1);
  const listed = (await admin.request("GET", "/api/v1/filters")).json().items;
  expect(listed.find((f: { id: string }) => f.id === saved.id).subscribed).toBe(true);
  expect((await send(admin, "DELETE", path)).json()).toEqual({ enabled: false });
  urgent(await create("After opt-out"));
  scan();
  expect(queued()).toHaveLength(1);
});

test("personal saved filter subscriptions are isolated to their owner", async () => {
  const saved = await filter();
  const anna = (await signIn(app, { login: "anna" })).user;
  const path = `/api/v1/filters/${saved.id}/subscription`;
  for (const method of ["GET", "PUT", "DELETE"]) {
    const response = method === "GET" ? await anna.request(method, path) : await send(anna, method, path);
    expect(response.statusCode).toBe(404);
  }
});

test("query edits silently establish a new baseline and deactivated recipients receive no new matches", async () => {
  const saved = await filter();
  await send(admin, "PUT", `/api/v1/filters/${saved.id}/subscription`);
  const before = app.db.prepare("SELECT id FROM filter_subscriptions WHERE filter_id = ?").get(saved.id) as {
    id: string;
  };
  await create("Previously normal");
  await send(admin, "PUT", `/api/v1/filters/${saved.id}`, { name: saved.name, query: "priority = normal" });
  scan();
  expect(queued()).toHaveLength(0);
  const after = app.db.prepare("SELECT id FROM filter_subscriptions WHERE filter_id = ?").get(saved.id) as {
    id: string;
  };
  expect(after.id).not.toBe(before.id);
  await create("Normal newcomer");
  scan();
  expect(queued()).toHaveLength(1);
  await create("Another normal newcomer");
  app.db
    .prepare(
      "UPDATE users SET deactivated_at = ? WHERE id = (SELECT user_id FROM filter_subscriptions WHERE filter_id = ?)",
    )
    .run(Date.now(), saved.id);
  scan();
  expect(queued()).toHaveLength(1);
});

test("worker checks subscriber ticket rights and stops when a shared filter becomes private", async () => {
  const anna = (await signIn(app, { login: "anna" })).user;
  const publicTicket = await create("Visible urgent");
  const hidden = await create("Hidden urgent");
  const titleOnly = await create("Title only urgent");
  const savedResponse = await send(admin, "POST", "/api/v1/filters", {
    name: "Shared urgent",
    query: "priority = highest",
    shared: true,
    spaceId: publicTicket.spaceId,
  });
  expect(savedResponse.statusCode, savedResponse.body).toBe(201);
  const saved = savedResponse.json();
  const path = `/api/v1/filters/${saved.id}/subscription`;
  expect((await send(anna, "PUT", path)).statusCode).toBe(200);
  for (const [ticket, visibility] of [
    [hidden, "hidden"],
    [titleOnly, "title_only"],
  ] as const) {
    const response = await send(admin, "PUT", `/api/v1/tickets/${ticket.key}/visibility`, {
      version: ticket.version,
      visibility,
    });
    expect(response.statusCode, response.body).toBe(200);
  }
  urgent(hidden);
  urgent(titleOnly);
  urgent(publicTicket);
  scan();
  expect(queued()).toHaveLength(1);
  expect(JSON.parse(queued()[0]!.payload).entries.map((e: { ticketId: string }) => e.ticketId)).toEqual([
    publicTicket.id,
  ]);
  await send(admin, "PUT", `/api/v1/filters/${saved.id}`, { name: saved.name, query: saved.query, shared: false });
  urgent(await create("Urgent after filter access loss"));
  scan();
  expect(queued()).toHaveLength(1);
  expect((await anna.request("GET", path)).statusCode).toBe(404);
});

test("more than 500 new matches remain pending for subsequent scans", async () => {
  const template = await create("Template");
  const saved = await filter();
  await send(admin, "PUT", `/api/v1/filters/${saved.id}/subscription`);
  const original = app.db.prepare("SELECT * FROM tickets WHERE id = ?").get(template.id) as Record<string, unknown>;
  const columns = Object.keys(original);
  const insert = app.db.prepare(
    `INSERT INTO tickets (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
  );
  app.db.transaction(() => {
    for (let i = 0; i < 501; i++) {
      const row: Record<string, unknown> = {
        ...original,
        id: `subscription-bulk-${i}`,
        number: 10000 + i,
        key: `AOS-${10000 + i}`,
        priority: "highest",
      };
      insert.run(...columns.map((column) => row[column]));
    }
  })();
  expect(scan().matched).toBe(500);
  expect(queued()).toHaveLength(1);
  expect(JSON.parse(queued()[0]!.payload).entries).toHaveLength(500);
  expect(scan().matched).toBe(1);
  expect(queued()).toHaveLength(2);
  expect(scan().matched).toBe(0);
});
