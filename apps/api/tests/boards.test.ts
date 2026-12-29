import { grantScenarioRights } from "./scenario-rights.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  boardLayout,
  type Board,
  type BoardSummary,
  type BoardView,
  type FeatureTeam,
  type Guild,
  type Person,
  type Space,
  type StatusScheme,
  type Ticket,
  type TicketType,
} from "@yourtask/contracts";
import { createTestApp, csrf, seedFieldValues, signIn, type Client } from "./helpers.js";

/** YT-16: доски и зоны через API (R-2.18, R-2.19, R-5.1, R-3.3). */
let app: FastifyInstance;
let admin: Client;
afterEach(async () => app?.close());
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});

type Body<T> = T & {
  code?: string;
  detail?: string;
  candidates?: { id: string; name: string }[];
  zone?: string;
  ticketType?: string;
};
async function send<T>(user: Client, method: string, url: string, body?: unknown) {
  const response = await user.request(method, url, body, await csrf(user));
  return { status: response.statusCode, body: (response.body ? response.json() : undefined) as Body<T> };
}
const get = async <T>(user: Client, url: string) => {
  const response = await user.request("GET", url);
  return { status: response.statusCode, body: (response.body ? response.json() : undefined) as Body<T> };
};
const view = async (user: Client, id: string) => (await get<BoardView>(user, `/api/v1/boards/${id}`)).body;
const titles = (board: BoardView) => board.cards.map((card) => card.title).sort();

