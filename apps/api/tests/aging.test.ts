import { makeReader } from "./scenario-rights.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board, BoardView, Space, StatusScheme, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let anna: Client;
const DAY = 86400000;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});
async function send<T>(user: Client, method: string, url: string, body: unknown) {
  const response = await user.request(method, url, body, await csrf(user));
  return { status: response.statusCode, body: response.json() as T };
}
async function create(title: string, spaceId = "space-production") {
  const response = await send<Ticket>(admin, "POST", "/api/v1/tickets", { spaceId, typeId: "type-task", title });
  expect(response.status).toBe(201);
  return response.body;
}
async function search(user: Client, q = "aged()") {
  return (await user.request("GET", `/api/v1/search?q=${encodeURIComponent(q)}`)).json() as {
    items: Ticket[];
    total: number;
  };
}
async function age(ticket: Ticket, at: number) {
  await app.db.prepare("UPDATE tickets SET status_changed_at = ? WHERE id = ?").run(at, ticket.id);
}
const stamp = async (ticket: Ticket) =>
  ((await app.db.prepare("SELECT status_changed_at AS at FROM tickets WHERE id = ?").get(ticket.id)) as { at: number })
    .at;

test("space aging defaults, validation, explicit disabling and existing superadmin ACL", async () => {
  const space = (await admin.request("GET", "/api/v1/spaces/production")).json() as Space;
  expect(space).toMatchObject({ agingDays: null, waitingAgingDays: null });
  const url = `/api/v1/spaces/${space.id}`;
  expect((await send(anna, "PATCH", url, { agingDays: 2 })).status).toBe(403);
  for (const agingDays of [0, -1, 1.5, 104249992]) {
    expect((await send(admin, "PATCH", url, { agingDays })).status).toBe(400);
    expect((await send(admin, "PATCH", url, { waitingAgingDays: agingDays })).status).toBe(400);
  }
  expect((await send<Space>(admin, "PATCH", url, { agingDays: 2, waitingAgingDays: 5 })).body).toMatchObject({
    agingDays: 2,
    waitingAgingDays: 5,
  });
  expect((await send<Space>(admin, "PATCH", url, { waitingAgingDays: null })).body).toMatchObject({
    agingDays: 2,
    waitingAgingDays: null,
  });
  expect(
    (await admin.request("GET", "/api/v1/spaces")).json().items.find((item: Space) => item.id === space.id),
  ).toMatchObject({ agingDays: 2, waitingAgingDays: null });
});

test("inclusive thresholds, waiting exclusion, ticket-own-space and board/search parity", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  await send(admin, "PATCH", "/api/v1/spaces/space-production", { agingDays: 2, waitingAgingDays: 5 });
  const old = await create("exact ordinary threshold");
  const young = await create("one millisecond younger");
  const done = await create("done status also ages");
  const waiting = await create("exact waiting threshold");
  const waitingYoung = await create("waiting below threshold");
  const otherSpace = await create("disabled own space", "space-infrastructure");
  const scheme = (
    await admin.request("GET", "/api/v1/ticket-types/type-task/scheme?spaceId=space-production")
  ).json() as StatusScheme;
  await app.db
    .prepare("UPDATE tickets SET status_id = ?, outcome = 'done' WHERE id = ?")
    .run(scheme.statuses.find(({ category }) => category === "done")!.id, done.id);
  await age(done, now - 2 * DAY);
  const waitingStatus = scheme.statuses.find((status) => status.id !== old.statusId)!;
  await app.db.prepare("UPDATE scheme_statuses SET waiting = 1 WHERE id = ?").run(waitingStatus.id);
  for (const ticket of [waiting, waitingYoung])
    await app.db.prepare("UPDATE tickets SET status_id = ? WHERE id = ?").run(waitingStatus.id, ticket.id);
  await age(old, now - 2 * DAY);
  await age(young, now - 2 * DAY + 1);
  await age(waiting, now - 5 * DAY);
  await age(waitingYoung, now - 5 * DAY + 1);
  await age(otherSpace, now - 20 * DAY);
  const ids = (await search(admin)).items.map(({ id }) => id);
  expect(ids.sort()).toEqual([old.id, done.id, waiting.id].sort());
  const board = await send<Board>(admin, "POST", "/api/v1/boards", {
    name: "Aging",
    query: "type = Task",
    spaceId: "space-production",
  });
  expect(board.status).toBe(201);
  const view = (await admin.request("GET", `/api/v1/boards/${board.body.id}`)).json() as BoardView;
  expect(
    view.cards
      .filter(({ aged }) => aged)
      .map(({ id }) => id)
      .sort(),
  ).toEqual(ids.sort());
  expect(view.cards.find(({ id }) => id === young.id)?.aged).toBe(false);
  await send(admin, "PATCH", "/api/v1/spaces/space-production", { waitingAgingDays: null });
  expect((await search(admin)).items.map(({ id }) => id).sort()).toEqual([old.id, done.id].sort());
  expect((await admin.request("GET", "/api/v1/search?q=aged(1)")).statusCode).toBe(400);
});

