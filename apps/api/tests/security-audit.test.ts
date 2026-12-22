import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let member: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  member = (await signIn(app, { login: "anna" })).user;
});
afterEach(async () => app?.close());

async function unavailableAudit() {
  if (app.db.dialect === "postgres") {
    await app.db.exec(`CREATE FUNCTION test_audit_unavailable() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'audit unavailable'; END; $$;
      CREATE TRIGGER test_audit_unavailable BEFORE INSERT ON security_events FOR EACH ROW EXECUTE FUNCTION test_audit_unavailable()`);
  } else {
    await app.db.exec(
      "CREATE TRIGGER test_audit_unavailable BEFORE INSERT ON security_events BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END",
    );
  }
}
async function restoreAudit() {
  await app.db.exec(
    app.db.dialect === "postgres"
      ? "DROP TRIGGER test_audit_unavailable ON security_events; DROP FUNCTION test_audit_unavailable()"
      : "DROP TRIGGER test_audit_unavailable",
  );
}

async function send(user: Client, method: string, url: string, payload: unknown) {
  return user.request(method, url, payload, await csrf(user));
}
async function events(action: string) {
  return (await app.db
    .prepare("SELECT actor_id, actor_name, detail FROM security_events WHERE action = ?")
    .all(action)) as {
    actor_id: string | null;
    actor_name: string;
    detail: string;
  }[];
}
async function ticket() {
  const types = (await admin.request("GET", "/api/v1/ticket-types")).json().items as { id: string; key: string }[];
  const result = await send(admin, "POST", "/api/v1/tickets", {
    title: "Audit retention",
    spaceId: "space-production",
    typeId: types.find((item) => item.key === "task")!.id,
  });
  expect(result.statusCode, result.body).toBe(201);
  return result.json() as { key: string };
}
const grant = {
  subject: { kind: "everyone", id: null },
  place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
  profileId: "profile-observer",
};

test("journal remains append-only after migration and duplicate event IDs have an insert guard", async () => {
  await app.db
    .prepare("INSERT INTO security_events (id, at, actor_name, action) VALUES (?, ?, ?, ?)")
    .run("audit-test", Date.now(), "System", "test");
  const event = { id: "audit-test" };
  const appendOnly =
    app.db.dialect === "postgres" ? { code: "P0001" } : { message: expect.stringMatching(/append-only/) };
  await expect(
    app.db.prepare("UPDATE security_events SET detail = '{}' WHERE id = ?").run(event.id),
  ).rejects.toMatchObject(appendOnly);
  await expect(app.db.prepare("DELETE FROM security_events WHERE id = ?").run(event.id)).rejects.toMatchObject(
    appendOnly,
  );
  // Duplicate IDs cannot replace the original row on either engine.
  await expect(
    app.db
      .prepare("INSERT INTO security_events (id, at, actor_name, action) VALUES (?, ?, ?, ?)")
      .run(event.id, Date.now(), "Replacement", "replacement"),
  ).rejects.toMatchObject(
    app.db.dialect === "postgres" ? { code: "23505" } : { message: expect.stringMatching(/append-only/) },
  );
  expect(await app.db.prepare("SELECT actor_name, action FROM security_events WHERE id = ?").get(event.id)).toEqual({
    actor_name: "System",
    action: "test",
  });
});

test("grant creation and deletion each write an event and roll back if the journal cannot append", async () => {
  const created = await send(admin, "POST", "/api/v1/access/grants", grant);
  expect(created.statusCode, created.body).toBe(201);
  const id = created.json().id as string;
  expect((await events("grant.create")).some((event) => JSON.parse(event.detail).id === id)).toBe(true);
  const originalCount = await app.db.prepare("SELECT count(*) AS n FROM access_grants").get();
  // Simulate an unavailable audit sink; successful security changes must never outlive their event.
  await unavailableAudit();
  expect((await send(admin, "POST", "/api/v1/access/grants", grant)).statusCode).toBe(500);
  expect(await app.db.prepare("SELECT count(*) AS n FROM access_grants").get()).toEqual(originalCount);
  expect((await send(admin, "DELETE", `/api/v1/access/grants/${id}`, undefined)).statusCode).toBe(500);
  expect(await app.db.prepare("SELECT id FROM access_grants WHERE id = ?").get(id)).toEqual({ id });
  await restoreAudit();
  expect((await send(admin, "DELETE", `/api/v1/access/grants/${id}`, undefined)).statusCode).toBe(204);
  expect((await events("grant.delete")).some((event) => JSON.parse(event.detail).id === id)).toBe(true);
});

test("journal is restricted to an MFA-confirmed superadmin", async () => {
  expect((await member.request("GET", "/api/v1/access/log")).statusCode).toBe(403);
  expect((await admin.request("GET", "/api/v1/access/log")).statusCode).toBe(200);
  const adminId = (await admin.request("GET", "/api/v1/me")).json().user.id as string;
  await app.db.prepare("UPDATE sessions SET mfa = 0 WHERE user_id = ?").run(adminId);
  expect((await admin.request("GET", "/api/v1/access/log")).statusCode).toBe(403);
});

test("manual purge requires a confirmed second factor and scheduled deletion writes a system audit event", async () => {
  const item = await ticket();
  expect((await send(admin, "POST", "/api/v1/tickets/trash", { keys: [item.key] })).statusCode).toBe(200);
  expect((await send(member, "POST", "/api/v1/trash/purge", { keys: [item.key] })).statusCode).toBe(403);
  const adminId = (await admin.request("GET", "/api/v1/me")).json().user.id as string;
  await app.db.prepare("UPDATE sessions SET mfa = 0 WHERE user_id = ?").run(adminId);
  expect((await send(admin, "POST", "/api/v1/trash/purge", { keys: [item.key] })).statusCode).toBe(403);
  expect(await app.db.prepare("SELECT purged_at FROM tickets WHERE key = ?").get(item.key)).toEqual({
    purged_at: null,
  });
  expect(await app.trash.purgeExpired(Date.now() + 1000 * 86400000)).toBe(1);
  expect(await events("ticket.purge")).toEqual([
    {
      actor_id: null,
      actor_name: "System",
      detail: JSON.stringify({ keys: [item.key], source: "scheduled" }),
    },
  ]);
});

test("manual purge commits its security event and rolls back when the journal is unavailable", async () => {
  const item = await ticket();
  expect((await send(admin, "POST", "/api/v1/tickets/trash", { keys: [item.key] })).statusCode).toBe(200);
  await unavailableAudit();
  expect((await send(admin, "POST", "/api/v1/trash/purge", { keys: [item.key] })).statusCode).toBe(500);
  expect(await app.db.prepare("SELECT purged_at FROM tickets WHERE key = ?").get(item.key)).toEqual({
    purged_at: null,
  });
  await restoreAudit();
  expect((await send(admin, "POST", "/api/v1/trash/purge", { keys: [item.key] })).statusCode).toBe(200);
  expect(await events("ticket.purge")).toHaveLength(1);
  expect(JSON.parse((await events("ticket.purge"))[0]!.detail)).toEqual({ keys: [item.key], source: "manual" });
});
