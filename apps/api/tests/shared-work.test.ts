import { grantManagement } from "./role-fixtures.js";
import { grantScenarioRights, makeReader } from "./scenario-rights.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  AppNotification,
  Board,
  BoardView,
  Me,
  SearchResult,
  SharedWorkView,
  Ticket,
  TicketSummary,
} from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let coordinator: Client;
let frogsPm: Client;
let pigsPm: Client;

beforeEach(async () => {
  app = await createTestApp();
  [admin, coordinator, frogsPm, pigsPm] = (await Promise.all(
    ["admin", "anna", "ben", "vera"].map(async (login) => (await signIn(app, { login })).user),
  )) as [Client, Client, Client, Client];
  const { user } = await get<Me>(pigsPm, "/api/v1/me");
  await app.db.prepare("UPDATE users SET is_test = 1 WHERE id = ?").run(user.id);
  await makeReader(app, frogsPm);
  await grantManagement(admin, user.id, "profile-team-pm");
});
afterEach(async () => app?.close());

async function get<T>(user: Client, path: string): Promise<T> {
  const response = await user.request("GET", path);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as T;
}
async function send<T>(user: Client, method: string, path: string, body: unknown, status: number): Promise<T> {
  const response = await user.request(method, path, body, await csrf(user));
  expect(response.statusCode, response.body).toBe(status);
  return response.json() as T;
}
const url = (key: string) => `/api/v1/tickets/${key}`;
const stamp = "2030-12-02";
const byId = (actor: Client) => get<Me>(actor, "/api/v1/me").then(({ user }) => user.id);
const search = (actor: Client, query: string) =>
  get<SearchResult<TicketSummary>>(actor, `/api/v1/search?q=${encodeURIComponent(query)}`);

async function world() {
  await grantScenarioRights(admin, coordinator, "space-production", {
    create: ["all"],
    dates: ["all"],
    assign: ["all"],
    edit: ["own"],
  });
  const [coordinatorId, frogsPmId, pigsPmId] = await Promise.all([coordinator, frogsPm, pigsPm].map(byId));
  const teams = await Promise.all(
    [
      { name: "Жабы", key: "Frogs", pmId: frogsPmId },
      { name: "Хрюшки", key: "Pigs", pmId: pigsPmId },
      { name: "Ящеры", key: "Lizards" },
    ].map((body) => send<{ id: string; key: string }>(admin, "POST", "/api/v1/feature-teams", body, 201)),
  );
  const build = await send<Ticket>(
    coordinator,
    "POST",
    "/api/v1/tickets",
    {
      typeId: "type-build",
      title: "Билд плейтеста 0.3",
      spaceId: "space-production",
    },
    201,
  );
  await send<SharedWorkView>(
    admin,
    "PUT",
    `${url(build.key)}/shared`,
    {
      version: build.version,
      coordinatorId,
      teamIds: [],
    },
    200,
  );
  const fresh = await get<Ticket>(coordinator, url(build.key));
  return { build: fresh, coordinatorId, teams };
}