/** Жабы (ПМ — Бен, Анна — участник), Хрюшки, колодец ГД (лид — Бен). */
async function world() {
  const people = (await get<{ items: Person[] }>(admin, "/api/v1/people")).body.items;
  const person = (login: string) => people.find((item) => item.catalog?.username === login) as Person;
  const frogs = (
    await send<FeatureTeam>(admin, "POST", "/api/v1/feature-teams", {
      name: "Жабы",
      key: "Frogs",
      pmId: person("ben").id,
      memberIds: [person("anna").id],
    })
  ).body;
  const pigs = (await send<FeatureTeam>(admin, "POST", "/api/v1/feature-teams", { name: "Хрюшки", key: "Pigs" })).body;
  const gd = (
    await send<Guild>(admin, "POST", "/api/v1/guilds", {
      name: "ГД",
      key: "GD",
      leadId: person("ben").id,
      memberIds: [person("ben").id],
    })
  ).body;
  const types = (await get<{ items: TicketType[] }>(admin, "/api/v1/ticket-types")).body.items;
  const type = (key: string) => (types.find((item) => item.key === key) as TicketType).id;
  const spaces = (await get<{ items: Space[] }>(admin, "/api/v1/spaces")).body.items;
  const production = (spaces.find((item) => item.slug === "production") as Space).id;
  const create = async (title: string, kind = "story", values: Record<string, unknown> = {}) => {
    const created = await send<Ticket>(admin, "POST", "/api/v1/tickets", {
      spaceId: production,
      typeId: type(kind),
      title,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    if (!Object.keys(values).length) return created.body;
    return patch(created.body, values);
  };
  const patch = async (ticket: Ticket, body: Record<string, unknown>) => {
    const current = (await get<Ticket>(admin, `/api/v1/tickets/${ticket.key}`)).body;
    const patched = await send<Ticket>(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
      version: current.version,
      ...body,
    });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    return patched.body;
  };
  const status = async (ticket: Ticket, name: string) => {
    const scheme = (
      await get<StatusScheme>(admin, `/api/v1/ticket-types/${ticket.typeId}/scheme?spaceId=${ticket.spaceId}`)
    ).body;
    const target = scheme.statuses.find((item) => item.name === name);
    expect(target, name).toBeTruthy();
    await app.db
      .prepare("UPDATE tickets SET status_id = ?, status_changed_at = ? WHERE key = ?")
      .run(target?.id, Date.now(), ticket.key);
  };
  const board = async (user: Client, name: string, query: string, spaceId: string | null = production, extra = {}) => {
    const created = await send<Board>(user, "POST", "/api/v1/boards", { name, query, spaceId, ...extra });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body;
  };
  return { person, frogs, pigs, gd, production, type, create, patch, status, board };
}

const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

describe("boards are TQL filters", () => {
  test("a failed space lookup is a server error, not a missing board", async () => {
    const { board } = await world();
    const shared = await board(admin, "Рабочая доска", "");
    const prepare = app.db.prepare.bind(app.db);
    const fault = vi.spyOn(app.db, "prepare").mockImplementation((sql: string) => {
      if (sql.includes("SELECT id, name, slug FROM spaces WHERE id = ?")) throw new Error("storage interrupted");
      return prepare(sql);
    });
    try {
      const read = await get(admin, `/api/v1/boards/${shared.id}`);
      expect(read.status).toBe(500);
      expect(read.body.code).toBe("internal_error");
    } finally {
      fault.mockRestore();
    }
    expect((await get(admin, `/api/v1/boards/${shared.id}`)).status).toBe(200);
  });

  test("personal boards omit member workload while space boards retain it", async () => {
    const { board } = await world();
    const personal = await board(admin, "Личный обзор", "", null);
    expect((await view(admin, personal.id)).wip).toEqual({
      panel: [],
      banner: [],
      selfOverloaded: false,
      teams: [],
      teamShare: 0,
      blocked: false,
    });
    const shared = await board(admin, "Обзор пространства", "");
    expect((await view(admin, shared.id)).wip?.panel.length).toBeGreaterThan(0);
  });

  test("board cards omit every field masked for the viewer while superadmins retain the values", async () => {
    const { frogs, gd, create, board } = await world();
    const now = Date.now();
    await app.db
      .prepare(
        `INSERT INTO dimensions (id, key, name, kind, source, multiple, is_system, is_test, created_at, updated_at)
         VALUES ('dim-location', 'location', 'Локация', 'list', NULL, 0, 0, 0, ?, ?)`,
      )
      .run(now, now);
    await app.db
      .prepare(
        "INSERT INTO dimension_options (id, dimension_id, label, position) VALUES ('opt-swamp', 'dim-location', 'Болото', 0)",
      )
      .run();
    await app.db
      .prepare(
        `INSERT INTO ticket_fields (id, key, name, kind, multiple, scale_id, dimension_id, is_system, is_test, created_at, updated_at)
         VALUES ('field-location', 'location', 'Локация', 'dimension', 0, NULL, 'dim-location', 0, 0, ?, ?)`,
      )
      .run(now, now);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const ticket = await create("Masked board fields", "story", {
      startDate: "2026-03-05",
      endDate: "2026-03-08",
      values: { team: frogs.id, stream: [gd.id], due_date: yesterday },
    });
    await seedFieldValues(app, ticket.id, { location: "opt-swamp" });
    const shared = await board(admin, "Masked fields", "");

    const adminView = await view(admin, shared.id);
    expect(adminView.cards.find((card) => card.id === ticket.id)).toMatchObject({
      startDate: "2026-03-05",
      endDate: "2026-03-08",
      due: yesterday,
      overdue: true,
      team: { id: frogs.id },
      streams: [{ id: gd.id }],
      dims: { location: [{ id: "opt-swamp", name: "Болото" }] },
    });
    expect(adminView.dimensions).toContainEqual({ key: "location", name: "Локация" });

    const fields = (await get<{ items: { id: string; key: string }[] }>(admin, "/api/v1/fields")).body.items;
    for (const key of ["due_date", "team", "stream", "location"]) {
      const field = fields.find((item) => item.key === key);
      expect(field, key).toBeTruthy();
      expect(
        (await send(admin, "PUT", `/api/v1/access/masks/${field?.id}`, { profileIds: ["profile-member"] })).status,
      ).toBe(204);
    }

    const anna = (await signIn(app, { login: "anna" })).user;
    const memberView = await view(anna, shared.id);
    expect(memberView.cards.find((card) => card.id === ticket.id)).toMatchObject({
      startDate: null,
      endDate: null,
      due: null,
      overdue: false,
      team: null,
      streams: [],
    });
    expect(memberView.cards.find((card) => card.id === ticket.id)?.dims).toEqual({});
    expect(memberView.dimensions).not.toContainEqual({ key: "location", name: "Локация" });
  });

  test("shared board cards project participating teams and only visible parts; team templates include shared work", async () => {
    const { frogs, pigs, create, board, person, production } = await world();
    const shared = await create("Общий билд", "task");
    const first = await create("Часть Жаб", "task", { values: { team: frogs.id } });
    const second = await create("Часть Хрюшек", "task", { values: { team: pigs.id } });
    for (const child of [first, second]) {
      const linked = await send(admin, "POST", `/api/v1/tickets/${child.key}/parents`, { parentKey: shared.key });
      expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    }
    await app.db
      .prepare("UPDATE tickets SET field_values = ? WHERE id = ?")
      .run(JSON.stringify({ coordinator: person("ben").id }), shared.id);
    const all = await board(admin, "Все связи", 'space = "production"');
    const beforeLinks = await view(admin, all.id);
    expect(beforeLinks.cards.find((c) => c.id === shared.id)?.sharedWork?.parts.map((p) => p.key)).toEqual([
      first.key,
      second.key,
    ]);
    const source = await board(admin, "Шаблон", "team = Frogs");
    const captured = await send<{ id: string }>(admin, "POST", `/api/v1/boards/${source.id}/templates`, {
      name: "Доска команды",
      parameterKind: "team",
    });
    expect(captured.status, JSON.stringify(captured.body)).toBe(201);
    const instance = await send<Board>(admin, "POST", `/api/v1/board-templates/${captured.body.id}/instantiate`, {
      name: "Доска Жаб",
      spaceId: production,
      parameterId: frogs.id,
      requestId: "board-test-shared",
    });
    expect(instance.status, JSON.stringify(instance.body)).toBe(201);
    expect(instance.body.query).toContain("involvedTeams");
    const anna = (await signIn(app, { login: "anna" })).user;
    const before = await view(anna, instance.body.id);
    expect(before.cards.find(({ id }) => id === shared.id)).toMatchObject({
      coordinator: { id: person("ben").id },
      involvedTeams: [{ id: frogs.id }, { id: pigs.id }],
      sharedWork: { total: 2, done: 0, parts: [{ id: first.id }, { id: second.id }] },
    });
    await send(admin, "PUT", `/api/v1/tickets/${second.key}/visibility`, {
      version: (await get<Ticket>(admin, `/api/v1/tickets/${second.key}`)).body.version,
      visibility: "title_only",
    });
    const after = await view(anna, instance.body.id);
    const shown = after.cards.find(({ id }) => id === shared.id);
    expect(shown?.involvedTeams).toEqual([{ id: frogs.id, name: frogs.name }]);
    expect(shown?.sharedWork?.parts.map(({ id }) => id)).toEqual([first.id]);
  });

  test("rework summaries include only bugs visible in the same board filter", async () => {
    const { frogs, pigs, create, board } = await world();
    const feature = await create("Фича в тесте", "story", { values: { team: frogs.id } });
    const included = await create("Баг на доске", "bug", { values: { team: frogs.id } });
    const outside = await create("Баг другой команды", "bug", { values: { team: pigs.id } });
    const hidden = await create("Скрытый баг", "bug", { values: { team: frogs.id } });
    const insert = app.db.prepare(
      "INSERT INTO ticket_rework (ticket_id, feature_id, found_in, decision, fix_state, rework_rounds) VALUES (?, ?, 'test', 'before_acceptance', 'waiting_fix', 2)",
    );
    for (const bug of [included, outside, hidden]) await insert.run(bug.id, feature.id);
    await send(admin, "PUT", `/api/v1/tickets/${hidden.key}/visibility`, {
      version: hidden.version,
      visibility: "title_only",
    });
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const anna = (await signIn(app, { login: "anna" })).user;
    const seen = await view(anna, frogsBoard.id);
    const storyCard = seen.cards.find((card) => card.id === feature.id);
    expect(storyCard?.rework).toMatchObject({
      active: 1,
      bugs: [{ id: included.id, key: included.key, rounds: 2 }],
    });
    expect(JSON.stringify(seen)).not.toContain(outside.key);
    expect(JSON.stringify(seen)).not.toContain(hidden.key);
    expect(seen.cards.find((card) => card.id === included.id)?.reworkStoryIds).toEqual([feature.id]);
  });

  test("the Frogs board and the GD lead board are one entity with different filters; the same ticket is on both", async () => {
    const { frogs, pigs, gd, create, board } = await world();
    const both = await create("Переключение персонажа в бою", "story", { values: { team: frogs.id, stream: [gd.id] } });
    await create("Комбо при переключении", "story", { values: { team: frogs.id } });
    await create("Лут сундуков", "task", { values: { team: pigs.id, stream: [gd.id] } });
    await create("Чужое", "story", { values: { team: pigs.id } });

    const frogsBoard = await board(admin, "Жабы", "team = Frogs or involvedTeams = Frogs", undefined, {
      lanes: "parent",
      chips: ["stream", "type"],
    });
    const gdBoard = await board(admin, "Лид ГД", "stream = GD or assignee.guild = GD", undefined, { lanes: "team" });

    const list = (await get<{ items: BoardSummary[] }>(admin, "/api/v1/boards")).body.items;
    expect(list.map((item) => item.name)).toEqual(expect.arrayContaining(["Мои задачи", "Жабы", "Лид ГД"]));
    expect(list.find((item) => item.id === gdBoard.id)?.owner).toMatchObject({
      kind: "space",
      spaceSlug: "production",
    });

    const frogsView = await view(admin, frogsBoard.id);
    const gdView = await view(admin, gdBoard.id);
    expect(titles(frogsView)).toEqual(["Комбо при переключении", "Переключение персонажа в бою"]);
    expect(titles(gdView)).toEqual(["Лут сундуков", "Переключение персонажа в бою"]);
    // Одна и та же карточка — один тикет, не копия.
    const a = frogsView.cards.find((card) => card.key === both.key);
    const b = gdView.cards.find((card) => card.key === both.key);
    expect(a?.id).toBe(b?.id);
    expect(a).toMatchObject({ team: { name: "Жабы" }, streams: [{ name: "ГД" }], statusName: "Backlog" });
    expect(frogsView.board).toMatchObject({ lanes: "parent", chips: ["stream", "type"], doneDays: 14 });
    expect(gdView.board.lanes).toBe("team");
  });

  test("a broken filter is not saved: 400 tql_invalid", async () => {
    const { board } = await world();
    void board;
    const broken = await send(admin, "POST", "/api/v1/boards", { name: "x", query: "team = ", spaceId: null });
    expect(broken.status).toBe(400);
    expect(broken.body.code).toBe("tql_invalid");
  });

  test("a new person has «My tasks»: own tickets in work and in the queue, finished ones are not there", async () => {
    const { person, create, status } = await world();
    const anna = (await signIn(app, { login: "anna" })).user;
    const working = await create("В работе", "story", { people: { assigneeIds: [person("anna").id] } });
    await status(working, "Creation");
    await create("В очереди", "story", { people: { assigneeIds: [person("anna").id] } });
    const done = await create("Готово", "task", { people: { assigneeIds: [person("anna").id] } });
    await status(done, "Done");
    await create("Чужая", "story", { people: { assigneeIds: [person("ben").id] } });

    const boards = (await get<{ items: BoardSummary[] }>(anna, "/api/v1/boards")).body.items;
    const mine = boards.find((item) => item.kind === "mine") as BoardSummary;
    expect(mine).toMatchObject({ name: "Мои задачи", owner: { kind: "person" }, canEdit: true });
    expect(mine.query).toBe("assignee = me() and statusCategory != done");
    expect(titles(await view(anna, mine.id))).toEqual(["В очереди", "В работе"]);
    // Личная доска не видна другим; «Мои задачи» не удаляется.
    expect((await get(admin, `/api/v1/boards/${mine.id}`)).status).toBe(404);
    expect((await send(anna, "DELETE", `/api/v1/boards/${mine.id}`)).status).toBe(409);
    // У Бена — своя «Мои задачи».
    const ben = (await signIn(app, { login: "ben" })).user;
    const bens = (await get<{ items: BoardSummary[] }>(ben, "/api/v1/boards")).body.items;
    const benMine = bens.find((item) => item.kind === "mine") as BoardSummary;
    expect(benMine.id).not.toBe(mine.id);
    expect(titles(await view(ben, benMine.id))).toEqual(["Чужая"]);
  });

  test("detail level, collapsed zones and hidden levels are personal: the board does not change for others", async () => {
    const { board } = await world();
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const anna = (await signIn(app, { login: "anna" })).user;
    const prefs = {
      detail: 2,
      collapsed: ["Discovery"],
      hiddenLevels: [1],
      density: "compact",
      chipsOff: ["type:type-bug"],
      lanes: "assignee",
      lanesCollapsed: [],
      hideEmptyColumns: true,
    };
    const saved = await send(anna, "PUT", `/api/v1/boards/${frogsBoard.id}/prefs`, prefs);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await view(anna, frogsBoard.id)).prefs).toMatchObject(prefs);
    // У админа — стартовые настройки, у доски — своя раскладка.
    const theirs = await view(admin, frogsBoard.id);
    expect(theirs.prefs).toMatchObject({
      detail: 3,
      collapsed: [],
      hiddenLevels: [],
      density: "normal",
      lanes: null,
      hideEmptyColumns: false,
    });
    expect(theirs.board.lanes).toBe("none");
    // Детализация 1 / 2 / 3 по стартовому дереву R-5.1.
    const zones = theirs.board.zones;
    expect(boardLayout(zones, { detail: 1, collapsed: [], hiddenLevels: [] }).columns.map((c) => c.name)).toEqual([
      "Discovery",
      "Delivery",
      "Done",
    ]);
    expect(boardLayout(zones, { detail: 2, collapsed: [], hiddenLevels: [] }).columns.map((c) => c.name)).toEqual([
      "Бэклог",
      "Discovery",
      "To Do",
      "Проработка",
      "Производство",
      "Тест",
      "Готово",
    ]);
    const deep = boardLayout(zones, { detail: 3, collapsed: ["Discovery"], hiddenLevels: [] });
    expect(deep.columns.map((c) => c.name)).toContain("Creation Done");
    expect(deep.columns[0]?.name).toBe("Discovery");
    expect(deep.rows).toBe(3);
    expect(boardLayout(zones, { detail: 3, collapsed: [], hiddenLevels: [1] }).rows).toBe(2);
  });
});

