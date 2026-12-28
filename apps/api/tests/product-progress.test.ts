import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import type { IssuedProductSource, ProductOverview, ProductSummary, Ticket } from "@yourtask/contracts";
import { createTestApp, signIn, csrf, type Client } from "./helpers.js";
import { makeReader } from "./scenario-rights.js";
import { progressService } from "../src/progress/service.js";
import { decodeEvent, projectJournal } from "../src/progress/journal.js";

let app: FastifyInstance, admin: Client, product: ProductSummary, path: string;
const base = "/api/v1/tracked-products";
const fields = { name: "Миниатюры", metric: "Оплаченные заказы", unit: "₽", target: "550.00" };
const definition = { spaceId: "space-production", ...fields };
const post = async (path: string, data: object, user = admin) => user.request("POST", path, data, await csrf(user));
const change = async (path: string, data: object) => admin.request("PATCH", path, data, await csrf(admin));
async function get(viewer = admin) {
  const result = await viewer.request("GET", path);
  expect(result.statusCode, result.body).toBe(200);
  return result.json() as ProductOverview;
}
async function source(input: object = {}) {
  const response = await post(path + "/sources", { name: "Оплата", kind: "sale", mode: "add", ...input });
  expect(response.statusCode).toBe(201);
  return response.json() as IssuedProductSource;
}
function deliver(hook: IssuedProductSource, payload: object) {
  return app.inject({
    method: "POST",
    url: new URL(hook.endpoint).pathname,
    headers: { authorization: "Bearer " + hook.secret },
    payload,
  });
}
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  const response = await post(base, definition);
  expect(response.statusCode, response.body).toBe(201);
  product = response.json();
  path = base + "/" + product.id;
});
afterEach(async () => app?.close());

test("a measured product keeps its units and exact numbers, notes leave the outcome unknown until a measurement", async () => {
  expect(await get()).toMatchObject({
    name: fields.name,
    target: "550",
    value: null,
    entries: [],
    series: [],
    canManage: true,
  });
  const changeName = { ...fields, name: "Первая партия", version: 1 };
  expect((await change(path, changeName)).statusCode).toBe(200);
  expect((await change(path, changeName)).statusCode).toBe(409);
  const postEntry = (data: object) => post(path + "/entries", data);
  expect((await postEntry({ body: "Начинаем", eventId: "1" })).statusCode).toBe(200);
  expect((await get()).value).toBeNull();
  const data = { body: "", eventId: "2", value: "0.1" };
  expect((await postEntry(data)).json()).toMatchObject({ repeated: false });
  expect((await postEntry(data)).json()).toMatchObject({ repeated: true });
  expect((await postEntry({ ...data, value: "0.2" })).statusCode).toBe(409);
  expect((await change(path, { ...fields, version: 2, unit: "шт." })).statusCode).toBe(400);
  expect((await get()).value).toBe("0.1");
  expect((await postEntry({ body: "", eventId: "3" })).statusCode).toBe(400);
  expect((await change(path, { ...fields, version: 2, target: "0" })).statusCode).toBe(400);
});

