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
    "GET /api/v1/boards/b-frogs/shared-filters": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/boards/b-frogs/hierarchy-views": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/board-filter-catalog": () => ({ status: 200, body: { items: [] } }),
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

async function openBoardPanel(panel: "filters" | "view") {
  fireEvent.click(await screen.findByRole("button", { name: panel === "filters" ? "Фильтры" : "Вид доски" }));
  return screen.findByRole("dialog", { name: panel === "filters" ? "Фильтры" : "Вид доски" });
}
function closeBoardPanel() {
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Закрыть" }));
}

describe("board", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
  });
  test("links disclose their direction in the board without fetching a ticket or exposing hidden hierarchy", async () => {
    const data = card("AOS-701", "Сборка", {
      parents: [
        { id: "p", key: null, title: null },
        { id: "t", key: "AOS-22", title: "Только заголовок", titleOnly: true },
      ],
      children: [{ key: "AOS-4", title: "Клиент" }],
      links: [
        { key: "AOS-6", title: "Вход", typeKey: "blocks", direction: "in", label: "in" },
        { key: "AOS-7", title: "План теста", typeKey: "relates", direction: "in", label: "relates" },
        { key: "AOS-8", title: "Дата релиза", typeKey: "custom", direction: "out", label: "Нужен для" },
      ],
    });
    const view = boardView([data, card("AOS-702", "Без связей", { parents: [] })]);
    view.board.lanes = "none";
    const calls = api(view);
    renderApp("/boards/b-frogs");
    // The first board visit also loads the lazy route on a cold CI runner.
    const item = within(await screen.findByRole("article", { name: "AOS-701 Сборка" }, { timeout: 5000 }));
    expect(item.queryByText("AOS-22")).not.toBeInTheDocument();
    expect(item.getByRole("link", { name: "Дочерняя задача: AOS-4" })).toHaveAttribute("href", "/tickets/AOS-4");
    const button = item.getByRole("button", { name: "Связи: 3" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    const before = calls.length;
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const list = within(item.getByRole("list", { name: "Связи" }));
    const first = list.getByRole("link", { name: "Заблокирован AOS-6 Вход" });
    expect(first).toHaveAttribute("href", "/tickets/AOS-6");
    expect(list.getByText("Связан с")).toBeInTheDocument();
    expect(list.getByText("Нужен для")).toBeInTheDocument();
    expect(calls.length).toBe(before);
    fireEvent.keyDown(first, { key: "Escape" });
    expect(button).toHaveFocus();
    expect(item.queryByRole("list", { name: "Связи" })).not.toBeInTheDocument();
    const empty = within(screen.getByRole("article", { name: "AOS-702 Без связей" }));
    expect(empty.queryByRole("button", { name: /^Связи/ })).not.toBeInTheDocument();
  });

  test("restores selected card fields and configured type color", async () => {
    localStorage.setItem(
      personalKey(meFixture("ru").user.id, "b-frogs"),
      JSON.stringify({ cardFields: ["status"], cardColor: "type" }),
    );
    api(
      boardView([
        card("AOS-701", "Личный вид", {
          links: [{ key: "AOS-8", title: "Релиз", typeKey: "blocks", direction: "out", label: "Блокирует" }],
        }),
      ]),
    );
    renderApp("/boards/b-frogs");
    const item = await screen.findByRole("article", { name: "AOS-701 Личный вид" }, { timeout: 3000 });
    expect(within(item).getByText("Backlog")).toBeInTheDocument();
    expect(within(item).queryByText("Анна Тестова")).not.toBeInTheDocument();
    expect(within(item).queryByText("1.2")).not.toBeInTheDocument();
    expect(within(item).queryByRole("button", { name: /^Связи/ })).not.toBeInTheDocument();
    expect(item.style.borderInlineStart).toContain("4px solid");
    await waitFor(() => expect(item.style.borderInlineStart).toMatch(/22.*163.*74|#16a34a/));
  });
  function mockDialog() {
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
  }
  test("creates in the second team lane with its team and column", async () => {
    mockDialog();
    const view = boardView(
      [
        card("AOS-1", "First", { team: { id: "t1", name: "Hell Pigs" } }),
        card("AOS-2", "Second", { team: { id: "t3", name: "Blizzard Lizzards" } }),
      ],
      { ...DEFAULT_BOARD_PREFS, lanes: "team" },
    );
    view.board.query = "";
    const calls = api(view, {
      "GET /api/v1/spaces": () => ({
        status: 200,
        body: { items: [{ id: "space-production", name: "Производство", rights: ["view", "create"] }] },
      }),
      "GET /api/v1/ticket-types/type-story/scheme?spaceId=space-production": () => ({
        status: 200,
        body: { statuses: story },
      }),
      "POST /api/v1/boards/b-frogs/tickets": () => ({ status: 201, body: { ticket: { key: "AOS-3" }, onBoard: true } }),
    });
    renderApp("/boards/b-frogs");
    expect(await screen.findByRole("button", { name: /^Создать в .*Бэклог.*Hell Pigs/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /^Создать в .*Бэклог.*Blizzard Lizzards/ }));
    const dialog = await screen.findByRole("dialog", { name: /Blizzard Lizzards/ });
    fireEvent.change(within(dialog).getByLabelText(/Название/), { target: { value: "Работа для второй ФТ" } });
    const submit = within(dialog).getByRole("button", { name: "Создать" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/v1/boards/b-frogs/tickets")).toBe(true),
    );
    const post = calls.find((c) => c.method === "POST" && c.path === "/api/v1/boards/b-frogs/tickets")!;
    expect(JSON.parse(String(post.init?.body))).toMatchObject({
      teamId: "t3",
      statusId: "s-backlog",
      zoneId: "Backlog",
    });
  });
  test.each([true, false])("absence date period is sent with explicit placement (mapped=%s)", async (mapped) => {
    mockDialog();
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
    const assigned = card("AOS-610", "Переключение героя", {
      countsLoad: true,
      statusId: "s-implementation",
      statusName: "To Research",
      category: "in_progress",
    });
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
    await openBoardPanel("view");
    expect(screen.getByText("Загрузка участников")).toBeInTheDocument();
    closeBoardPanel();
    expect(
      within(screen.getByRole("article", { name: "AOS-610 Переключение героя" })).getByText(
        "Анна Тестова: перегруз 5 / 2",
      ),
    ).toBeVisible();
  });

  test.each<Partial<BoardCard>>([
    { category: "queue", statusName: "Backlog" },
    { waiting: true },
    { category: "done", statusName: "Completed" },
    { statusName: "  tO rEsEaRcH  " },
    { statusName: "  dOnE  " },
    { outcome: "cancelled" },
    { typeId: "type-absence" },
  ])("hides card overload for excluded work %j while preserving the board banner", async (extra) => {
    const assigned = card("AOS-610", "Исключённая работа", {
      countsLoad: false,
      statusId: "s-implementation",
      statusName: "Implementation",
      category: "in_progress",
      ...extra,
    });
    const view = boardView([assigned]);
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
    const ticket = await screen.findByRole("article", { name: "AOS-610 Исключённая работа" });
    expect(within(ticket).queryByText("Анна Тестова: перегруз 5 / 2")).not.toBeInTheDocument();
    const banner = screen.getByRole("region", { name: "Перегруз участников" });
    expect(within(banner).getByText("Анна Тестова: перегруз 5 / 2")).toBeVisible();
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
    await openBoardPanel("view");
    expect(screen.queryByText("Загрузка участников")).not.toBeInTheDocument();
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
    await openBoardPanel("view");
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
    await openBoardPanel("view");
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
    renderApp("/boards/b-frogs?detail=2");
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
    const common = await screen.findByRole("button", { name: "Общие" });
    const rows = document.querySelectorAll(".board-lane");
    expect(rows[0]).toContainElement(common);
    expect(screen.getAllByRole("article", { name: "AOS-500 Общий билд" })).toHaveLength(1);
    expect(screen.getByText("Координатор: Бен Тестер")).toBeVisible();
    expect(screen.getByRole("progressbar", { name: "Части готовы: 1 из 2" })).toHaveAttribute("value", "1");
    await openBoardPanel("filters");
    expect(screen.getByRole("group", { name: "Координаторы:" })).toContainElement(
      screen.getByRole("button", { name: "Бен Тестер" }),
    );
    closeBoardPanel();
    await openBoardPanel("view");
    fireEvent.change(screen.getByLabelText("Дорожки:"), { target: { value: "coordinator" } });
    closeBoardPanel();
    await waitFor(() => expect(screen.getByRole("heading", { name: /Бен Тестер/ })).toBeVisible());
    expect(
      Array.from(document.querySelectorAll(".board-lane")).some((lane) =>
        within(lane as HTMLElement).queryByRole("heading", { name: /^Общие/ }),
      ),
    ).toBe(false);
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
            statusName: "Приёмка",
            inReview: true,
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
    await openBoardPanel("view");
    fireEvent.click(screen.getByRole("button", { name: "Баги отдельно" }));
    closeBoardPanel();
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
    await openBoardPanel("view");
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    await waitFor(() => expect(headers()).toEqual(["Discovery", "Delivery", "Done"]));
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    await waitFor(() => expect(headers()).toContain("Creation Done"));
    closeBoardPanel();
    // Свернуть «Delivery» обратно в одну колонку.
    fireEvent.click(screen.getByRole("button", { name: "Свернуть зону «Delivery»" }));
    await waitFor(() => expect(headers()).not.toContain("Производство"));
    const saved = calls.filter((call) => call.method === "PUT" && call.path === "/api/v1/boards/b-frogs/prefs");
    expect(JSON.parse(String(saved.at(-1)?.init?.body))).toMatchObject({ detail: 3, collapsed: ["Delivery"] });
  });

  test("centre drop swaps two cards without a status move, keyboard buttons allow single steps", async () => {
    const view = boardView([card("AOS-5", "Первый"), card("AOS-6", "Второй"), card("AOS-7", "Третий")]);
    view.board.sort = "manual";
    const calls = api(view, { "POST /api/v1/boards/b-frogs/order": () => ({ status: 204 }) });
    renderApp("/boards/b-frogs");
    const source = await screen.findByRole("article", { name: "AOS-5 Первый" });
    const target = screen.getByRole("article", { name: "AOS-7 Третий" });
    const dataTransfer = transfer();
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    expect(target).toHaveClass("board-card--drop-swap");
    fireEvent.drop(target, { dataTransfer });
    const requests = () => calls.filter((c) => c.path.endsWith("/order")).map((c) => JSON.parse(String(c.init?.body)));
    await waitFor(() => expect(requests()[0]?.order).toEqual(["AOS-7", "AOS-6", "AOS-5"]));
    expect(requests()[0]?.expected.map((x: BoardCard) => x.key)).toEqual(["AOS-5", "AOS-6", "AOS-7"]);
    await waitFor(() => expect(screen.getAllByRole("article")[0]).toHaveAccessibleName("AOS-5 Первый"));
    fireEvent.click(screen.getByRole("button", { name: "Переместить AOS-5" }));
    expect(screen.getByRole("button", { name: "Выше" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Ниже" }));
    await waitFor(() => expect(requests()[1]?.order).toEqual(["AOS-6", "AOS-5", "AOS-7"]));
    expect(calls.some((c) => c.path.endsWith("/move"))).toBe(false);
  });

  test("a strict workflow shades unavailable columns and refuses drops without writing", async () => {
    const calls = api(boardView([card("AOS-5", "Стори", { unavailableStatusIds: ["s-test"] })]));
    renderApp("/boards/b-frogs");
    const source = await screen.findByRole("article", { name: "AOS-5 Стори" });
    const target = within(source.closest(".board-row") as HTMLElement).getByRole("group", { name: "Тест" });
    const dataTransfer = transfer();
    fireEvent.dragStart(source, { dataTransfer });
    expect(target).toHaveClass("board-cell--cannot");
    fireEvent.drop(target, { dataTransfer });
    expect(await screen.findByRole("alert")).toHaveTextContent("недоступен");
    expect(calls.some((c) => c.path.endsWith("/move") || c.path.endsWith("/order"))).toBe(false);
  });

  test("the board separates the plan from a different deadline and keeps an undated card empty", async () => {
    api(
      boardView([
        card("AOS-41", "Подготовить экран", { startDate: "2030-01-03", endDate: "2030-01-06", due: "2030-01-10" }),
        card("AOS-42", "Согласование", { startDate: null, endDate: null, due: null }),
      ]),
    );
    renderApp("/boards/b-frogs");
    const planned = within(await screen.findByRole("article", { name: /^AOS-41 / }));
    expect(planned.getByTitle(/Начало.*03\.01\.2030.*Окончание.*06\.01\.2030.*Срок.*10\.01\.2030/)).toBeInTheDocument();
    expect(within(screen.getByRole("article", { name: /^AOS-42 / })).queryByTitle(/Начало|Окончание|Срок/)).toBeNull();
  });
  test("a story dropped into «Production» asks Creation or Implementation, then moves with the chosen status", async () => {
    let moved: Record<string, unknown> | null = null;
    api(boardView([card("AOS-5", "Комбо при переключении героя", { due: "2030-01-10" })]), {
      "POST /api/v1/boards/b-frogs/move": (init) => {
        moved = JSON.parse(String(init?.body));
        return { status: 200, body: { ticket: {} } };
      },
    });
    renderApp("/boards/b-frogs?detail=2");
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
    renderApp("/boards/b-frogs?detail=2");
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
          errors: [
            { field: "values.due_date", message: "fill in the field: Срок" },
            { field: "comment.tester", message: "add a comment from the responsible role" },
          ],
        },
      }),
    });
    renderApp("/boards/b-frogs");
    await drag("AOS-5", "Тест");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("AOS-5 не перенесён в «Test»");
    expect(alert).toHaveTextContent("Срок");
    expect(alert).toHaveTextContent("комментарий назначенного тестировщика после перехода в текущий статус");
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
    await openBoardPanel("filters");
    await screen.findByRole("button", { name: "Баг" });
    fireEvent.click(within(screen.getByRole("group", { name: "Типы:" })).getByRole("button", { name: "Баг" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: /^AOS-6 / })).toBeNull());
    expect(screen.getByRole("article", { name: /^AOS-5 / })).toBeInTheDocument();
    closeBoardPanel();
    await openBoardPanel("view");
    fireEvent.change(screen.getByLabelText("Плотность:"), { target: { value: "compact" } });
    await waitFor(() => expect(screen.getByRole("article", { name: /^AOS-5 / })).toHaveClass("board-card--compact"));
  });

  test("hiding empty columns persists the preference and reveals destinations while dragging", async () => {
    const calls = api(boardView([card("AOS-5", "Комбо")]));
    renderApp("/boards/b-frogs");
    const source = await screen.findByRole("article", { name: "AOS-5 Комбо" });
    const headers = () =>
      screen.queryAllByRole("columnheader").map((cell) => cell.querySelector("strong")?.textContent);
    expect(headers()).toContain("Производство");
    await openBoardPanel("filters");
    const checkbox = screen.getByRole("checkbox", { name: "Скрывать пустые колонки" });
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    await waitFor(() => expect(headers()).not.toContain("Производство"));
    await waitFor(() => {
      const saved = calls.filter((call) => call.method === "PUT" && call.path.endsWith("/prefs"));
      expect(JSON.parse(String(saved.at(-1)?.init?.body))).toMatchObject({ hideEmptyColumns: true });
    });
    closeBoardPanel();
    fireEvent.click(screen.getByRole("button", { name: "Переместить AOS-5" }));
    const chooser = await screen.findByRole("dialog", { name: "Куда перенести AOS-5?" });
    expect(within(chooser).getByRole("button", { name: "Creation" })).toBeEnabled();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.dragStart(source, { dataTransfer: transfer() });
    await waitFor(() => expect(headers()).toContain("Производство"));
    fireEvent.dragEnd(source);
    await waitFor(() => expect(headers()).not.toContain("Производство"));
    expect(calls.filter((call) => call.path.endsWith("/prefs"))).toHaveLength(1);
  });

  test("a TQL chip hides the emptied track across all lanes and a drop can fill it again", async () => {
    const first = card("AOS-41", "Камера", { columnKey: "Backlog" });
    const last = card("AOS-42", "Кнопка", {
      statusName: "Creation",
      statusId: "s-creation",
      parents: [],
    });
    const view = boardView([first, last], { ...DEFAULT_BOARD_PREFS, hideEmptyColumns: true });
    view.board.tqlChips = [{ id: "just-first", name: "Только камера", query: "key = AOS-41" }];
    view.chipHits = { "just-first": [first.id] };
    const calls = api(view, {
      "POST /api/v1/boards/b-frogs/move": () => {
        Object.assign(first, { statusId: "s-creation", columnKey: "Creation", statusName: "Creation" });
        return { status: 200, body: { ticket: {} } };
      },
    });
    renderApp("/boards/b-frogs");
    const cells = () =>
      [...document.querySelectorAll(".board-row")].map((row) =>
        [...row.querySelectorAll(".board-cell")].map((cell) => cell.getAttribute("aria-label")),
      );
    await screen.findByRole("article", { name: "AOS-41 Камера" });
    const creation = "Производство · Creation";
    expect(cells()).toEqual([
      ["Бэклог", creation],
      ["Бэклог", creation],
    ]);
    await openBoardPanel("filters");
    fireEvent.click(screen.getByRole("button", { name: "Только камера" }));
    closeBoardPanel();
    await waitFor(() => expect(cells()).toEqual([["Бэклог"]]));
    const dataTransfer = transfer();
    fireEvent.dragStart(screen.getByRole("article", { name: "AOS-41 Камера" }), { dataTransfer });
    const target = screen.getByRole("group", { name: creation });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    await waitFor(() => expect(cells()).toEqual([[creation]]));
    expect(calls.filter((call) => call.path.endsWith("/move"))).toHaveLength(1);
    expect(screen.getByRole("group", { name: creation })).toHaveTextContent("Камера");
  });

  test("hideEmpty URL state hides all columns for an empty board and can be reset", async () => {
    api(boardView([]));
    renderApp("/boards/b-frogs?hideEmpty=1");
    await screen.findByRole("heading", { name: "Жабы", level: 1 });
    await waitFor(() => expect(screen.queryAllByRole("columnheader")).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: "Показать все колонки" }));
    await waitFor(() => expect(screen.getAllByRole("columnheader").length).toBeGreaterThan(0));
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
    Array.from(document.querySelectorAll(".board-lane h2")).map(
      (heading) => heading.querySelector("button")?.textContent,
    );

  test("the GD lead sees lanes for every team and «No feature team», and switches «Frogs» off without leaving", async () => {
    const calls = api(lead(leadCards()));
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-436 / });
    expect(laneTitles()).toEqual(["Жабы", "Хрюшки", "Без фичекоманды"]);
    await openBoardPanel("filters");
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
    await openBoardPanel("filters");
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
    await openBoardPanel("filters");
    const chip = await screen.findByRole("button", { name: "Только люди колодца ГД" });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByRole("article")).toHaveLength(3);
    fireEvent.click(chip);
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
  });

  const invalidRefine = () => ({
    status: 400,
    body: { ...problem(400, "tql_invalid").body, tql: { code: "expected_value", start: 10, end: 10 } },
  });

  test("a bad filter keeps the board and editable input, a correction uses just one request", async () => {
    const calls = api(lead(leadCards()), {
      "GET /api/v1/boards/b-frogs?q=priority%20%3D": invalidRefine,
      "GET /api/v1/boards/b-frogs?q=priority%20%3D%20Urgent": () => ({
        status: 200,
        body: { ...lead([leadCards()[1] as BoardCard]), refine: "priority = Urgent" },
      }),
    });
    renderApp("/boards/b-frogs");
    const card = await screen.findByRole("article", { name: /^AOS-436 / });
    await openBoardPanel("filters");
    const field = screen.getByLabelText("Уточнить:");
    fireEvent.change(field, { target: { value: "priority =" } });
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    await screen.findByText("Нужно значение.");
    expect(field).toHaveValue("priority =");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(card).toBeInTheDocument();
    fireEvent.change(field, { target: { value: "priority = Urgent" } });
    expect(screen.queryByText("Нужно значение.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Применить" }));
    await waitFor(() => expect(card).not.toBeInTheDocument());
    await screen.findByRole("article", { name: /^AOS-470 / });
    expect(calls.filter((call) => call.path.includes("?q="))).toHaveLength(2);
  });

  test("a malformed shared link can be reset directly on the board", async () => {
    api(lead(leadCards()), { "GET /api/v1/boards/b-frogs?q=priority%20%3D": invalidRefine });
    renderApp("/boards/b-frogs?q=priority%20%3D");
    fireEvent.click(await screen.findByRole("button", { name: "Сбросить уточнение" }));
    await screen.findByRole("article", { name: /^AOS-436 / });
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
    await openBoardPanel("view");
    expect(screen.getByLabelText("Дорожки:")).toHaveValue("stream");
    closeBoardPanel();
    await openBoardPanel("filters");
    expect(screen.getByLabelText("Уточнить:")).toHaveValue("priority = Urgent");
    closeBoardPanel();
    await openBoardPanel("view");
    expect(screen.getByRole("button", { name: "1" })).toHaveAttribute("aria-pressed", "true");
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  test("«Link to the board» copies the address with the current state", async () => {
    let copied = "";
    Object.assign(navigator, { clipboard: { writeText: async (text: string) => void (copied = text) } });
    api(lead(leadCards(), {}, { prefs: { ...DEFAULT_BOARD_PREFS, chipsOff: ["team:t-pigs"], lanes: "team" } }));
    renderApp("/boards/b-frogs");
    await openBoardPanel("view");
    fireEvent.click(await screen.findByRole("button", { name: "Ссылка на доску" }));
    await screen.findByText(/Ссылка скопирована/);
    const link = new URL(copied);
    expect(link.searchParams.get("off")).toBe("team:t-pigs");
    expect(link.searchParams.get("lanes")).toBe("team");
    expect(link.searchParams.get("detail")).toBe("3");
  });

  test("two quick changes in a row keep both: a chip switched off and new lanes", async () => {
    const calls = api(lead(leadCards()));
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-436 / });
    await openBoardPanel("filters");
    fireEvent.click(within(screen.getByRole("group", { name: "Команды:" })).getByRole("button", { name: "Жабы" }));
    closeBoardPanel();
    await openBoardPanel("view");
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
    fireEvent.click(await screen.findByRole("button", { name: "Фильтры" }));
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

test.each(["Список", "Дерево"])(
  "%s hands off only the visible keys after mixed chips and empty-value exclusions",
  async (tab) => {
    const view = boardView(
      [
        card("AOS-801", "Off only"),
        card("AOS-802", "Mixed", {
          streams: [
            { id: "g-gd", name: "ГД" },
            { id: "g-other", name: "Other" },
          ],
        }),
        card("AOS-803", "No stream", { streams: [] }),
      ],
      { ...DEFAULT_BOARD_PREFS, chipsOff: ["stream:g-gd", "stream:__none"] },
    );
    view.board.query = "";
    let selection: unknown;
    api(view, {
      "POST /api/v1/boards/b-frogs/selection": (init) => {
        selection = JSON.parse(String(init?.body));
        return { status: 201, body: { query: 'boardSelection("7a1012cb-300e-4d63-8a57-b290572333f3")' } };
      },
    });
    renderApp("/boards/b-frogs");
    await screen.findByRole("article", { name: /^AOS-802 / });
    const navigation = document.querySelector(".board-tabs") as HTMLElement;
    fireEvent.click(within(navigation).getByRole("button", { name: tab }));
    await waitFor(() => expect(selection).toEqual({ keys: ["AOS-802"], refine: "" }));
  },
);
test.each(["sprint-1", "sprint-2"])("%s hands off the exact sprint, including an empty selection", async (selected) => {
  const cards = [card("AOS-811", "Sprint item"), card("AOS-812", "Other item")];
  const view = boardView(cards);
  view.board.query = "";
  const sprint = {
    id: "sprint-1",
    name: "Iteration",
    goal: "",
    state: "active",
    tickets: [{ ...cards[0] }],
    startDate: null,
    endDate: null,
  };
  const emptySprint = { ...sprint, id: "sprint-2", name: "Empty", tickets: [] };
  let selection: unknown;
  api(view, {
    "POST /api/v1/boards/b-frogs/selection": (init) => {
      selection = JSON.parse(String(init?.body));
      return { status: 201, body: { query: 'boardSelection("7a1012cb-300e-4d63-8a57-b290572333f3")' } };
    },
    "GET /api/v1/boards/b-frogs/sprints?include=none": () => ({
      status: 200,
      body: { items: [{ ...sprint, tickets: [] }, emptySprint], canManage: false },
    }),
    "GET /api/v1/boards/b-frogs/sprints?include=sprint-1": () => ({
      status: 200,
      body: { items: [sprint, emptySprint], canManage: false },
    }),
    "GET /api/v1/boards/b-frogs/sprints?include=sprint-2": () => ({
      status: 200,
      body: { items: [sprint, emptySprint], canManage: false },
    }),
  });
  renderApp("/boards/b-frogs");
  await screen.findByRole("article", { name: /^AOS-811 / });
  fireEvent.click(screen.getByRole("button", { name: "Спринты и бэклог" }));
  fireEvent.change(await screen.findByRole("combobox", { name: "Спринт" }), { target: { value: selected } });
  await waitFor(() => expect(screen.queryByRole("article", { name: /^AOS-812 / })).not.toBeInTheDocument());
  const navigation = document.querySelector(".board-tabs") as HTMLElement;
  if (selected === "sprint-2") {
    await waitFor(() => expect(screen.queryByRole("article", { name: /^AOS-811 / })).not.toBeInTheDocument());
  } else {
    expect(await screen.findByRole("article", { name: /^AOS-811 / })).toBeVisible();
  }
  fireEvent.click(within(navigation).getByRole("button", { name: "Список" }));
  await waitFor(() => expect(selection).toEqual({ keys: selected === "sprint-1" ? ["AOS-811"] : [], refine: "" }));
});

test("drag preview explains requirements before dropping without writing, ends cleanly, and menu exposes graph denials", async () => {
  const view = boardView([card("AOS-5", "Стори", { unavailableStatusIds: ["s-done"] })]);
  const calls = api(view, {
    "GET /api/v1/tickets/AOS-5/transition-readiness": () => ({
      status: 200,
      body: {
        version: 3,
        statusId: "s-backlog",
        choices: story
          .filter((s) => !["s-backlog", "s-done"].includes(s.id))
          .map((s) => ({ statusId: s.id, blockers: s.id === "s-test" ? ["values.due_date", "hidden"] : [] })),
      },
    }),
  });
  renderApp("/boards/b-frogs");
  const source = await screen.findByRole("article", { name: "AOS-5 Стори" });
  expect(calls.some((call) => call.path.endsWith("/transition-readiness"))).toBe(false);
  const target = within(source.closest(".board-row") as HTMLElement).getByRole("group", { name: "Тест" });
  fireEvent.dragStart(source, { dataTransfer: transfer() });
  await waitFor(() => expect(target).toHaveTextContent("Срок"));
  expect(target).toHaveTextContent("Обязательное поле скрыто");
  expect(target).toHaveClass("board-cell--required");
  expect(calls.some((call) => call.path.endsWith("/move"))).toBe(false);
  fireEvent.dragEnd(source);
  expect(target).not.toHaveTextContent("Срок");
  fireEvent.click(screen.getByRole("button", { name: "Переместить AOS-5" }));
  const chooser = screen.getByRole("dialog");
  await waitFor(() => expect(chooser).toHaveTextContent("Обязательное поле скрыто"));
  expect(within(chooser).getByRole("button", { name: /^Done/ })).toBeDisabled();
  expect(chooser).toHaveTextContent("один шаг вперёд");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.filter((call) => call.path.endsWith("/transition-readiness"))).toHaveLength(2);
});
