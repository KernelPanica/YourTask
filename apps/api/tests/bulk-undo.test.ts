import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function post(url: string, body?: unknown, actor = admin) {
  return await actor.request("POST", url, body, await csrf(actor));
}
async function create(title: string): Promise<Ticket> {
  const res = await post("/api/v1/tickets", { spaceId: "space-production", typeId: "type-task", title });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
async function get(ticket: Ticket): Promise<Ticket> {
  return (await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json();
}
async function apply(cards: Ticket[], patch = { priority: "high" }) {
  const requestId = randomUUID();
  const input = {
    requestId,
    keys: cards.map((card) => card.key),
    versions: Object.fromEntries(cards.map((card) => [card.key, card.version])),
    ...patch,
  };
  const res = await post("/api/v1/tickets/bulk", input);
  expect(res.statusCode, res.body).toBe(200);
  return { requestId, input, result: res.json() };
}

test("priority batch is idempotent and undo restores every card once while preserving history", async () => {
  const cards = [await create("First"), await create("Second")];
  const count = async () => await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
  const { requestId, input, result } = await apply(cards);
  expect(result).toMatchObject({ operationId: requestId, undoAvailable: true });
  expect(result.packageResult.rows).toEqual(cards.map((card) => ({ key: card.key, state: "applied" })));
  const appliedHistory = await count();
  expect((await post("/api/v1/tickets/bulk", input)).statusCode).toBe(200);
  expect(await count()).toEqual(appliedHistory);
  const undo = await post(`/api/v1/tickets/bulk/${requestId}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  expect(undo.json().packageResult.rows.every((row: { state: string }) => row.state === "undone")).toBe(true);
  for (const card of cards) expect((await get(card)).priority).toBe("normal");
  const undoneHistory = await count();
  expect(undoneHistory).not.toEqual(appliedHistory);
  expect((await post(`/api/v1/tickets/bulk/${requestId}/undo`)).statusCode).toBe(200);
  expect(await count()).toEqual(undoneHistory);
  const replayAfterUndo = await post("/api/v1/tickets/bulk", input);
  expect(replayAfterUndo.json().undoAvailable).toBe(false);
  expect(replayAfterUndo.json().packageResult.rows.every((row: { state: string }) => row.state === "undone")).toBe(
    true,
  );
  expect(await count()).toEqual(undoneHistory);
  expect((await post("/api/v1/tickets/bulk", { ...input, priority: "low" })).statusCode).toBe(409);
});

test("one intervening edit blocks the entire undo and does not overwrite the other batch members", async () => {
  const cards = [await create("First"), await create("Second")];
  const { requestId } = await apply(cards);
  const second = await get(cards[1]!);
  const edited = await admin.request(
    "PATCH",
    `/api/v1/tickets/${second.key}`,
    { version: second.version, title: "Later edit" },
    await csrf(admin),
  );
  expect(edited.statusCode, edited.body).toBe(200);
  const before = await app.db.prepare("SELECT id,version,priority,title FROM tickets ORDER BY id").all();
  const undo = await post(`/api/v1/tickets/bulk/${requestId}/undo`);
  expect(undo.statusCode, undo.body).toBe(409);
  expect(undo.json().code).toBe("version_conflict");
  expect(undo.json().packageResult.rows.every((row: { state: string }) => row.state === "not_undone")).toBe(true);
  expect(
    undo.json().packageResult.rows.find((row: { key: string }) => row.key === cards[1]!.key).conflict.fields,
  ).toEqual(["version"]);
  expect(await app.db.prepare("SELECT id,version,priority,title FROM tickets ORDER BY id").all()).toEqual(before);
});

test("undo receipts are actor scoped and non-reversible field commands explain recovery", async () => {
  const card = await create("First");
  const { requestId } = await apply([card]);
  const anna = (await signIn(app, { login: "anna" })).user;
  expect((await post(`/api/v1/tickets/bulk/${requestId}/undo`, undefined, anna)).statusCode).toBe(404);
  const fresh = await get(card);
  const statusRequestId = randomUUID();
  const noUndo = await post("/api/v1/tickets/bulk", {
    requestId: statusRequestId,
    keys: [card.key],
    versions: { [card.key]: fresh.version },
    values: {},
  });
  expect(noUndo.statusCode, noUndo.body).toBe(200);
  expect(noUndo.json().undoAvailable).toBe(false);
  expect((await post(`/api/v1/tickets/bulk/${statusRequestId}/undo`)).statusCode).toBe(409);
});

test("undo restores assignment through the canonical editor and requires reviewed versions", async () => {
  const card = await create("First");
  const user = (await app.db.prepare("SELECT id FROM users WHERE yourspace_subject = ?").get("ys-test-anna")) as {
    id: string;
  };
  const requestId = randomUUID();
  const input = { requestId, keys: [card.key], assigneeIds: [user.id] };
  expect((await post("/api/v1/tickets/bulk", input)).statusCode).toBe(400);
  const assigned = await post("/api/v1/tickets/bulk", { ...input, versions: { [card.key]: card.version } });
  expect(assigned.statusCode, assigned.body).toBe(200);
  expect((await get(card)).people.assignees.map((person) => person.id)).toEqual([user.id]);
  const undo = await post(`/api/v1/tickets/bulk/${requestId}/undo`);
  expect(undo.statusCode, undo.body).toBe(200);
  expect((await get(card)).people.assignees).toEqual([]);
});

test("revoking bulk access after apply prevents undo without changing the receipt or cards", async () => {
  const { grantScenarioRights, makeReader } = await import("./scenario-rights.js");
  const card = await create("First");
  const anna = (await signIn(app, { login: "anna" })).user;
  await makeReader(app, anna);
  const grantId = await grantScenarioRights(admin, anna, card.spaceId, { view: ["all"], edit: ["all"], bulk: ["all"] });
  const requestId = randomUUID();
  const applied = await post(
    "/api/v1/tickets/bulk",
    { requestId, keys: [card.key], versions: { [card.key]: card.version }, priority: "high" },
    anna,
  );
  expect(applied.statusCode, applied.body).toBe(200);
  await app.db.prepare("DELETE FROM access_grants WHERE id = ?").run(grantId);
  const before = await get(card);
  const undo = await post(`/api/v1/tickets/bulk/${requestId}/undo`, undefined, anna);
  expect(undo.statusCode, undo.body).toBe(403);
  expect((await get(card)).version).toBe(before.version);
  expect((await get(card)).priority).toBe("high");
});

test("a late write failure rolls back every undo update, history record and undo receipt", async () => {
  const cards = [await create("First"), await create("Second")];
  const { requestId } = await apply(cards);
  const before = await app.db.prepare("SELECT id,version,priority FROM tickets ORDER BY id").all();
  const history = await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
  // This trigger allows the first restoration and fails only on the second ticket.
  const id = cards[1]!.id.replaceAll("'", "''");
  await app.db.exec(
    app.db.dialect === "postgres"
      ? `CREATE FUNCTION undo_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = '${id}' AND NEW.priority = 'normal' THEN RAISE EXCEPTION 'undo failure'; END IF; RETURN NEW; END; $$;
       CREATE TRIGGER undo_failure BEFORE UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION undo_failure()`
      : `CREATE TRIGGER undo_failure BEFORE UPDATE ON tickets WHEN NEW.id = '${id}' AND NEW.priority = 'normal' BEGIN SELECT RAISE(ABORT, 'undo failure'); END`,
  );
  const undo = await post(`/api/v1/tickets/bulk/${requestId}/undo`);
  expect(undo.statusCode, undo.body).toBe(500);
  expect(await app.db.prepare("SELECT id,version,priority FROM tickets ORDER BY id").all()).toEqual(before);
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(history);
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM ticket_operations WHERE request_id = ?").get(`undo:${requestId}`),
  ).toEqual({ n: 0 });
});

test("redirected keys cannot silently bulk edit their survivor", async () => {
  const source = await create("Duplicate");
  const master = await create("Survivor");
  const merge = await post(`/api/v1/tickets/${master.key}/merge`, {
    version: master.version,
    requestId: randomUUID(),
    duplicates: [{ key: source.key, version: source.version }],
  });
  expect(merge.statusCode, merge.body).toBe(200);
  const survivor = await get(master);
  const before = await app.db.prepare("SELECT * FROM ticket_history ORDER BY id").all();
  const requestId = randomUUID();
  const result = await post("/api/v1/tickets/bulk", {
    requestId,
    keys: [source.key],
    versions: { [survivor.key]: survivor.version },
    priority: "high",
  });
  expect(result.statusCode, result.body).toBe(409);
  expect((await get(master)).priority).toBe(survivor.priority);
  expect(await app.db.prepare("SELECT * FROM ticket_history ORDER BY id").all()).toEqual(before);
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM ticket_operations WHERE request_id = ?").get(requestId),
  ).toEqual({ n: 0 });
});

test("combined priority and assignment undo preserves visibility rules and space grants", async () => {
  const cards = [await create("First"), await create("Second")];
  const user = (await app.db.prepare("SELECT id FROM users WHERE yourspace_subject = ?").get("ys-test-anna")) as {
    id: string;
  };
  const protectedCard = await admin.request(
    "PUT",
    `/api/v1/tickets/${cards[0]!.key}/visibility`,
    {
      version: cards[0]!.version,
      visibility: "hidden",
      allow: [{ kind: "person", id: user.id }],
    },
    await csrf(admin),
  );
  expect(protectedCard.statusCode, protectedCard.body).toBe(200);
  cards[0] = protectedCard.json();
  const historyBefore = await app.db.prepare("SELECT * FROM ticket_history ORDER BY id").all();
  const grants = await app.db.prepare("SELECT * FROM access_grants ORDER BY id").all();
  const visibility = await app.db
    .prepare("SELECT * FROM ticket_visibility_allow ORDER BY ticket_id,subject_kind,subject_id")
    .all();
  const requestId = randomUUID();
  const applied = await post("/api/v1/tickets/bulk", {
    requestId,
    keys: cards.map((c) => c.key),
    versions: Object.fromEntries(cards.map((c) => [c.key, c.version])),
    priority: "high",
    assigneeIds: [user.id],
  });
  expect(applied.statusCode, applied.body).toBe(200);
  expect(applied.json().undoAvailable).toBe(true);
  for (const card of cards) {
    const current = await get(card);
    expect(current.priority).toBe("high");
    expect(current.people.assignees.map((person) => person.id)).toEqual([user.id]);
  }
  const undone = await post(`/api/v1/tickets/bulk/${requestId}/undo`);
  expect(undone.statusCode, undone.body).toBe(200);
  for (const card of cards) {
    const current = await get(card);
    expect(current.priority).toBe(card.priority);
    expect(current.people.assignees).toEqual(card.people.assignees);
    expect(current.version).toBeGreaterThan(card.version);
  }
  expect(await app.db.prepare("SELECT * FROM access_grants ORDER BY id").all()).toEqual(grants);
  const historyAfter = await app.db.prepare("SELECT * FROM ticket_history ORDER BY id").all();
  expect(historyAfter.slice(0, historyBefore.length)).toEqual(historyBefore);
  expect(historyAfter.length).toBeGreaterThan(historyBefore.length);
  expect((await get(cards[0]!)).visibility.own).toBe("hidden");
  expect(
    await app.db.prepare("SELECT * FROM ticket_visibility_allow ORDER BY ticket_id,subject_kind,subject_id").all(),
  ).toEqual(visibility);
});

test("command apply reports every row as not applied after one stale version without partial edits", async () => {
  const a = await create("Command A"),
    b = await create("Command B");
  const changed = await admin.request(
    "PATCH",
    `/api/v1/tickets/${b.key}`,
    { version: b.version, title: "Concurrent" },
    await csrf(admin),
  );
  expect(changed.statusCode).toBe(200);
  const before = await app.db.prepare("SELECT id,version,priority,title FROM tickets ORDER BY id").all();
  const result = await post("/api/v1/tickets/bulk", {
    requestId: randomUUID(),
    keys: [a.key, b.key],
    versions: { [a.key]: a.version, [b.key]: b.version },
    priority: "high",
  });
  expect(result.statusCode, result.body).toBe(409);
  expect(result.json().packageResult.rows).toEqual([
    { key: a.key, state: "not_applied" },
    { key: b.key, state: "not_applied", conflict: { code: "version_conflict", fields: ["version"] } },
  ]);
  expect(await app.db.prepare("SELECT id,version,priority,title FROM tickets ORDER BY id").all()).toEqual(before);
});