test("YT-24 shares one Build across team boards without extending PM rights to other teams", async () => {
  const { build, teams } = await world();
  expect(build.checklist.length).toBe(4);
  const path = url(build.key);
  const first = await send<SharedWorkView>(
    coordinator,
    "POST",
    `${path}/shared/parts`,
    {
      version: build.version,
      teamIds: teams.slice(0, 2).map(({ id }) => id),
    },
    200,
  );
  expect(first.involvedTeams.map(({ id }) => id)).toEqual(
    expect.arrayContaining(teams.slice(0, 2).map(({ id }) => id)),
  );
  const second = await send<SharedWorkView>(
    coordinator,
    "POST",
    `${path}/shared/parts`,
    {
      version: first.ticket.version,
      teamIds: [teams[2]!.id],
    },
    200,
  );
  expect(second.involvedTeams.map(({ id }) => id).sort()).toEqual(teams.map(({ id }) => id).sort());
  expect(second.ticket.values.team ?? null).toBeNull();

  for (const team of teams) {
    const board = await send<Board>(
      admin,
      "POST",
      "/api/v1/boards",
      {
        name: `Доска ${team.key}`,
        query: `team = ${team.key} or involvedTeams = ${team.key}`,
        spaceId: "space-production",
      },
      201,
    );
    const view = await get<BoardView>(admin, `/api/v1/boards/${board.id}`);
    expect(view.cards.filter((card) => card.key === build.key)).toHaveLength(1);
    expect(view.cards).toHaveLength(2);
  }

  const frog = second.parts.find((part) => part.team?.id === teams[0]!.id)!.ticket;
  const pig = second.parts.find((part) => part.team?.id === teams[1]!.id)!.ticket;
  await send(frogsPm, "PATCH", path, { version: second.ticket.version, endDate: "2030-12-01" }, 403);
  await send(frogsPm, "PATCH", url(pig.key), { version: pig.version, title: "Часть другой команды" }, 403);
  const coordinatorEdit = await send<Ticket>(
    coordinator,
    "PATCH",
    url(frog.key),
    { version: frog.version, title: "Часть команды" },
    200,
  );
  const frogEdit = await send<Ticket>(
    frogsPm,
    "PATCH",
    url(frog.key),
    { version: coordinatorEdit.version, title: "Сборка боевой сцены" },
    200,
  );
  await send<Ticket>(
    coordinator,
    "PATCH",
    path,
    {
      version: (await get<Ticket>(coordinator, path)).version,
      endDate: stamp,
    },
    200,
  );
  for (const pm of [frogsPm, pigsPm]) {
    const { items } = await get<{ items: AppNotification[] }>(pm, "/api/v1/notifications");
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "shared_dates_changed",
          tickets: [expect.objectContaining({ key: build.key })],
        }),
        expect.objectContaining({ kind: "shared_child_added" }),
      ]),
    );
  }
  const move = (actor: Client, ticket: Ticket, statusId: string, outcome?: string) =>
    send<Ticket>(actor, "POST", `${url(ticket.key)}/transition`, { version: ticket.version, statusId, outcome }, 200);
  const active = await move(frogsPm, frogEdit, "status-task-creation");
  const started = await get<Ticket>(coordinator, path);
  expect(started.statusId).toBe("status-build-creation");
  await move(frogsPm, active, "status-task-done", "done");
  const underway = await get<Ticket>(coordinator, path);
  expect(underway.rollup.progress).toMatchObject({ done: 1 });
  for (const part of second.parts.filter(({ ticket }) => ticket.key !== frog.key)) {
    await move(admin, await get<Ticket>(admin, url(part.ticket.key)), "status-task-done", "done");
  }
  expect((await get<Ticket>(coordinator, path)).rollup.closeSuggested).toBe(true);
  expect(
    (await search(coordinator, "coordinator = me() and involvedTeams = Lizards")).items.map(({ key }) => key),
  ).toContain(build.key);
});

test("a hidden part does not expose its team through the shared task or TQL", async () => {
  const { build, teams, coordinatorId } = await world();
  const current = await send<SharedWorkView>(
    coordinator,
    "POST",
    `${url(build.key)}/shared/parts`,
    {
      version: build.version,
      teamIds: [teams[0]!.id],
    },
    200,
  );
  const part = current.parts[0]!.ticket;
  await send(
    admin,
    "PUT",
    `${url(part.key)}/visibility`,
    {
      version: part.version,
      visibility: "hidden",
      allow: [{ kind: "person", id: coordinatorId }],
    },
    200,
  );
  expect((await search(pigsPm, `key = ${build.key} and involvedTeams = Frogs`)).items).toHaveLength(0);
  expect((await get<SharedWorkView>(pigsPm, `${url(build.key)}/shared`)).involvedTeams).toEqual([]);
});