test("delivery is idempotent under concurrency and enforces source mode, owner and revocation", async () => {
  const hook = await source();
  const data = { paymentId: "p1", amount: "0.21" };
  const attempts = await Promise.all([deliver(hook, data), deliver(hook, data)]);
  expect(attempts.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(attempts.map((r) => r.json().repeated).sort()).toEqual([false, true]);
  expect((await deliver(hook, { ...data, amount: "9" })).statusCode).toBe(409);
  for (const body of [
    { ...data, id: "spoof", status: "Done" },
    { paymentId: "p2", amount: 0.1 },
    { paymentId: "p3", amount: "0" },
  ])
    expect((await deliver(hook, body)).statusCode).toBe(400);
  expect((await deliver(hook, { paymentId: "p2", amount: "0.09" })).statusCode).toBe(200);
  const result = await get();
  expect(result.value).toBe("0.3");
  expect(result.entries).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain(hook.secret);
  const state = async (state: string) => change(path + "/sources/" + hook.source.id, { state });
  expect((await state("paused")).statusCode).toBe(200);
  expect((await deliver(hook, data)).statusCode).toBe(401);
  expect((await state("active")).statusCode).toBe(200);
  expect((await deliver(hook, data)).statusCode).toBe(200);
  const unavailable = progressService(app.db, "AOS", async () => {
    throw new Error("offline");
  });
  await expect(unavailable.ingest(hook.source.id, hook.secret, { paymentId: "3", amount: "1" })).rejects.toMatchObject({
    status: 503,
  });
  const removed = progressService(app.db, "AOS", async () => false);
  await expect(removed.ingest(hook.source.id, hook.secret, data)).rejects.toMatchObject({ status: 403 });
  expect((await state("revoked")).statusCode).toBe(200);
  expect((await state("active")).statusCode).toBe(409);
  expect((await deliver(hook, data)).statusCode).toBe(401);
});
test("source events are ordered by occurrence and Git only annotates the journal", async () => {
  const custom = await source({ name: "Склад", kind: "custom", mode: "set" });
  const sale = await source();
  const git = await source({ name: "Репозиторий", kind: "git", mode: "note" });
  expect(
    (await deliver(sale, { paymentId: "p2", amount: "15.9", occurredAt: "2025-01-03T11:00:00Z" })).statusCode,
  ).toBe(200);
  expect(
    (await deliver(custom, { eventId: "p2", value: "45.13", occurredAt: "2025-01-02T18:15:00+03:00" })).statusCode,
  ).toBe(200);
  expect((await deliver(sale, { id: "p1", amount: "8", occurredAt: "2025-01-01T10:00:00Z" })).statusCode).toBe(200);
  expect(
    (
      await deliver(git, {
        head_commit: { id: "p2", timestamp: "2025-01-05T00:00:00Z", message: "Проверили упаковку" },
        ref: "refs/heads/main",
      })
    ).statusCode,
  ).toBe(200);
  const result = await get();
  expect(result.entries[0]).toMatchObject({
    source: "Репозиторий",
    kind: "note",
    amount: null,
    body: "Проверили упаковку",
  });
  expect(result.value).toBe("61.03");
  expect(result.series.map((point) => point.value)).toEqual(["8", "45.13", "61.03"]);
  expect(() => decodeEvent({ kind: "custom", mode: "note" }, { eventId: "k", text: "x", value: 9001 })).toThrow();
  expect(() =>
    decodeEvent({ kind: "custom", mode: "set" }, { eventId: "k", value: "0", occurredAt: "2120-01-01T07:00:00Z" }),
  ).toThrow();
});
test("space access, hidden milestones and their entries are checked before aggregates", async () => {
  const person = (await signIn(app, { login: "vera" })).user;
  const ticket = (
    await post("/api/v1/tickets", { spaceId: product.spaceId, typeId: "type-story", title: "Отгрузка" })
  ).json() as Ticket;
  expect((await post(path + "/stages", { name: "Предрелиз", kind: "release", ticketKey: ticket.key })).statusCode).toBe(
    400,
  );
  const added = await post(path + "/stages", { name: "Отгрузка", kind: "stage", ticketKey: ticket.key });
  expect(added.statusCode, added.body).toBe(201);
  const stageId = added.json().id;
  const hidden = await admin.request(
    "PUT",
    "/api/v1/tickets/" + ticket.key + "/visibility",
    { version: ticket.version, visibility: "hidden" },
    await csrf(admin),
  );
  expect(hidden.statusCode, hidden.body).toBe(200);
  const hook = await source({ stageId });
  expect((await deliver(hook, { paymentId: "p1", amount: "410" })).statusCode).toBe(200);
  expect((await get()).value).toBe("410");
  await makeReader(app, person);
  expect(await get(person)).toMatchObject({
    stages: [],
    entries: [],
    sources: [],
    value: null,
    series: [],
    canManage: false,
    canConnect: false,
  });
  expect((await post(path + "/entries", { eventId: "a", body: "x" }, person)).statusCode).toBe(403);
  const uid = (await person.request("GET", "/api/v1/me")).json().user.id;
  const reader = await orm(app.db).select().from(users).where(eq(users.id, uid)).get();
  const summaries = await progressService(app.db, "AOS").summaries(reader!);
  expect(summaries).toEqual([expect.objectContaining({ id: product.id, value: null, series: [] })]);
  await app.db.prepare("DELETE FROM access_grants WHERE subject_id=?").run(uid);
  expect((await person.request("GET", base)).statusCode).toBe(403);
  await makeReader(app, person, "space-infrastructure");
  expect((await person.request("GET", base)).json().items).toHaveLength(0);
  expect((await person.request("GET", path)).statusCode).toBe(404);
});
test("journal pagination is gapless, and a cursor never discloses a hidden row", () => {
  const rows = Array.from({ length: 165 }, (_, i) => ({
    id: String(i),
    stage_id: null,
    source_id: null,
    source: null,
    author: null,
    body: "",
    kind: "add" as const,
    amount: "0.1",
    occurred_at: i * 86400000,
    received_at: i * 86400000,
  }));
  const a = projectJournal(rows);
  const b = projectJournal(rows, a.nextCursor!);
  const c = projectJournal(rows, b.nextCursor!);
  expect(a.series).toHaveLength(12);
  expect(c.value).toBe("16.5");
  expect([...a.entries, ...b.entries, ...c.entries].map((e) => e.id)).toEqual(rows.map((row) => row.id).reverse());
  expect(c.nextCursor).toBeNull();
  expect(() => projectJournal(rows, "missing")).toThrow();
});

test("the dashboard batches products and the detailed journal reads only one page of bodies", async () => {
  const who = (await admin.request("GET", "/api/v1/me")).json().user.id;
  const viewer = await orm(app.db).select().from(users).where(eq(users.id, who)).get();
  const second = await post(base, { ...definition, name: "Второй проект" });
  const product2 = second.json().id;
  const db = app.db;
  const ledger = progressService(db, "AOS");
  await db.transaction(async () => {
    for (let i = 0; i < 165; i++) {
      await ledger.append(who, product.id, null, null, {
        eventId: String(i),
        body: "Note " + i,
        kind: "add",
        amount: "0.1",
        occurredAt: i * 86400000,
      });
    }
    await ledger.append(who, product2, null, null, {
      eventId: "1",
      body: "B",
      kind: "set",
      amount: "9.045",
      occurredAt: 0,
    });
  })();
  const prepared = vi.spyOn(db, "prepare");
  try {
    const summaries = await ledger.summaries(viewer!);
    expect(summaries.find((s) => s.id === product.id)?.value).toBe("16.5");
    expect(summaries.find((s) => s.id === product2)?.value).toBe("9.045");
    const projections = prepared.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("product_entries"));
    expect(projections).toHaveLength(1);
    expect(projections[0]).not.toMatch(/\.body\b|\bsecret_hash\b/);
  } finally {
    prepared.mockRestore();
  }
  const info = await get();
  expect(info.entries).toHaveLength(80);
  const old = info.series[0]!.id;
  const next = await ledger.overview(viewer!, product.id, info.nextCursor!, { entry: old });
  expect(next.selected?.id).toBe(old);
  expect(next.selected?.body).toBe("Note 153");
  expect(next.entries[0]).toMatchObject({ body: "Note 84", value: "8.5" });
  expect(next.entries.at(-1)).toMatchObject({ body: "Note 5", value: "0.6" });
  expect(next.value).toBe("16.5");
});
