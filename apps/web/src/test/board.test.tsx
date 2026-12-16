import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_BOARD_PREFS,
  starterZones,
  type BoardCard,
  type BoardStatusOption,
  type BoardView,
} from "@yourtask/contracts";
import { personalKey } from "../features/boards/board-personal";
import { meFixture, mockApi, problem, renderApp } from "./utils";

/** YT-16: доска — зоны, детализация, перенос с выбором статуса, причины отказа, просрочка (R-2.18, R-2.19, R-3.3). */
const st = (id: string, name: string, category: BoardStatusOption["category"] = "in_progress", waiting = false) => ({
  id,
  name,
  category,
  waiting,
  outcomes: category === "done" ? ["done", "cancelled"] : [],
});
const story = [
  st("s-backlog", "Backlog", "queue"),
  st("s-discovery", "Discovery"),
  st("s-analysis", "Analysis"),
  st("s-creation", "Creation"),
  st("s-creation-done", "Creation Done", "in_progress", true),
  st("s-implementation", "Implementation"),
  st("s-test", "Test"),
  st("s-done", "Done", "done"),
];
const bug = [
  st("b-backlog", "Backlog", "queue"),
  st("b-implementation", "Implementation"),
  st("b-review", "Review"),
  st("b-test", "Test"),
  st("b-done", "Done", "done"),
];

const card = (key: string, title: string, extra: Partial<BoardCard> = {}): BoardCard => ({
  id: `id-${key}`,
  key,
  title,
  typeId: "type-story",
  spaceId: "space-production",
  statusId: "s-backlog",
  statusName: "Backlog",
  category: "queue",
  waiting: false,
  outcome: null,
  scheme: "type-story:space-production",
  version: 3,
  priority: "normal",
  assignees: [{ id: "u1", name: "Анна Тестова", email: "anna@yourspace.test", deactivated: false }],
  numbers: ["1.2"],
  due: null,
  overdue: false,
  team: { id: "t-frogs", name: "Жабы" },
  streams: [{ id: "g-gd", name: "ГД" }],
  parents: [{ id: "id-AOS-1", key: "AOS-1", title: "Боевая система" }],
  progress: null,
  blocked: false,
  tags: [],
  dims: {},
  rank: null,
  canMove: true,
  ...extra,
});

function boardView(cards: BoardCard[], prefs = DEFAULT_BOARD_PREFS): BoardView & { overflow: number } {
  return {
    board: {
      id: "b-frogs",
      name: "Жабы",
      kind: "custom",
      owner: { kind: "space", spaceId: "space-production", spaceName: "Производство", spaceSlug: "production" },
      query: "team = Frogs or involvedTeams = Frogs",
      canEdit: true,
      lanes: "parent",
      sort: "due",
      doneDays: 14,
      chips: ["stream", "type"],
      tqlLanes: [],
      tqlChips: [],
      zones: starterZones().map((zone) => (zone.id === "Production" ? { ...zone, wipLimit: 1 } : zone)),
    },
    prefs,
    cards,
    schemes: { "type-story:space-production": story, "type-bug:space-production": bug },
    hiddenDone: 2,
    dimensions: [],
    laneHits: {},
    chipHits: {},
    refine: null,
    overflow: 0,
    tookMs: 12,
  };
}

const types = [
  { id: "type-story", key: "story", name: "Стори", color: "#16a34a", icon: "book-open", outcomes: [] },
  {
    id: "type-bug",
    key: "bug",
    name: "Баг",
    color: "#dc2626",
    icon: "bug",
    outcomes: [{ key: "fixed", label: "Исправлено" }],
  },
];

function api(view: ReturnType<typeof boardView>, extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru") }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/notifications": () => ({ status: 200, body: { items: [], unread: 0 } }),
    "GET /api/v1/products": () => ({ status: 200, body: { products: [] } }),
    "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/boards/b-frogs/sprints?include=none": () => ({ status: 200, body: { items: [], canManage: false } }),
    "GET /api/v1/boards/b-frogs": () => ({ status: 200, body: view }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: types } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [{ key: "due_date", name: "Срок" }] } }),
    "PUT /api/v1/boards/b-frogs/prefs": (init) => ({ status: 200, body: JSON.parse(String(init?.body)) }),
    ...extra,
  });
}

const transfer = () => ({ setData() {}, getData: () => "", effectAllowed: "", dropEffect: "" });
async function drag(key: string, columnLabel: string) {
  const source = await screen.findByRole("article", { name: new RegExp(`^${key} `) });
  const row = source.closest(".board-row") as HTMLElement;
  const target = within(row).getByRole("group", { name: columnLabel });
  const dataTransfer = transfer();
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer, clientX: 100, clientY: 100 });
}