test("description and comments preserve age, real transitions reset it, repeated status does not", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  await send(admin, "PATCH", "/api/v1/spaces/space-production", { agingDays: 1 });
  let ticket = await create("reset age");
  const old = now - 3 * DAY;
  await age(ticket, old);
  ticket = (
    await send<Ticket>(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
      version: ticket.version,
      description: "Updated content",
    })
  ).body;
  expect(await stamp(ticket)).toBe(old);
  expect((await send(admin, "POST", `/api/v1/tickets/${ticket.key}/comments`, { body: "A new comment" })).status).toBe(
    201,
  );
  expect(await stamp(ticket)).toBe(old);
  const scheme = (
    await admin.request("GET", "/api/v1/ticket-types/type-task/scheme?spaceId=space-production")
  ).json() as StatusScheme;
  const target = scheme.statuses.find((status) => status.id !== ticket.statusId && status.category !== "done")!;
  const moved = await send<Ticket>(admin, "POST", `/api/v1/tickets/${ticket.key}/transition`, {
    version: ticket.version,
    statusId: target.id,
  });
  expect(moved.status).toBe(200);
  expect(await stamp(ticket)).toBe(now);
  expect((await search(admin)).total).toBe(0);
  await age(ticket, old);
  await send(admin, "POST", `/api/v1/tickets/${ticket.key}/transition`, {
    version: moved.body.version,
    statusId: target.id,
  });
  expect(await stamp(ticket)).toBe(old);
});

test("aged and its negation cannot infer hidden/title-only tickets; test fixtures stay isolated", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  await send(admin, "PATCH", "/api/v1/spaces/space-production", { agingDays: 1 });
  const open = await create("open aged");
  const hidden = await create("hidden aged");
  const title = await create("title aged");
  for (const ticket of [open, hidden, title]) await age(ticket, now - 2 * DAY);
  for (const [ticket, visibility] of [
    [hidden, "hidden"],
    [title, "title_only"],
  ] as const) {
    expect(
      (await send(admin, "PUT", `/api/v1/tickets/${ticket.key}/visibility`, { version: ticket.version, visibility }))
        .status,
    ).toBe(200);
  }
  expect((await search(anna)).items.map(({ id }) => id)).toEqual([open.id]);
  const forbidden = new Set([hidden.id, title.id]);
  expect((await search(anna, "not aged()")).items.some(({ id }) => forbidden.has(id))).toBe(false);
  const vera = (await signIn(app, { login: "vera" })).user;
  await makeReader(app, vera);
  expect((await search(vera)).total).toBe(0);
});

test("scheme cloning preserves current-status age; remapping to a different status resets it", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  const ticket = await create("scheme remapping age");
  const old = now - 7 * DAY;
  await age(ticket, old);
  const scheme = (await admin.request("GET", "/api/v1/ticket-types/type-task/scheme")).json() as StatusScheme;
  const saved = await send<StatusScheme>(admin, "PUT", "/api/v1/ticket-types/type-task/scheme", {
    spaceId: "space-production",
    strictOrder: scheme.strictOrder,
    statuses: scheme.statuses,
  });
  expect(saved.status).toBe(200);
  expect(await stamp(ticket)).toBe(old);
  const current = (await admin.request("GET", `/api/v1/tickets/${ticket.key}`)).json() as Ticket;
  expect(current.statusId).not.toBe(ticket.statusId);
  const remapped = await send<StatusScheme>(admin, "PUT", "/api/v1/ticket-types/type-task/scheme", {
    spaceId: "space-production",
    strictOrder: saved.body.strictOrder,
    statuses: saved.body.statuses.filter(({ id }) => id !== current.statusId),
  });
  expect(remapped.status).toBe(200);
  expect(await stamp(ticket)).toBe(now);
});