describe("moving cards between zones", () => {
  test("a story dropped into «Production» asks for Creation or Implementation, then moves", async () => {
    const { frogs, create, board } = await world();
    const story = await create("Переключение персонажа", "story", {
      values: { team: frogs.id, due_date: nextWeek },
    });
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const anna = (await signIn(app, { login: "anna" })).user;
    const card = (await view(anna, frogsBoard.id)).cards[0];
    expect(card?.canMove).toBe(true);

    const ask = await send(anna, "POST", `/api/v1/boards/${frogsBoard.id}/move`, {
      key: story.key,
      version: card?.version,
      zoneId: "Production",
    });
    expect(ask.status).toBe(409);
    expect(ask.body.code).toBe("status_choice_required");
    expect(ask.body.candidates?.map((item) => item.name)).toEqual(
      expect.arrayContaining(["Creation", "Implementation"]),
    );
    const creation = ask.body.candidates?.find((item) => item.name === "Creation");
    const moved = await send<{ ticket: Ticket }>(anna, "POST", `/api/v1/boards/${frogsBoard.id}/move`, {
      key: story.key,
      version: card?.version,
      zoneId: "Production",
      statusId: creation?.id,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await view(anna, frogsBoard.id)).cards[0]?.statusName).toBe("Creation");
    // Старая версия — конфликт, а не тихая перезапись (R-3.1).
    const stale = await send(anna, "POST", `/api/v1/boards/${frogsBoard.id}/move`, {
      key: story.key,
      version: card?.version,
      zoneId: "Test",
    });
    expect(stale.body.code).toBe("version_conflict");
  });

  test("a bug cannot be dropped into «Elaboration» where it has no status; the reason is explained", async () => {
    const { frogs, create, board } = await world();
    const bug = await create("Камера дёргается", "bug", { values: { team: frogs.id } });
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const refused = await send(admin, "POST", `/api/v1/boards/${frogsBoard.id}/move`, {
      key: bug.key,
      version: bug.version,
      zoneId: "Elaboration",
    });
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: "zone_not_for_type", zone: "Проработка", ticketType: "Баг" });
    expect(refused.body.detail).toMatch(/no status in the zone «Проработка»/);
    // В зону из одного статуса для типа — без вопросов (в «Готово» — с исходом).
    const ok = await send(admin, "POST", `/api/v1/boards/${frogsBoard.id}/move`, {
      key: bug.key,
      version: bug.version,
      zoneId: "Ready",
      outcome: "wont_fix",
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  test("entry requirements still apply: dropping into Creation without a due date is blocked with the reason", async () => {
    const { frogs, create, board, type } = await world();
    const story = await create("Без срока", "story", { values: { team: frogs.id } });
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const scheme = (await get<StatusScheme>(admin, `/api/v1/ticket-types/${type("story")}/scheme`)).body;
    const creation = scheme.statuses.find((item) => item.name === "Creation");
    const blocked = await send(admin, "POST", `/api/v1/boards/${frogsBoard.id}/move`, {
      key: story.key,
      version: story.version,
      zoneId: "Production",
      statusId: creation?.id,
    });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe("transition_blocked");
  });

  test("the board indicates exactly which status steps the strict scheme skips", async () => {
    const { frogs, create, board } = await world();
    const story = await create("Шаги", "story", { values: { team: frogs.id } });
    const task = await create("Свободный переход", "task", { values: { team: frogs.id } });
    await app.db.prepare("UPDATE status_schemes SET strict_order = 1 WHERE type_id = ?").run(story.typeId);
    const manual = await board(admin, "Работа", "team = Frogs");
    const data = await view(admin, manual.id);
    const source = data.cards.find((c) => c.id === story.id)!;
    const statuses = data.schemes[source.scheme]!;
    const start = statuses.findIndex((s) => s.id === source.statusId);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(source.unavailableStatusIds).toEqual(statuses.slice(start + 2).map((s) => s.id));
    expect(data.cards.find((c) => c.id === task.id)?.unavailableStatusIds).toBeUndefined();
  });

  test("manual order is stable and shared by everyone who opens the board", async () => {
    const { frogs, create, board } = await world();
    const one = await create("Один", "story", { values: { team: frogs.id } });
    const two = await create("Два", "story", { values: { team: frogs.id } });
    const three = await create("Три", "story", { values: { team: frogs.id } });
    const frogsBoard = await board(admin, "Жабы", "team = Frogs", undefined, { sort: "manual" });
    const order = [three.key, one.key, two.key];
    expect((await send(admin, "POST", `/api/v1/boards/${frogsBoard.id}/order`, { order })).status).toBe(204);
    const anna = (await signIn(app, { login: "anna" })).user;
    const ranked = (await view(anna, frogsBoard.id)).cards
      .slice()
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
      .map((card) => card.key);
    expect(ranked).toEqual(order);
  });

  test("manual card swaps preserve the middle card and reject stale snapshots without rewriting tickets", async () => {
    const { frogs, create, board } = await world();
    const items = [];
    for (const name of ["Один", "Два", "Три"]) items.push(await create(name, "story", { values: { team: frogs.id } }));
    const manual = await board(admin, "Работа", "team = Frogs");
    expect(manual.sort).toBe("manual");
    const path = `/api/v1/boards/${manual.id}/order`;
    const expected = items.map(({ key, version }) => ({ key, version }));
    const order = items.map(({ key }) => key).reverse();
    expect((await send(admin, "POST", path, { order, expected })).status).toBe(204);
    const read = async () =>
      (await view(admin, manual.id)).cards
        .sort((a, b) => a.rank! - b.rank!)
        .map(({ key, version }) => ({ key, version }));
    expect(await read()).toEqual([...expected].reverse());
    expect((await send(admin, "POST", path, { order: [...order].reverse(), expected })).status).toBe(409);
    const stale = [...expected].reverse();
    stale[0] = { ...stale[0]!, version: stale[0]!.version + 1 };
    expect((await send(admin, "POST", path, { order: [...order].reverse(), expected: stale })).status).toBe(409);
    expect((await send(admin, "POST", path, { order, expected: expected.slice(1) })).status).toBe(400);
    expect(await read()).toEqual([...expected].reverse());
    const auto = await board(admin, "К сроку", "team = Frogs", undefined, { sort: "due" });
    expect((await send(admin, "POST", `/api/v1/boards/${auto.id}/order`, { order, expected })).status).toBe(409);
  });

  test("manual moves reject stale versions, foreign tickets and reordered anchors", async () => {
    const { frogs, pigs, create, board } = await world();
    const card = await create("На доске", "story", { values: { team: frogs.id } });
    const first = await create("Первая опорная", "story", { values: { team: frogs.id } });
    const second = await create("Вторая опорная", "story", { values: { team: frogs.id } });
    const outsider = await create("Вне доски", "story", { values: { team: pigs.id } });
    const manual = await board(admin, "Жабы", "team = Frogs", undefined, { sort: "manual" });
    const path = `/api/v1/boards/${manual.id}`;
    const zoneId = manual.zones.find((zone) => zone.statuses.includes("Backlog"))!.id;
    const payload = { key: card.key, zoneId, statusId: card.statusId, version: card.version };
    expect((await send(admin, "POST", `${path}/order`, { order: [outsider.key] })).status).toBe(422);
    expect((await send(admin, "POST", `${path}/move`, { ...payload, order: [card.key, outsider.key] })).status).toBe(
      422,
    );
    expect(
      (await send(admin, "POST", `${path}/move`, { ...payload, version: card.version - 1, order: [card.key] })).status,
    ).toBe(409);
    expect(
      (await send(admin, "POST", `${path}/move`, { ...payload, order: [second.key, card.key, first.key] })).status,
    ).toBe(409);
    expect((await view(admin, manual.id)).cards.find((item) => item.key === card.key)).toMatchObject({
      rank: null,
      version: card.version,
    });
    expect(
      (await send(admin, "POST", `${path}/move`, { ...payload, order: [first.key, card.key, second.key] })).status,
    ).toBe(200);
  });
});

describe("zones", () => {
  test("reordered groups and child columns survive a zones roundtrip", async () => {
    const { board } = await world();
    const created = await board(admin, "Order", "", null);
    const zone = (id: string, parentId: string | null) => ({
      id,
      name: id,
      parentId,
      statuses: [],
      wipLimit: null,
    });
    const zones = [
      zone("group-b", null),
      zone("b-2", "group-b"),
      zone("b-1", "group-b"),
      zone("group-a", null),
      zone("a-2", "group-a"),
      zone("a-1", "group-a"),
    ];
    const saved = await send<Board>(admin, "PUT", `/api/v1/boards/${created.id}/zones`, { zones });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const fetched = await get<BoardView>(admin, `/api/v1/boards/${created.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.board.zones.map(({ id, parentId, position }) => ({ id, parentId, position }))).toEqual(
      zones.map(({ id, parentId }, position) => ({ id, parentId, position })),
    );
    expect(
      boardLayout(fetched.body.board.zones, { detail: 2, collapsed: [], hiddenLevels: [] }).columns.map((c) => c.id),
    ).toEqual(["b-2", "b-1", "a-2", "a-1"]);
  });

  test("a user can explicitly expand a zone beyond the detail presets", () => {
    const zones = [
      { id: "root", name: "Root", parentId: null, statuses: [] },
      { id: "phase", name: "Phase", parentId: "root", statuses: [] },
      { id: "stage", name: "Stage", parentId: "phase", statuses: [] },
      { id: "work", name: "Work", parentId: "stage", statuses: ["Creation", "Implementation"] },
    ].map((zone, position) => ({ ...zone, position, wipLimit: null }));
    const prefs = { detail: 3 as const, collapsed: [], hiddenLevels: [] };
    expect(boardLayout(zones, prefs).columns.map((column) => column.id)).toEqual(["stage"]);
    const expanded = boardLayout(zones, { ...prefs, expanded: ["stage", "work"] });
    expect(expanded.columns.map((column) => column.status)).toEqual(["Creation", "Implementation"]);
    expect(expanded.levels).toEqual([1, 2, 3, 4, 5]);
  });

  test("a status without a zone goes to «Not mapped»; the zone tree can be rebuilt by the board owner", async () => {
    const { frogs, create, board, type, status } = await world();
    // Админ добавил «Review» в схему бага и не привязал к зоне (схему здесь правим прямо в базе).
    void type;
    await app.db
      .prepare(
        `INSERT INTO scheme_statuses (id, scheme_id, name, category, waiting, outcomes, requirements, responsible_roles, freeze_requirements, position)
         VALUES ('status-bug-review', 'scheme-bug', 'Review', 'in_progress', 0, '[]', '[]', '[]', 0, 50)`,
      )
      .run();
    const bug = await create("Баг на ревью", "bug", { values: { team: frogs.id } });
    await status(bug, "Review");
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const seen = await view(admin, frogsBoard.id);
    const card = seen.cards.find((item) => item.key === bug.key);
    expect(card?.statusName).toBe("Review");
    const layout = boardLayout(
      seen.board.zones,
      seen.prefs,
      seen.cards.map((item) => item.statusName),
    );
    expect(layout.unmapped).toEqual(["Review"]);
    expect(layout.columns.at(-1)?.statuses).toEqual(["Review"]);

    // Владелец привязывает «Review» к «Тесту» — колонка «Не сопоставлено» исчезает.
    const zones = seen.board.zones.map((zone) =>
      zone.id === "Test" ? { ...zone, statuses: [...zone.statuses, "Review"], wipLimit: 4 } : zone,
    );
    const rebuilt = await send<Board>(admin, "PUT", `/api/v1/boards/${frogsBoard.id}/zones`, { zones });
    expect(rebuilt.status, JSON.stringify(rebuilt.body)).toBe(200);
    expect(rebuilt.body.zones.find((zone) => zone.id === "Test")).toMatchObject({ wipLimit: 4 });
    expect(boardLayout(rebuilt.body.zones, seen.prefs, ["Review"]).unmapped).toEqual([]);
    // Один статус — в одной зоне; цикл в дереве — ошибка.
    const twice = await send(admin, "PUT", `/api/v1/boards/${frogsBoard.id}/zones`, {
      zones: zones.map((zone) => (zone.id === "Ready" ? { ...zone, statuses: ["Done", "Test"] } : zone)),
    });
    expect(twice.status).toBe(400);
    const cycle = await send(admin, "PUT", `/api/v1/boards/${frogsBoard.id}/zones`, {
      zones: [
        { id: "a", name: "A", parentId: "b", statuses: [] },
        { id: "b", name: "B", parentId: "a", statuses: [] },
      ],
    });
    expect(cycle.status).toBe(400);
  });

  test("overdue cards are flagged; finished ones older than N days leave the board", async () => {
    const { frogs, create, board, status } = await world();
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await create("Просрочена", "story", { values: { team: frogs.id }, endDate: yesterday });
    const old = await create("Давно готова", "task", { values: { team: frogs.id } });
    await status(old, "Done");
    await app.db
      .prepare("UPDATE tickets SET status_changed_at = ? WHERE key = ?")
      .run(Date.now() - 20 * 24 * 60 * 60 * 1000, old.key);
    const fresh = await create("Только что готова", "task", { values: { team: frogs.id } });
    await status(fresh, "Done");
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const seen = await view(admin, frogsBoard.id);
    expect(titles(seen)).toEqual(["Просрочена", "Только что готова"]);
    expect(seen.hiddenDone).toBe(1);
    expect(seen.cards.find((card) => card.title === "Просрочена")?.overdue).toBe(true);
    expect(seen.cards.find((card) => card.title === "Только что готова")?.overdue).toBe(false);
    // N настраивается на доску.
    await send(admin, "PATCH", `/api/v1/boards/${frogsBoard.id}`, { doneDays: 30 });
    expect((await view(admin, frogsBoard.id)).hiddenDone).toBe(0);
  });
});

describe("rights and creating from a board", () => {
  test("space boards need the «Configure space boards» right; cards follow the viewer's rights", async () => {
    const { production, board } = await world();
    const anna = (await signIn(app, { login: "anna" })).user;
    const refused = await send(anna, "POST", "/api/v1/boards", {
      name: "Моя",
      query: "type = story",
      spaceId: production,
    });
    expect(refused.status).toBe(403);
    // Личную доску может завести каждый.
    const personal = await board(anna, "Личная", "type = story", null);
    expect(personal.owner).toMatchObject({ kind: "person" });
    const spaceBoard = await board(admin, "Жабы", "team = Frogs");
    expect((await view(anna, spaceBoard.id)).board.canEdit).toBe(false);
    expect((await send(anna, "PATCH", `/api/v1/boards/${spaceBoard.id}`, { name: "x" })).status).toBe(403);
  });

  test("absence creation keeps the period, self assignment, board filter and explicit column rules", async () => {
    const { board } = await world();
    const anna = (await signIn(app, { login: "anna" })).user;
    await grantScenarioRights(admin, anna, "space-production", { create: ["all"] });
    const absenceBoard = await board(admin, "Absences", "assignee = me()");
    const route = `/api/v1/boards/${absenceBoard.id}/tickets`;
    const input = { typeId: "type-absence", title: "Absence", startDate: "2027-01-03", endDate: "2027-01-05" };
    const count = async () => ((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n;
    const before = await count();
    for (const invalid of [
      { ...input, startDate: undefined },
      { ...input, startDate: "2027-01-06" },
      { ...input, startDate: "invalid" },
      { ...input, zoneId: "Backlog", statusId: "status-absence-planned" },
    ]) {
      const rejected = await send(anna, "POST", route, invalid);
      expect(rejected.status, JSON.stringify(rejected.body)).toBeGreaterThanOrEqual(400);
      expect(await count()).toBe(before);
    }
    const created = await send<{ ticket: Ticket; onBoard: boolean }>(anna, "POST", route, input);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({
      onBoard: true,
      ticket: {
        startDate: input.startDate,
        endDate: input.endDate,
        statusId: "status-absence-planned",
        people: { assignees: [{ id: (await get<{ user: { id: string } }>(anna, "/api/v1/me")).body.user.id }] },
      },
    });
    expect((await view(anna, absenceBoard.id)).cards.map(({ key }) => key)).toContain(created.body.ticket.key);
    const current = await view(admin, absenceBoard.id);
    await send(admin, "PUT", `/api/v1/boards/${absenceBoard.id}/zones`, {
      zones: current.board.zones.map((zone) =>
        zone.id === "Backlog" ? { ...zone, statuses: [...zone.statuses, "Запланировано"] } : zone,
      ),
    });
    const mapped = await send<{ ticket: Ticket }>(anna, "POST", route, {
      ...input,
      zoneId: "Backlog",
      statusId: "status-absence-planned",
    });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(201);
    const excludedBoard = await board(admin, "Work only", "type != Absence");
    const mismatch = await send(anna, "POST", `/api/v1/boards/${excludedBoard.id}/tickets`, input);
    expect(mismatch.status).toBe(422);
    expect(await count()).toBe(before + 2);
  });

  test("a member creates in the initial column of their team board using only create permissions", async () => {
    const { board, type, frogs } = await world();
    const anna = (await signIn(app, { login: "anna" })).user;
    await grantScenarioRights(admin, anna, "space-production", { create: ["all"] });
    const teamBoard = await board(admin, "Жабы", "team = Frogs");
    const created = await send<{ ticket: Ticket; onBoard: boolean }>(
      anna,
      "POST",
      `/api/v1/boards/${teamBoard.id}/tickets`,
      { typeId: type("task"), title: "Первая задача", zoneId: "Backlog", statusId: "status-task-backlog" },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.ticket.values.team).toBe(frogs.id);
    expect(titles(await view(anna, teamBoard.id))).toContain("Первая задача");
  });

  test("explicit primary team supports member creation with create permissions", async () => {
    const { board, type, frogs } = await world();
    const anna = (await signIn(app, { login: "anna" })).user;
    await grantScenarioRights(admin, anna, "space-production", { create: ["all"] });
    const all = await board(admin, "All", "");
    const created = await send<{ ticket: Ticket }>(anna, "POST", `/api/v1/boards/${all.id}/tickets`, {
      typeId: type("task"),
      title: "Explicit member team",
      teamId: frogs.id,
      zoneId: "Backlog",
      statusId: "status-task-backlog",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.ticket.values.team).toBe(frogs.id);
  });

  test("explicit primary team overrides a different primary team filter default", async () => {
    const { board, type, pigs } = await world();
    const all = await board(admin, "Shared", "team = Frogs or type = Story");
    const created = await send<{ ticket: Ticket }>(admin, "POST", `/api/v1/boards/${all.id}/tickets`, {
      typeId: type("story"),
      title: "Explicit other team",
      teamId: pigs.id,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.ticket.values.team).toBe(pigs.id);
  });

  test("explicit primary team errors and incompatible filters roll back creation", async () => {
    const { board, type, pigs } = await world();
    const anna = (await signIn(app, { login: "anna" })).user;
    const all = await board(admin, "All", "");
    const frogsOnly = await board(admin, "Frogs only", "team = Frogs");
    const count = async () => ((await app.db.prepare("SELECT count(*) AS n FROM tickets").get()) as { n: number }).n;
    const before = await count();
    const denied = await send(anna, "POST", `/api/v1/boards/${all.id}/tickets`, {
      typeId: type("task"),
      title: "Denied foreign team",
      teamId: pigs.id,
    });
    expect(denied.status, JSON.stringify(denied.body)).toBe(403);
    expect(await count()).toBe(before);
    const invalid = await send(admin, "POST", `/api/v1/boards/${all.id}/tickets`, {
      typeId: type("task"),
      title: "Invalid team",
      teamId: "missing-team",
    });
    expect(invalid.status).toBeGreaterThanOrEqual(400);
    expect(invalid.status).toBeLessThan(500);
    expect(await count()).toBe(before);
    const mismatch = await send(admin, "POST", `/api/v1/boards/${frogsOnly.id}/tickets`, {
      typeId: type("task"),
      title: "Mismatching team",
      teamId: pigs.id,
    });
    expect(mismatch.status, JSON.stringify(mismatch.body)).toBe(422);
    expect(await count()).toBe(before);
  });

  test("«Create» on the Frogs board takes the team from the filter, so the card lands on the board", async () => {
    const { board, type } = await world();
    const frogsBoard = await board(admin, "Жабы", "team = Frogs or involvedTeams = Frogs");
    const created = await send<{ ticket: Ticket; onBoard: boolean }>(
      admin,
      "POST",
      `/api/v1/boards/${frogsBoard.id}/tickets`,
      { typeId: type("story"), title: "Новая стори Жаб" },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.onBoard).toBe(true);
    expect(titles(await view(admin, frogsBoard.id))).toContain("Новая стори Жаб");
  });

  test("column creation attaches the selected parent without losing board defaults", async () => {
    const { board, create, type, frogs } = await world();
    const parent = await create("Сюжет для доски", "story");
    const teamBoard = await board(admin, "Жабы", "team = Frogs");
    const created = await send<{ ticket: Ticket; onBoard: boolean }>(
      admin,
      "POST",
      `/api/v1/boards/${teamBoard.id}/tickets`,
      { typeId: type("task"), title: "Дочерняя задача на доске", parentKey: parent.key },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const all = await board(admin, "Связи карточек", 'space = "production"');
    const links = await view(admin, all.id);
    const parentCard = links.cards.find((c) => c.id === parent.id);
    expect((parentCard?.children ?? parentCard?.sharedWork?.parts)?.map((item) => item.key)).toEqual([
      created.body.ticket.key,
    ]);
    expect(created.body).toMatchObject({
      ticket: { relations: { parents: [{ key: parent.key }] }, values: { team: frogs.id } },
      onBoard: true,
    });
  });
});

describe("live changes", () => {
  test("another person's change reaches an open board as a server-sent event, without data inside", async () => {
    const { frogs, create, board } = await world();
    const story = await create("Живая", "story", { values: { team: frogs.id, due_date: nextWeek } });
    const frogsBoard = await board(admin, "Жабы", "team = Frogs");
    const anna = (await signIn(app, { login: "anna" })).user;
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    const response = await fetch(`${address}/api/v1/events`, {
      headers: { cookie: anna.jar.header() },
      signal: controller.signal,
    });
    expect(response.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = "";
    const waitFor = async (needle: string) => {
      while (!text.includes(needle)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value);
      }
    };
    try {
      await waitFor("retry:");
      const moved = await send(admin, "POST", `/api/v1/boards/${frogsBoard.id}/move`, {
        key: story.key,
        version: story.version,
        zoneId: "Production",
        statusId: "status-story-creation",
      });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      await waitFor("event: tickets");
      expect(text).toContain("event: tickets\ndata: {}");
      expect(text).not.toContain(story.key);
      expect((await send(anna, "POST", "/api/v1/me/sessions/revoke-all")).status).toBe(200);
      expect((await reader.read()).done).toBe(true);
    } finally {
      controller.abort();
    }
  });
});

/** YT-17: дорожки и чипы по любому разрезу, ссылка с состоянием (R-2.18, R-2.14). */
describe("lanes, chips and links", () => {
  test("the urgent filter lane and a TQL chip return their cards within the viewer's rights; a broken query is not saved", async () => {
    const { frogs, pigs, gd, create, board, person } = await world();
    const urgent = await create("Сервер падает", "story", { values: { team: frogs.id }, priority: "highest" });
    await create("Обычная стори", "story", { values: { team: frogs.id } });
    const gdWork = await create("Стори лида", "story", {
      values: { team: pigs.id, stream: [gd.id] },
      people: { assigneeIds: [person("ben").id] },
    });
    const lead = await board(admin, "Лид ГД", "team = Frogs or stream = GD", undefined, {
      lanes: "team",
      chips: ["team", "type"],
      tqlLanes: [{ id: "urgent", name: "Срочно", query: "priority = Urgent" }],
      tqlChips: [{ id: "gd", name: "Только люди колодца ГД", query: "assignee.guild = GD" }],
    });
    expect(lead).toMatchObject({ tqlLanes: [{ name: "Срочно" }], tqlChips: [{ name: "Только люди колодца ГД" }] });
    const seen = await view(admin, lead.id);
    const keyOf = (ids: string[]) => ids.map((id) => seen.cards.find((card) => card.id === id)?.key);
    expect(keyOf(seen.laneHits.urgent ?? [])).toEqual([urgent.key]);
    expect(keyOf(seen.chipHits.gd ?? [])).toEqual([gdWork.key]);

    // Тикет лида закрыт до «только заголовок»: Анна не видит его ни на доске, ни в попаданиях чипа.
    const hidden = (await get<Ticket>(admin, `/api/v1/tickets/${gdWork.key}`)).body;
    const closed = await send(admin, "PUT", `/api/v1/tickets/${gdWork.key}/visibility`, {
      version: hidden.version,
      visibility: "title_only",
      allow: [],
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const anna = (await signIn(app, { login: "anna" })).user;
    const annaView = await view(anna, lead.id);
    expect(annaView.cards.map((card) => card.key)).not.toContain(gdWork.key);
    expect(annaView.chipHits.gd).toEqual([]);

    const broken = await send(admin, "PATCH", `/api/v1/boards/${lead.id}`, {
      tqlLanes: [{ id: "x", name: "Сломано", query: "priority = " }],
    });
    expect(broken.status).toBe(400);
    expect(broken.body.code).toBe("tql_invalid");
    const badLanes = await send(admin, "PATCH", `/api/v1/boards/${lead.id}`, { lanes: "field:Не так" });
    expect(badLanes.status).toBe(400);
  });

  test("a link with a refined filter (?q=) shows the colleague the same subset within their rights", async () => {
    const { frogs, pigs, create, board } = await world();
    await create("Жабья срочная", "story", { values: { team: frogs.id }, priority: "highest" });
    await create("Жабья обычная", "story", { values: { team: frogs.id } });
    const closed = await create("Срочная Хрюшек", "story", { values: { team: pigs.id }, priority: "highest" });
    await send(admin, "PUT", `/api/v1/tickets/${closed.key}/visibility`, {
      version: closed.version,
      visibility: "title_only",
      allow: [],
    });
    const all = await board(admin, "Все команды", "team = Frogs or team = Pigs");
    const url = `/api/v1/boards/${all.id}?q=${encodeURIComponent("priority = Urgent")}`;
    const mine = (await get<BoardView>(admin, url)).body;
    expect(titles(mine)).toEqual(["Жабья срочная", "Срочная Хрюшек"]);
    expect(mine.refine).toBe("priority = Urgent");
    const anna = (await signIn(app, { login: "anna" })).user;
    expect(titles((await get<BoardView>(anna, url)).body)).toEqual(["Жабья срочная"]);
    const broken = await get(admin, `/api/v1/boards/${all.id}?q=${encodeURIComponent("priority =")}`);
    expect(broken.status).toBe(400);
  });

  test("lanes and chips by any dimension: card values come with labels from the dictionary (R-2.14)", async () => {
    const { frogs, create, board } = await world();
    const db = app.db;
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO dimensions (id, key, name, kind, source, multiple, is_system, is_test, created_at, updated_at)
       VALUES ('dim-location', 'location', 'Локация', 'list', NULL, 0, 0, 0, ?, ?)`,
      )
      .run(now, now);
    await db
      .prepare(
        "INSERT INTO dimension_options (id, dimension_id, label, position) VALUES ('opt-swamp', 'dim-location', 'Болото', 0)",
      )
      .run();
    await db
      .prepare(
        `INSERT INTO ticket_fields (id, key, name, kind, multiple, scale_id, dimension_id, is_system, is_test, created_at, updated_at)
       VALUES ('field-location', 'location', 'Локация', 'dimension', 0, NULL, 'dim-location', 0, 0, ?, ?)`,
      )
      .run(now, now);
    const swamp = await create("Квест на болоте", "story", { values: { team: frogs.id } });
    await seedFieldValues(app, swamp.id, { location: "opt-swamp" });
    await create("Без локации", "story", { values: { team: frogs.id } });
    const frogsBoard = await board(admin, "Жабы", "team = Frogs", undefined, {
      lanes: "field:location",
      chips: ["field:location", "tags", "assignee"],
    });
    const seen = await view(admin, frogsBoard.id);
    expect(seen.board).toMatchObject({ lanes: "field:location", chips: ["field:location", "tags", "assignee"] });
    expect(seen.dimensions).toEqual([{ key: "location", name: "Локация" }]);
    expect(seen.cards.find((card) => card.key === swamp.key)?.dims).toEqual({
      location: [{ id: "opt-swamp", name: "Болото" }],
    });
  });
});

test("board drop submits contextual fields atomically and preserves failed drafts", async () => {
  const { board, create } = await world();
  const item = await create("Synthetic contextual board drop");
  const shared = await board(admin, "Synthetic contextual board", "");
  const flow = (await get<StatusScheme>(admin, `/api/v1/ticket-types/${item.typeId}/scheme?spaceId=${item.spaceId}`))
    .body;
  const target = flow.statuses.find((status) => status.name === "Discovery")!;
  const zone = shared.zones.find((entry) => entry.statuses.includes(target.name))!;
  await app.db
    .prepare("UPDATE scheme_statuses SET requirements = ? WHERE id = ?")
    .run(JSON.stringify([{ kind: "description" }]), target.id);
  const input = { key: item.key, version: item.version, zoneId: zone.id, statusId: target.id };
  expect((await send(admin, "POST", `/api/v1/boards/${shared.id}/move`, input)).status).toBe(422);
  expect((await get<Ticket>(admin, `/api/v1/tickets/${item.key}`)).body.version).toBe(item.version);
  const result = await send<{ ticket: Ticket }>(admin, "POST", `/api/v1/boards/${shared.id}/move`, {
    ...input,
    changes: { description: "Filled during drag/drop" },
  });
  expect(result.status).toBe(200);
  expect(result.body.ticket.description).toBe("Filled during drag/drop");
  expect(result.body.ticket.statusId).toBe(target.id);
});
