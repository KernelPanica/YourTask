import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AppNotification, Ticket } from "@yourtask/contracts";
import { notifier } from "../src/notifications/service.js";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

const credentials = "/api/v1/me/bot-notification-credentials";
const feed = "/api/v1/integrations/bot/notifications";
let app: FastifyInstance;
let admin: Client;
let anna: Client;
let annaId: string;
let annaSubject: string;

beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
  annaId = (await anna.request("GET", "/api/v1/me")).json().user.id as string;
  annaSubject = (
    app.db.prepare("SELECT yourspace_subject FROM users WHERE id = ?").get(annaId) as { yourspace_subject: string }
  ).yourspace_subject;
});
afterEach(async () => app?.close());

async function mutate(user: Client, method: string, url: string, body?: unknown) {
  return user.request(method, url, body, await csrf(user));
}

async function issue(user: Client) {
  const response = await mutate(user, "POST", credentials);
  expect(response.statusCode).toBe(201);
  const body = response.json() as { token: string; scope: string; expiresAt: string };
  expect(body.scope).toBe("notifications:read");
  expect(typeof body.token).toBe("string");
  expect(body.token.length).toBeGreaterThan(24);
  expect(Number.isFinite(Date.parse(body.expiresAt))).toBe(true);
  expect(response.headers["cache-control"]).toContain("no-store");
  return body.token;
}

async function read(token: string, query = "") {
  return app.inject({ method: "GET", url: feed + query, headers: { authorization: `Bearer ${token}` } });
}

type Page = { subject: string; items: AppNotification[]; nextCursor: string; hasMore: boolean };
async function page(token: string, query = "") {
  const response = await read(token, query);
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toContain("no-store");
  const body = response.json() as Page;
  expect(typeof body.subject).toBe("string");
  expect(body.subject.length).toBeGreaterThan(0);
  expect(typeof body.nextCursor).toBe("string");
  expect(typeof body.hasMore).toBe("boolean");
  return body;
}

async function makeTicket(title: string) {
  const response = await mutate(admin, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title,
  });
  expect(response.statusCode).toBe(201);
  return response.json() as Ticket;
}

function notify(ticketId: string, recipient = annaId, to = "To Do") {
  notifier(app.db).publish({
    kind: "status_changed",
    actorId: null,
    recipients: [recipient],
    entries: [{ ticketId, from: "Backlog", to }],
  });
}

test("personal credentials need a normal session and CSRF, rotate, revoke, and never accept another recipient", async () => {
  expect((await app.inject({ method: "POST", url: credentials })).statusCode).toBe(401);
  expect((await anna.request("POST", credentials)).statusCode).toBe(403);
  expect((await anna.request("GET", feed)).statusCode).toBe(401);
  expect((await read("invalid")).statusCode).toBe(401);
  const first = await issue(anna);
  const stored = app.db
    .prepare("SELECT token_hash FROM bot_notification_credentials WHERE user_id = ?")
    .get(annaId) as {
    token_hash: string;
  };
  expect(stored.token_hash).not.toContain(first);
  const empty = await page(first);
  expect(empty.subject).toBe(annaSubject);
  expect(empty.items).toEqual([]);
  expect((await read(first, "?userId=another-user")).statusCode).toBe(400);
  expect((await read(first, "?limit=101")).statusCode).toBe(400);
  const invalidCursor = await read(first, "?cursor=invalid");
  expect(invalidCursor.statusCode).toBe(400);
  expect(invalidCursor.json()).toMatchObject({ code: "invalid_cursor" });
  const rotated = await issue(anna);
  expect(rotated).not.toBe(first);
  expect((await read(first)).statusCode).toBe(401);
  expect((await read(rotated)).statusCode).toBe(200);
  expect((await page(rotated, `?cursor=${encodeURIComponent(empty.nextCursor)}`)).subject).toBe(annaSubject);
  const otherEndpoint = await app.inject({
    method: "GET",
    url: "/api/v1/notifications",
    headers: { authorization: `Bearer ${rotated}` },
  });
  expect(otherEndpoint.statusCode).toBe(401);
  expect((await mutate(anna, "DELETE", credentials)).statusCode).toBe(204);
  expect((await read(rotated)).statusCode).toBe(401);
});

