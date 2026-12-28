import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
const base = "/api/v1/absence/batches";
async function post(path: string, body?: unknown, actor = admin) {
  return actor.request("POST", path, body, await csrf(actor));
}
async function batch() {
  const people = (await admin.request("GET", "/api/v1/absence/people")).json().items as { id: string }[];
  return {
    requestId: randomUUID(),
    spaceId: "space-production",
    kind: "create",
    rows: people.slice(0, 3).map((person) => ({
      personId: person.id,
      startDate: "2027-01-02",
      endDate: "2027-01-04",
      reason: "Synthetic private reason",
    })),
  };
}
test("preview writes nothing and one retry-safe batch creates three ordinary absences with inclusive periods and protected reasons", async () => {
  const input = await batch();
  const before = await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
  const preview = await post(base + "/preview", input);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json()).toMatchObject({ count: 3, days: [3, 3, 3], writes: false, undoAvailable: false });
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 0 });
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(before);
  const res = await post(base, input);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().items).toHaveLength(3);
  const keys = res.json().items.map((item: { key: string }) => item.key);
  const replay = await post(base, input);
  expect(replay.statusCode, replay.body).toBe(200);
  expect(replay.json().items.map((item: { key: string }) => item.key)).toEqual(keys);
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 3 });
  const found = await admin.request(
    "GET",
    `/api/v1/search?q=${encodeURIComponent('type = Absence and start >= "2027-01-01" and due <= "2027-12-31"')}`,
  );
  expect(found.statusCode, found.body).toBe(200);
  expect(found.json().total).toBe(3);
  expect((await post(`${base}/${input.requestId}/undo`)).statusCode).toBe(409);
  expect((await post(base, { ...input, rows: input.rows.slice(0, 1) })).statusCode).toBe(409);
});
test("one invalid person rolls back the full creation, history and receipt", async () => {
  const input = await batch();
  input.rows[2]!.personId = "missing-person";
  const result = await post(base, input);
  expect(result.statusCode).toBeGreaterThanOrEqual(400);
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 0 });
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_operations").get()).toEqual({ n: 0 });
});
test("atomic date edit and undo preserve protected reasons, assignments and append history", async () => {
  const created = await post(base, await batch());
  expect(created.statusCode, created.body).toBe(200);
  const cards = created.json().items as { key: string; version: number; id: string }[];
  const people = await app.db.prepare("SELECT * FROM ticket_people ORDER BY ticket_id,user_id,role").all();
  const history = await app.db.prepare("SELECT * FROM ticket_history ORDER BY id").all();
  const input = {
    requestId: randomUUID(),
    spaceId: "space-production",
    kind: "dates",
    rows: cards.map((card) => ({
      key: card.key,
      version: card.version,
      startDate: "2027-02-01",
      endDate: "2027-02-01",
    })),
  };
  expect((await post(base + "/preview", input)).json()).toMatchObject({
    count: 3,
    days: [1, 1, 1],
    undoAvailable: true,
  });
  const changed = await post(base, input);
  expect(changed.statusCode, changed.body).toBe(200);
  expect(changed.json().undoAvailable).toBe(true);
  expect((await post(`${base}/${input.requestId}/undo`)).statusCode).toBe(200);
  expect((await post(`${base}/${input.requestId}/undo`)).statusCode).toBe(200);
  expect(await app.db.prepare("SELECT * FROM ticket_people ORDER BY ticket_id,user_id,role").all()).toEqual(people);
  const after = await app.db.prepare("SELECT * FROM ticket_history ORDER BY id").all();
  expect(after.slice(0, history.length)).toEqual(history);
  expect(after.length).toBeGreaterThan(history.length);
  for (const card of cards) {
    const item = (await admin.request("GET", `/api/v1/tickets/${card.key}`)).json();
    expect(item).toMatchObject({ startDate: "2027-01-02", endDate: "2027-01-04" });
    expect(JSON.stringify(item.values)).toContain("Synthetic private reason");
  }
});