describe("board", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
  });
  test("restores selected card fields and configured type color", async () => {
    localStorage.setItem(
      personalKey(meFixture("ru").user.id, "b-frogs"),
      JSON.stringify({ cardFields: ["status"], cardColor: "type" }),
    );
    api(boardView([card("AOS-701", "Личный вид")]));
    renderApp("/boards/b-frogs");
    const item = await screen.findByRole("article", { name: "AOS-701 Личный вид" }, { timeout: 3000 });
    expect(within(item).getByText("Backlog")).toBeInTheDocument();
    expect(within(item).queryByText("Анна Тестова")).not.toBeInTheDocument();
    expect(within(item).queryByText("1.2")).not.toBeInTheDocument();
    expect(item.style.borderInlineStart).toContain("4px solid");
    await waitFor(() => expect(item.style.borderInlineStart).toMatch(/22.*163.*74|#16a34a/));
  });
  test.each([true, false])("absence date period is sent with explicit placement (mapped=%s)", async (mapped) => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value() {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value() {
        this.removeAttribute("open");
      },
    });
    const view = boardView([]);
    if (mapped) view.board.zones[0]!.statuses.push("Запланировано");
    const calls = api(view, {
      "GET /api/v1/spaces": () => ({
        status: 200,
        body: { items: [{ id: "space-production", name: "Производство", rights: ["view", "create"] }] },
      }),
      "GET /api/v1/ticket-types": () => ({
        status: 200,
        body: {
          items: [
            {
              id: "type-absence",
              key: "Absence",
              name: "Отсутствие",
              color: "#123456",
              icon: "calendar",
              outcomes: [],
              templates: [],
            },
          ],
        },
      }),
      "GET /api/v1/ticket-types/type-absence/scheme?spaceId=space-production": () => ({
        status: 200,
        body: { statuses: [st("status-absence-planned", "Запланировано", "queue")] },
      }),
      "POST /api/v1/boards/b-frogs/tickets": () => ({
        status: 201,
        body: { ticket: { key: "AOS-999" }, onBoard: true },
      }),
    });
    renderApp("/boards/b-frogs");
    fireEvent.click((await screen.findAllByRole("button", { name: /^Создать в/ }))[0]!);
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Создать" });
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Первый день отсутствия"), { target: { value: "2027-01-03" } });
    fireEvent.change(within(dialog).getByLabelText("Последний день отсутствия"), { target: { value: "2027-01-02" } });
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Последний день отсутствия"), { target: { value: "2027-01-05" } });
    if (!mapped) {
      expect(submit).toBeDisabled();
      fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Создать в начальном статусе/ }));
    }
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.submit(submit.closest("form")!);
    await waitFor(() =>
      expect(calls.some(({ method, path }) => method === "POST" && path === "/api/v1/boards/b-frogs/tickets")).toBe(
        true,
      ),
    );
    const body = JSON.parse(
      String(
        calls.find(({ method, path }) => method === "POST" && path === "/api/v1/boards/b-frogs/tickets")!.init?.body,
      ),
    );
    expect(body).toMatchObject({ typeId: "type-absence", startDate: "2027-01-03", endDate: "2027-01-05" });
    if (mapped) expect(body).toMatchObject({ zoneId: view.board.zones[0]!.id, statusId: "status-absence-planned" });
    else {
      expect(body).not.toHaveProperty("zoneId");
      expect(body).not.toHaveProperty("statusId");
    }
  });

  test("person preview keeps navigation and disables board writes even for an editable board", async () => {
    const calls = api(boardView([card("AOS-610", "Просмотр")]), {
      "GET /api/v1/me": () => ({
        status: 200,
        body: { ...meFixture(), lens: { kind: "person", id: "p", name: "Анна", show: false } },
      }),
      "GET /api/v1/spaces": () => ({
        status: 200,
        body: { items: [{ id: "space-production", rights: ["create", "bulk", "boards_space"] }] },
      }),
    });
    renderApp("/boards/b-frogs");
    const article = await screen.findByRole("article", { name: "AOS-610 Просмотр" });
    expect(article).toHaveAttribute("draggable", "false");
    expect(within(article).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Настроить" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Создать в/ })).toBeNull();
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });
  test.each(["compact", "normal", "detailed"] as const)(
    "shows server aging text and icon at %s density",
    async (density) => {
      api(
        boardView([card("AOS-610", "Старый тикет", { aged: true }), card("AOS-611", "Новый тикет", { aged: false })], {
          ...DEFAULT_BOARD_PREFS,
          density,
        }),
      );
      renderApp(`/boards/b-frogs?density=${density}`);
      const aged = await screen.findByRole("article", { name: "AOS-610 Старый тикет" });
      expect(within(aged).getByText("Долго в статусе")).toBeVisible();
      expect(within(aged).getByText("Долго в статусе").querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      expect(
        within(screen.getByRole("article", { name: "AOS-611 Новый тикет" })).queryByText("Долго в статусе"),
      ).not.toBeInTheDocument();
    },
  );

  test("shows one authorised overload banner and the ranked workload", async () => {
    const assigned = card("AOS-610", "Переключение героя");
    const anna = assigned.assignees[0]!;
    const loads = [
      { person: anna, load: 5, norm: 2, level: "over" as const, audience: { pms: [], leads: [] }, teams: [] },
      {
        person: { ...anna, id: "u2", name: "Бен Тестер" },
        load: 4,
        norm: 3,
        level: "over" as const,
        audience: { pms: [], leads: [] },
        teams: [],
      },
      {
        person: { ...anna, id: "u3", name: "Вера Тестова" },
        load: 3,
        norm: 2,
        level: "over" as const,
        audience: { pms: [], leads: [] },
        teams: [],
      },
    ];
    const view = boardView([assigned]);
    view.wip = {
      panel: loads,
      banner: loads,
      selfOverloaded: false,
      teams: [{ id: "t-frogs", name: "Жабы", size: 5, overloaded: 3 }],
      teamShare: 34,
      blocked: false,
    };
    api(view);
    renderApp("/boards/b-frogs");
    const banner = await screen.findByRole("region", { name: "Перегруз участников" });
    expect(
      within(banner)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["Анна Тестова: перегруз 5 / 2", "Бен Тестер: перегруз 4 / 3", "Вера Тестова: перегруз 3 / 2"]);
    expect(within(banner).getByText("Перегружена команда «Жабы»")).toBeVisible();
    expect(
      within(screen.getByRole("article", { name: "AOS-610 Переключение героя" })).getByText(
        "Анна Тестова: перегруз 5 / 2",
      ),
    ).toBeVisible();
  });

  test("hides member workload on personal boards and links to the ticket's space workflow", async () => {
    const assigned = card("AOS-610", "Личный обзор");
    const view = boardView([assigned]);
    view.board.owner = { kind: "person", userId: "u1" };
    const load = {
      person: assigned.assignees[0]!,
      load: 5,
      norm: 2,
      level: "over" as const,
      audience: { pms: [], leads: [] },
      teams: [],
    };
    view.wip = { panel: [load], banner: [load], selfOverloaded: true, teams: [], teamShare: 34, blocked: false };
    api(view);
    renderApp("/boards/b-frogs");
    const ticket = await screen.findByRole("article", { name: "AOS-610 Личный обзор" });
    expect(screen.queryByRole("region", { name: "Перегруз участников" })).not.toBeInTheDocument();
    expect(screen.queryByText("Загрузка участников")).not.toBeInTheDocument();
    expect(within(ticket).queryByText("Анна Тестова: перегруз 5 / 2")).not.toBeInTheDocument();
    const workflows = screen.getByRole("navigation", { name: "Схемы статусов тикетов" });
    expect(await within(workflows).findByRole("link", { name: "Стори · AOS-610" })).toHaveAttribute(
      "href",
      "/types/type-story/scheme?space=space-production",
    );
  });

  test("shows space workflows before the first card without edit permissions", async () => {
    const view = boardView([]);
    view.board.canEdit = false;
    api(view);
    renderApp("/boards/b-frogs");
    const workflows = await screen.findByRole("navigation", { name: "Схемы статусов тикетов" });
    expect(within(workflows).getByRole("link", { name: "Стори · Производство" })).toHaveAttribute(
      "href",
      "/types/type-story/scheme?space=space-production",
    );
    expect(within(workflows).getByRole("link", { name: "Баг · Производство" })).toHaveAttribute(
      "href",
      "/types/type-bug/scheme?space=space-production",
    );
    expect(screen.queryByRole("button", { name: "Настроить" })).not.toBeInTheDocument();
  });

  test("does not infer workflows for an empty personal board", async () => {
    const view = boardView([]);
    view.board.owner = { kind: "person", userId: "u1" };
    api(view);
    renderApp("/boards/b-frogs");
    await screen.findByRole("heading", { level: 1, name: "Жабы" });
    expect(screen.queryByRole("navigation", { name: "Схемы статусов тикетов" })).not.toBeInTheDocument();
  });

  test("asks for and sends an administrator's reason after a rejected WIP move", async () => {
    const requests: Record<string, unknown>[] = [];
    api(boardView([card("AOS-611", "Проверка лимита")]), {
      "POST /api/v1/boards/b-frogs/move": (init) => {
        requests.push(JSON.parse(String(init?.body)));
        return requests.length === 1
          ? {
              status: 409,
              body: {
                ...problem(409, "wip_blocked").body,
                wip: { people: [], scheme: null, zone: null, canOverride: true },
              },
            }
          : { status: 200, body: { ticket: {} } };
      },
    });
    renderApp("/boards/b-frogs");
    await drag("AOS-611", "Производство");
    const chooser = await screen.findByRole("dialog", { name: "Какой статус в «Производство»?" });
    fireEvent.click(within(chooser).getByRole("button", { name: "Creation" }));
    const dialog = await screen.findByRole("dialog", { name: "Исключение из лимита WIP" });
    const confirm = within(dialog).getByRole("button", { name: "Продолжить с исключением" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Причина исключения"), { target: { value: "  Проверка пилота  " } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(requests[1]).toMatchObject({
        key: "AOS-611",
        statusId: "s-creation",
        wipOverride: { reason: "Проверка пилота" },
      }),
    );
  });

  test("a shared task has one top lane with visible parts and a coordinator", async () => {
    const coordinator = { id: "u2", name: "Бен Тестер", email: "ben@yourspace.test", deactivated: false };
    const shared = card("AOS-500", "Общий билд", {
      team: null,
      parents: [],
      involvedTeams: [
        { id: "t-frogs", name: "Жабы" },
        { id: "t-pigs", name: "Хрюшки" },
      ],
      coordinator,
      sharedWork: {
        done: 1,
        total: 2,
        parts: [
          {
            id: "part-one",
            key: "AOS-501",
            title: "Часть Жаб",
            team: { id: "t-frogs", name: "Жабы" },
            statusName: "Creation",
            done: false,
          },
          {
            id: "part-two",
            key: "AOS-502",
            title: "Часть Хрюшек",
            team: { id: "t-pigs", name: "Хрюшки" },
            statusName: "Done",
            done: true,
          },
        ],
      },
    });
    const ordinary = card("AOS-503", "Обычная задача");
    const view = boardView([ordinary, shared]);
    view.board.chips.push("coordinator", "involvedTeams");
    api(view);
    renderApp("/boards/b-frogs");
    const common = await screen.findByRole("button", { name: /Общие/ });
    const rows = document.querySelectorAll(".board-lane");
    expect(rows[0]).toContainElement(common);
    expect(screen.getAllByRole("article", { name: "AOS-500 Общий билд" })).toHaveLength(1);
    expect(screen.getByText("Координатор: Бен Тестер")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Части готовы: 1 из 2" })).toHaveAttribute("value", "1");
    expect(screen.getByRole("group", { name: "Координаторы:" })).toContainElement(
      screen.getByRole("button", { name: "Бен Тестер" }),
    );
    fireEvent.change(screen.getByLabelText("Дорожки:"), { target: { value: "coordinator" } });
    await waitFor(() => expect(screen.getByRole("heading", { name: /Бен Тестер/ })).toBeVisible());
    expect(screen.queryByRole("heading", { name: /^Общие/ })).toBeNull();
  });

  test("my features' rework is shown first and can be marked fixed with its version", async () => {
    const view = boardView([]);
    view.board.kind = "mine";
    const calls = api(view, {
      "GET /api/v1/rework/mine": () => ({
        status: 200,
        body: {
          items: [
            {
              ticket: { id: "bug-id", key: "AOS-6", title: "Камера дёргается", version: 7 },
              feature: { id: "story-id", key: "AOS-5", title: "Смена героя" },
              fixState: "waiting_fix",
              reworkRounds: 2,
              canFix: true,
            },
          ],
        },
      }),
      "POST /api/v1/tickets/AOS-6/rework/fix": () => ({ status: 200, body: {} }),
    });
    renderApp("/boards/b-frogs");
    const rework = await screen.findByRole("region", { name: "Доработка по моим фичам" });
    expect(within(rework).getByText(/ждёт исправления.*круг 2/)).toBeVisible();
    fireEvent.click(within(rework).getByRole("button", { name: "Исправлено" }));
    await waitFor(() => {
      const call = calls.find((call) => call.path.endsWith("/rework/fix"));
      expect(JSON.parse(String(call?.init?.body))).toEqual({ version: 7 });
    });
  });

  test("acceptance bugs nest in their visible feature and the personal chip restores their cards", async () => {
    const feature = card("AOS-5", "Стори в тесте", {
      rework: {
        awaiting: 0,
        active: 1,
        known: 0,
        bugs: [
          {
            id: "id-AOS-6",
            key: "AOS-6",
            title: "Камера дёргается",
            statusName: "Test",
            version: 3,
            decision: "before_acceptance",
            fixState: "waiting_fix",
            rounds: 2,
            assignees: [],
            canFix: false,
          },
        ],
      },
    });
    const childBug = card("AOS-6", "Камера дёргается", {
      typeId: "type-bug",
      scheme: "type-bug:space-production",
      reworkStoryIds: [feature.id],
    });
    const calls = api(boardView([feature, childBug]));
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: "AOS-5 Стори в тесте" });
    expect(screen.queryByRole("article", { name: "AOS-6 Камера дёргается" })).toBeNull();
    expect(screen.getByText(/ждёт исправления.*круг 2/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Баги отдельно" }));
    await screen.findByRole("article", { name: "AOS-6 Камера дёргается" });
    await waitFor(() => {
      const saved = calls.filter((call) => call.method === "PUT" && call.path.endsWith("/prefs"));
      expect(JSON.parse(String(saved.at(-1)?.init?.body))).toMatchObject({ bugsSeparate: true });
    });
  });

  test("zone header: detail 1 / 2 / 3, collapsing a zone; the choice is saved for me only", async () => {
    const calls = api(boardView([card("AOS-5", "Комбо при переключении героя")]));
    renderApp("/boards/b-frogs");
    await screen.findByRole("heading", { name: "Жабы", level: 1 });
    const headers = () => screen.getAllByRole("columnheader").map((cell) => cell.querySelector("strong")?.textContent);
    expect(headers()).toEqual(
      expect.arrayContaining(["Discovery", "Delivery", "Done", "Бэклог", "Производство", "Тест"]),
    );
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    await waitFor(() => expect(headers()).toEqual(["Discovery", "Delivery", "Done"]));
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    await waitFor(() => expect(headers()).toContain("Creation Done"));
    // Свернуть «Delivery» обратно в одну колонку.
    fireEvent.click(screen.getByRole("button", { name: "Свернуть зону «Delivery»" }));
    await waitFor(() => expect(headers()).not.toContain("Производство"));
    const saved = calls.filter((call) => call.method === "PUT" && call.path === "/api/v1/boards/b-frogs/prefs");
    expect(JSON.parse(String(saved.at(-1)?.init?.body))).toMatchObject({ detail: 3, collapsed: ["Delivery"] });
  });

  test("a story dropped into «Production» asks Creation or Implementation, then moves with the chosen status", async () => {
    let moved: Record<string, unknown> | null = null;
    api(boardView([card("AOS-5", "Комбо при переключении героя", { due: "2030-01-10" })]), {
      "POST /api/v1/boards/b-frogs/move": (init) => {
        moved = JSON.parse(String(init?.body));
        return { status: 200, body: { ticket: {} } };
      },
    });
    renderApp("/boards/b-frogs");
    await drag("AOS-5", "Производство");
    const chooser = await screen.findByRole("dialog", { name: "Какой статус в «Производство»?" });
    const options = within(chooser)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(options).toEqual(expect.arrayContaining(["Creation", "Implementation", "Creation Doneожидание"]));
    fireEvent.click(within(chooser).getByRole("button", { name: "Creation" }));
    await waitFor(() =>
      expect(moved).toMatchObject({ key: "AOS-5", version: 3, zoneId: "Production", statusId: "s-creation" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a bug cannot go to «Elaboration»: the reason is explained, nothing is sent", async () => {
    const calls = api(
      boardView([
        card("AOS-432", "Камера дёргается", {
          typeId: "type-bug",
          scheme: "type-bug:space-production",
          statusId: "b-backlog",
        }),
      ]),
    );
    renderApp("/boards/b-frogs");
    await drag("AOS-432", "Проработка");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("«Баг» нельзя перенести в «Проработка»: в схеме этого типа нет статусов зоны");
    expect(alert).toHaveTextContent("Тип проходит эту зону насквозь");
    expect(calls.some((call) => call.path.endsWith("/move"))).toBe(false);
  });

  test("entry requirements: the refusal says what to fill in, in the same words as the ticket card", async () => {
    api(boardView([card("AOS-5", "Комбо")]), {
      "POST /api/v1/boards/b-frogs/move": () => ({
        status: 422,
        body: {
          ...problem(422, "transition_blocked").body,
          errors: [{ field: "values.due_date", message: "fill in the field: Срок" }],
        },
      }),
    });
    renderApp("/boards/b-frogs");
    await drag("AOS-5", "Тест");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("AOS-5 не перенесён в «Test»");
    expect(alert).toHaveTextContent("Срок");
    expect(within(alert).getByRole("link", { name: "Открыть тикет" })).toHaveAttribute("href", "/tickets/AOS-5");
  });

  test("a status without a zone lands in «Not mapped» with a warning; overdue is shown by text and icon, not by colour only", async () => {
    api(
      boardView([
        card("AOS-440", "Ревью камеры", {
          typeId: "type-bug",
          scheme: "type-bug:space-production",
          statusId: "b-review",
          statusName: "Review",
          category: "in_progress",
        }),
        card("AOS-426", "HUD: портреты партии", { due: "2026-01-02", overdue: true }),
      ]),
    );
    renderApp("/boards/b-frogs");
    const status = await screen.findByText(/Статус без зоны: Review/);
    expect(status).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").some((cell) => cell.textContent?.startsWith("Не сопоставлено"))).toBe(
      true,
    );
    expect(screen.getByRole("group", { name: "Не сопоставлено" })).toHaveTextContent("Ревью камеры");
    const late = screen.getByRole("article", { name: /^AOS-426 / });
    expect(within(late).getByText("просрочено")).toBeInTheDocument();
    expect(screen.getByText(/Скрыто завершённых старше 14 дн.: 2/)).toBeInTheDocument();
  });

  test("WIP over the zone limit: «n / limit» and the words «WIP exceeded»; a shared ticket in two lanes is marked and counted once", async () => {
    const shared = card("AOS-418", "Переключение персонажа", {
      statusId: "s-creation",
      statusName: "Creation",
      category: "in_progress",
      parents: [
        { id: "id-AOS-201", key: "AOS-201", title: "Боевая система" },
        { id: "id-AOS-230", key: "AOS-230", title: "Интерфейс боя" },
      ],
    });
    const other = card("AOS-431", "Скрипт смены камеры", {
      statusId: "s-creation",
      statusName: "Creation",
      category: "in_progress",
    });
    api(boardView([shared, other]));
    renderApp("/boards/b-frogs");
    const production = (await screen.findAllByRole("columnheader")).find((cell) =>
      cell.textContent?.startsWith("Производство"),
    ) as HTMLElement;
    expect(production).toHaveTextContent("2 / 1");
    expect(production).toHaveTextContent("WIP превышен");
    const copies = screen.getAllByRole("article", { name: /^AOS-418 / });
    expect(copies).toHaveLength(2);
    expect(within(copies[1] as HTMLElement).getByText(/Тот же тикет/)).toBeInTheDocument();
  });

  test("density and chips: compact hides the tags row; a switched-off chip hides cards, the board stays", async () => {
    api(
      boardView([
        card("AOS-5", "Стори Жаб"),
        card("AOS-6", "Баг Жаб", { typeId: "type-bug", scheme: "type-bug:space-production", statusId: "b-backlog" }),
      ]),
    );
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-6 / });
    await screen.findByRole("button", { name: "Баг" });
    fireEvent.click(within(screen.getByRole("group", { name: "Типы:" })).getByRole("button", { name: "Баг" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: /^AOS-6 / })).toBeNull());
    expect(screen.getByRole("article", { name: /^AOS-5 / })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Плотность:"), { target: { value: "compact" } });
    await waitFor(() => expect(screen.getByRole("article", { name: /^AOS-5 / })).toHaveClass("board-card--compact"));
  });

  test("keyboard: «Move» opens the choice of every allowed status, arrows walk it, Esc closes and returns focus", async () => {
    api(boardView([card("AOS-5", "Комбо")]));
    renderApp("/boards/b-frogs");
    const button = await screen.findByRole("button", { name: "Переместить AOS-5" });
    button.focus();
    fireEvent.click(button);
    const chooser = await screen.findByRole("dialog", { name: "Куда перенести AOS-5?" });
    const options = within(chooser)
      .getAllByRole("button")
      .filter((item) => item.hasAttribute("data-choice"));
    expect(options.map((item) => item.textContent)).toEqual(expect.arrayContaining(["Creation", "Test"]));
    expect(document.activeElement).toBe(options[0]);
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(document.activeElement).toBe(options[1]);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Переместить AOS-5" }));
  });
});