test("view-as cannot issue or revoke another person's credential", async () => {
  const token = await issue(anna);
  const lens = await mutate(admin, "PUT", "/api/v1/me/lens", { kind: "person", id: annaId });
  expect(lens.statusCode).toBe(204);
  expect((await mutate(admin, "POST", credentials)).statusCode).toBe(403);
  expect((await mutate(admin, "DELETE", credentials)).statusCode).toBe(403);
  expect((await read(token)).statusCode).toBe(200);
});

test("the feed pages recipient changes and returns a revised live notification with the same id", async () => {
  const token = await issue(anna);
  const first = await makeTicket("First feed ticket");
  const second = await makeTicket("Second feed ticket");
  notify(first.id);
  notify(second.id);

  const initial = await page(token, "?limit=1");
  expect(initial.subject).toBe(annaSubject);
  expect(initial.items).toHaveLength(1);
  expect(initial.items[0]).toMatchObject({ read: false, tickets: [{ key: first.key, available: true }] });
  expect(initial.hasMore).toBe(true);
  const next = await page(token, `?limit=1&cursor=${encodeURIComponent(initial.nextCursor)}`);
  expect(next.items).toHaveLength(1);
  expect(next.items[0]).toMatchObject({ tickets: [{ key: second.key, available: true }] });
  expect(next.hasMore).toBe(false);
  const empty = await page(token, `?cursor=${encodeURIComponent(next.nextCursor)}`);
  expect(empty.items).toEqual([]);
  expect(empty.nextCursor).toBe(next.nextCursor);

  notify(first.id, annaId, "Creation");
  const updated = await page(token, `?cursor=${encodeURIComponent(empty.nextCursor)}`);
  expect(updated.items).toHaveLength(1);
  expect(updated.items[0]?.id).toBe(initial.items[0]?.id);
  expect(updated.items[0]?.entries.map((entry) => entry.to)).toEqual(["To Do", "Creation"]);
  expect(updated.items[0]?.read).toBe(false);
  const bell = (await anna.request("GET", "/api/v1/notifications")).json() as { items: AppNotification[] };
  expect(updated.items[0]).toEqual(bell.items.find((item) => item.id === initial.items[0]?.id));
  const marked = await mutate(anna, "POST", "/api/v1/notifications/read", { ids: [initial.items[0]?.id] });
  expect(marked.statusCode).toBe(204);
  const readUpdate = await page(token, `?cursor=${encodeURIComponent(updated.nextCursor)}`);
  expect(readUpdate.items[0]).toMatchObject({ id: initial.items[0]?.id, read: true });
  const afterRead = (await anna.request("GET", "/api/v1/notifications")).json() as { items: AppNotification[] };
  expect(readUpdate.items[0]).toEqual(afterRead.items.find((item) => item.id === initial.items[0]?.id));
});