test("one forbidden person blocks the whole batch and readers cannot use selection or receipts", async () => {
  const { grantScenarioRights, makeReader } = await import("./scenario-rights.js");
  const anna = (await signIn(app, { login: "anna" })).user;
  await makeReader(app, anna);
  const draft = await batch();
  const annaId = (await anna.request("GET", "/api/v1/me")).json().user.id as string;
  const foreign = draft.rows.find((row) => row.personId !== annaId)!;
  expect((await post(base, draft, anna)).statusCode).toBe(403);
  await grantScenarioRights(admin, anna, "space-production", {
    view: ["all"],
    bulk: ["all"],
    create: ["all"],
    edit: ["all"],
    dates: ["all"],
  });
  const forbidden = await post(base, { ...draft, rows: [{ ...draft.rows[0], personId: annaId }, foreign] }, anna);
  expect(forbidden.statusCode, forbidden.body).toBe(403);
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets").get()).toEqual({ n: 0 });
});
test("later changes block all date undo and never overwrite other members", async () => {
  const created = await post(base, await batch());
  expect(created.statusCode).toBe(200);
  const cards = created.json().items;
  const input = {
    requestId: randomUUID(),
    spaceId: "space-production",
    kind: "dates",
    rows: cards.map((card: { key: string; version: number }) => ({
      key: card.key,
      version: card.version,
      startDate: "2027-03-01",
      endDate: "2027-03-03",
    })),
  };
  const applied = await post(base, input);
  expect(applied.statusCode, applied.body).toBe(200);
  const second = applied.json().items[1];
  const edit = await admin.request(
    "PATCH",
    `/api/v1/tickets/${second.key}`,
    { version: second.version, endDate: "2027-03-05" },
    await csrf(admin),
  );
  expect(edit.statusCode, edit.body).toBe(200);
  const before = await app.db.prepare("SELECT id,start_date,end_date,version FROM tickets ORDER BY id").all();
  expect((await post(`${base}/${input.requestId}/undo`)).statusCode).toBe(409);
  expect(await app.db.prepare("SELECT id,start_date,end_date,version FROM tickets ORDER BY id").all()).toEqual(before);
});
test("overlapping periods count one unavailable person, inclusive end survives manual completion, and archives restore availability", async () => {
  const { allLoads } = await import("../src/wip/loads.js");
  const draft = await batch(),
    row = draft.rows[0]!;
  const result = await post(base, {
    ...draft,
    rows: [row, { ...row, startDate: "2027-01-03", endDate: "2027-01-05" }],
  });
  expect(result.statusCode, result.body).toBe(200);
  const cards = result.json().items;
  const load = async (date: string) =>
    (await allLoads(app.db, true, Date.parse(date + "T12:00:00Z"), [row.personId]))[0]!;
  expect(await load("2027-01-03")).toMatchObject({ norm: 0, load: 0 });
  // A legacy or manually completed absence remains a date-based availability record.
  await app.db.prepare("UPDATE tickets SET status_id='status-absence-done',outcome='done' WHERE id=?").run(cards[0].id);
  expect((await load("2027-01-02")).norm).toBe(0);
  expect((await load("2027-01-05")).norm).toBe(0);
  expect((await load("2027-01-06")).norm).toBeGreaterThan(0);
  await app.db.prepare("UPDATE tickets SET archived_at=1,archive_reason='unmarked'").run();
  expect((await load("2027-01-03")).norm).toBeGreaterThan(0);
  await app.db
    .prepare(
      "UPDATE tickets SET archived_at=NULL,archive_reason=NULL,outcome='cancelled',cancel_reason='Synthetic cancellation'",
    )
    .run();
  expect((await load("2027-01-03")).norm).toBeGreaterThan(0);
});

test("one stale absence blocks the entire date batch before any mutation or receipt", async () => {
  const created = await post(base, await batch());
  expect(created.statusCode, created.body).toBe(200);
  const cards = created.json().items;
  const input = {
    requestId: randomUUID(),
    spaceId: "space-production",
    kind: "dates",
    rows: cards.map((card: { key: string; version: number }, i: number) => ({
      key: card.key,
      version: card.version + (i === 2 ? 1 : 0),
      startDate: "2027-04-01",
      endDate: "2027-04-02",
    })),
  };
  const before = await app.db.prepare("SELECT id,version,start_date,end_date FROM tickets ORDER BY id").all();
  const history = await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
  expect((await post(base, input)).statusCode).toBe(409);
  expect(await app.db.prepare("SELECT id,version,start_date,end_date FROM tickets ORDER BY id").all()).toEqual(before);
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(history);
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM ticket_operations WHERE request_id=?").get(input.requestId),
  ).toEqual({ n: 0 });
});
test("selection returns dates and versions without protected reasons and duplicate draft rows are rejected", async () => {
  const input = await batch();
  const created = await post(base, input);
  expect(created.statusCode, created.body).toBe(200);
  const selected = await admin.request("GET", "/api/v1/absence/batches/selection?spaceId=space-production&q=");
  expect(selected.statusCode, selected.body).toBe(200);
  expect(selected.json().items).toHaveLength(3);
  expect(selected.body).not.toContain("Synthetic private reason");
  expect(selected.json().items[0]).toHaveProperty("version");
  const duplicate = await post(base, { ...input, requestId: randomUUID(), rows: [input.rows[0], input.rows[0]] });
  expect(duplicate.statusCode, duplicate.body).toBe(400);
  expect(
    (await app.inject({ method: "GET", url: "/api/v1/absence/batches/selection?spaceId=space-production" })).statusCode,
  ).toBe(401);
});