/** YT-17: дорожки по любому разрезу, чипы, ссылка с состоянием (R-2.18, R-2.14). */
describe("lanes, chips and the board link", () => {
  const frogs = { id: "t-frogs", name: "Жабы" };
  const pigs = { id: "t-pigs", name: "Хрюшки" };
  const leadCards = () => [
    card("AOS-436", "Баланс урона партии", { team: frogs }),
    card("AOS-470", "Лут сундуков в локации", { team: pigs }),
    card("AOS-125", "Правила дружбы напарников", { team: null }),
  ];
  const lead = (cards: BoardCard[], extra: Partial<BoardView["board"]> = {}, view: Partial<BoardView> = {}) => {
    const base = boardView(cards);
    return {
      ...base,
      ...view,
      board: {
        ...base.board,
        name: "Лид ГД",
        lanes: "team" as const,
        chips: ["team" as const, "type" as const],
        ...extra,
      },
    };
  };
  const laneTitles = () =>
    screen.queryAllByRole("heading", { level: 2 }).map((heading) => heading.querySelector("button")?.textContent);

  test("the GD lead sees lanes for every team and «No feature team», and switches «Frogs» off without leaving", async () => {
    const calls = api(lead(leadCards()));
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-436 / });
    expect(laneTitles()).toEqual(["Жабы", "Хрюшки", "Без фичекоманды"]);
    const teams = screen.getByRole("group", { name: "Команды:" });
    expect(within(teams).getByRole("button", { name: "Без значения" })).toBeInTheDocument();
    fireEvent.click(within(teams).getByRole("button", { name: "Жабы" }));
    await waitFor(() => expect(laneTitles()).toEqual(["Хрюшки", "Без фичекоманды"]));
    expect(within(teams).getByRole("button", { name: "Жабы" })).toHaveAttribute("aria-pressed", "false");
    // Состояние чипа — личное: ушло на сервер и останется после перезагрузки.
    const saved = calls.filter((call) => call.method === "PUT" && call.path.endsWith("/prefs")).at(-1);
    expect(JSON.parse(String(saved?.init?.body)).chipsOff).toEqual(["team:t-frogs"]);
    // «Без значения» скрывает тикеты без команды.
    fireEvent.click(within(teams).getByRole("button", { name: "Без значения" }));
    await waitFor(() => expect(laneTitles()).toEqual(["Хрюшки"]));
  });

  test("the chip state comes back after a reload from my saved settings", async () => {
    api(lead(leadCards(), {}, { prefs: { ...DEFAULT_BOARD_PREFS, chipsOff: ["team:t-frogs"] } }));
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-470 / });
    expect(screen.queryByRole("article", { name: /^AOS-436 / })).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Команды:" })).getByRole("button", { name: "Жабы" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("a ticket with two parents stands in two lanes; the column counter counts it once", async () => {
    const shared = card("AOS-418", "Переключение персонажа", {
      statusId: "s-creation",
      statusName: "Creation",
      category: "in_progress",
      parents: [
        { id: "p1", key: "AOS-201", title: "Боевая система" },
        { id: "p2", key: "AOS-230", title: "Интерфейс боя" },
      ],
    });
    const view = boardView([shared]);
    view.board.zones = view.board.zones.map((zone) => ({ ...zone, wipLimit: null }));
    api(view);
    renderApp("/boards/b-frogs");
    await screen.findAllByRole("article", { name: /^AOS-418 / });
    expect(screen.getAllByRole("article", { name: /^AOS-418 / })).toHaveLength(2);
    const production = screen
      .getAllByRole("columnheader")
      .find((cell) => cell.textContent?.startsWith("Производство")) as HTMLElement;
    expect(production.querySelector(".board-zone__count")).toHaveTextContent("1");
    expect(screen.getByText(/Тот же тикет/)).toBeInTheDocument();
  });

  test("the urgent lane «priority = Urgent» stays on top and takes its cards out of the team lanes", async () => {
    api(
      lead(
        leadCards(),
        { tqlLanes: [{ id: "urgent", name: "Срочно", query: "priority = Urgent" }] },
        { laneHits: { urgent: ["id-AOS-470"] } },
      ),
    );
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-470 / });
    expect(laneTitles()).toEqual(["Срочно", "Жабы", "Без фичекоманды"]);
    expect(within(screen.getByRole("region", { name: "Срочно" })).getByRole("article")).toHaveAccessibleName(
      /^AOS-470 /,
    );
  });

  test("a TQL chip «Only GD guild people» keeps only matching cards when switched on", async () => {
    api(
      lead(
        leadCards(),
        { tqlChips: [{ id: "gd-people", name: "Только люди колодца ГД", query: "assignee.guild = GD" }] },
        { chipHits: { "gd-people": ["id-AOS-436"] } },
      ),
    );
    renderApp("/boards/b-frogs");
    const chip = await screen.findByRole("button", { name: "Только люди колодца ГД" });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByRole("article")).toHaveLength(3);
    fireEvent.click(chip);
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
  });

  test("a link opens the same filter, chips and lanes for a colleague, without touching their own settings", async () => {
    const calls = api(lead(leadCards()), {
      "GET /api/v1/boards/b-frogs?q=priority%20%3D%20Urgent": () => ({
        status: 200,
        body: { ...lead([leadCards()[1] as BoardCard]), refine: "priority = Urgent" },
      }),
    });
    renderApp("/boards/b-frogs?q=priority%20%3D%20Urgent&lanes=stream&off=type:type-bug&detail=1");
    await screen.findByRole("article", { name: /^AOS-470 / });
    expect(screen.getByLabelText("Дорожки:")).toHaveValue("stream");
    expect(screen.getByLabelText("Уточнить:")).toHaveValue("priority = Urgent");
    expect(screen.getByRole("button", { name: "1" })).toHaveAttribute("aria-pressed", "true");
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  test("«Link to the board» copies the address with the current state", async () => {
    let copied = "";
    Object.assign(navigator, { clipboard: { writeText: async (text: string) => void (copied = text) } });
    api(lead(leadCards(), {}, { prefs: { ...DEFAULT_BOARD_PREFS, chipsOff: ["team:t-pigs"], lanes: "team" } }));
    renderApp("/boards/b-frogs");
    fireEvent.click(await screen.findByRole("button", { name: "Ссылка на доску" }));
    await screen.findByText(/Ссылка скопирована/);
    const link = new URL(copied);
    expect(link.searchParams.get("off")).toBe("team:t-pigs");
    expect(link.searchParams.get("lanes")).toBe("team");
    expect(link.searchParams.get("detail")).toBe("2");
  });

  test("two quick changes in a row keep both: a chip switched off and new lanes", async () => {
    const calls = api(lead(leadCards()));
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-436 / });
    fireEvent.click(within(screen.getByRole("group", { name: "Команды:" })).getByRole("button", { name: "Жабы" }));
    fireEvent.change(screen.getByLabelText("Дорожки:"), { target: { value: "stream" } });
    await waitFor(() => expect(screen.getByLabelText("Дорожки:")).toHaveValue("stream"));
    const saved = calls.filter((call) => call.method === "PUT" && call.path.endsWith("/prefs")).at(-1);
    expect(JSON.parse(String(saved?.init?.body))).toMatchObject({ chipsOff: ["team:t-frogs"], lanes: "stream" });
    expect(screen.queryByRole("article", { name: /^AOS-436 / })).toBeNull();
  });

  test("a private TQL template saves on Enter without submitting the board, then restores its query", async () => {
    const items: { id: string; name: string; query: string }[] = [];
    const calls = api(lead(leadCards()), {
      "GET /api/v1/filters": () => ({ status: 200, body: { items } }),
      "POST /api/v1/filters": (init) => {
        const item = { id: "my-template", ...JSON.parse(String(init?.body)) };
        items.push(item);
        return { status: 201, body: item };
      },
    });
    renderApp("/boards/b-frogs");
    const field = await screen.findByLabelText("Уточнить:");
    fireEvent.change(field, { target: { value: "priority = Urgent" } });
    const button = screen.getByRole("button", { name: "Сохранить фильтр" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    const name = screen.getByLabelText("Сохранить как");
    fireEvent.change(name, { target: { value: " Срочные " } });
    fireEvent.keyDown(name, { key: "Enter" });
    await screen.findByRole("option", { name: "Срочные" });
    expect(items).toEqual([
      { id: "my-template", name: "Срочные", query: "priority = Urgent", shared: false, spaceId: null },
    ]);
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Сохранённые фильтры"), { target: { value: "saved:my-template" } });
    expect(field).toHaveValue("priority = Urgent");
    expect(calls.some((c) => c.path.includes("b-frogs?q="))).toBe(false);
  });
});