test("every feed read applies current ticket visibility and does not expose another recipient's notifications", async () => {
  const token = await issue(anna);
  const own = await makeTicket("Ticket that becomes hidden");
  const other = await makeTicket("Another recipient's ticket");
  const adminId = (await admin.request("GET", "/api/v1/me")).json().user.id as string;
  const adminSubject = (
    app.db.prepare("SELECT yourspace_subject FROM users WHERE id = ?").get(adminId) as { yourspace_subject: string }
  ).yourspace_subject;
  notify(own.id);
  notify(other.id, adminId);
  const visible = await page(token);
  expect(visible.items).toHaveLength(1);
  expect(visible.items[0]?.tickets[0]).toMatchObject({ key: own.key, title: own.title, available: true });
  const adminToken = await issue(admin);
  expect((await page(adminToken)).subject).toBe(adminSubject);
  const foreignCursor = await read(adminToken, `?cursor=${encodeURIComponent(visible.nextCursor)}`);
  expect(foreignCursor.statusCode).toBe(400);
  expect(foreignCursor.json()).toMatchObject({ code: "invalid_cursor" });

  const current = (await admin.request("GET", `/api/v1/tickets/${own.key}`)).json() as Ticket;
  const hidden = await mutate(admin, "PUT", `/api/v1/tickets/${own.key}/visibility`, {
    version: current.version,
    visibility: "hidden",
    allow: [],
  });
  expect(hidden.statusCode).toBe(200);
  const reread = await page(token);
  const item = reread.items.find((entry) => entry.id === visible.items[0]?.id);
  expect(item?.tickets[0]).toEqual({ id: own.id, key: null, title: null, available: false });
  expect(item?.entries[0]).toMatchObject({ from: null, to: null, excerpt: null });
  expect(JSON.stringify(reread)).not.toContain(own.title);
  expect(JSON.stringify(reread)).not.toContain(other.title);
});

test("initial sync drains retained rows beyond the bell window despite tied timestamps and concurrent updates", async () => {
  const token = await issue(anna);
  const ticket = await makeTicket("Retained feed item");
  const payload = JSON.stringify({ entries: [{ ticketId: ticket.id }] });
  const insert = app.db.prepare(
    "INSERT INTO notifications (id, user_id, kind, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  app.db.transaction(() => {
    for (let index = 1; index <= 105; index++) insert.run(`row-${index}`, annaId, "assigned", payload, 100, 100);
  })();
  const first = await page(token);
  expect(first.items).toHaveLength(100);
  expect(first.hasMore).toBe(true);
  expect(first.items[0]?.id).toBe("row-1");

  const marked = await mutate(anna, "POST", "/api/v1/notifications/read", { ids: ["row-1"] });
  expect(marked.statusCode).toBe(204);
  const last = await page(token, `?cursor=${encodeURIComponent(first.nextCursor)}`);
  expect(last.items.map((item) => item.id)).toEqual(["row-101", "row-102", "row-103", "row-104", "row-105", "row-1"]);
  expect(last.items.at(-1)).toMatchObject({ read: true, updatedAt: first.items[0]?.updatedAt });
  expect(last.hasMore).toBe(false);
});

test("the key is bound to the active YourSpace subject", async () => {
  const token = await issue(anna);
  app.db.prepare("UPDATE users SET yourspace_subject = ? WHERE id = ?").run("changed-subject", annaId);
  expect((await read(token)).statusCode).toBe(401);
  app.db.prepare("UPDATE users SET yourspace_subject = ? WHERE id = ?").run(annaSubject, annaId);
  expect((await read(token)).statusCode).toBe(401);
});

test("deactivating the owner invalidates the key", async () => {
  const token = await issue(anna);
  app.db.prepare("UPDATE users SET deactivated_at = ? WHERE id = ?").run(Date.now(), annaId);
  expect((await read(token)).statusCode).toBe(401);
  app.db.prepare("UPDATE users SET deactivated_at = NULL WHERE id = ?").run(annaId);
  expect((await read(token)).statusCode).toBe(401);
});

test("an expired credential cannot read the feed", async () => {
  const token = await issue(anna);
  app.db
    .prepare("UPDATE bot_notification_credentials SET expires_at = ? WHERE user_id = ?")
    .run(Date.now() - 1, annaId);
  expect((await read(token)).statusCode).toBe(401);
});

test("an account without a stable YourSpace subject cannot obtain a credential", async () => {
  app.db.prepare("UPDATE users SET yourspace_subject = NULL WHERE id = ?").run(annaId);
  const response = await mutate(anna, "POST", credentials);
  expect(response.statusCode).toBe(403);
  expect(response.json()).toMatchObject({ code: "yourspace_link_required" });
  const stored = app.db.prepare("SELECT 1 FROM bot_notification_credentials WHERE user_id = ?").get(annaId);
  expect(stored).toBeUndefined();
});
