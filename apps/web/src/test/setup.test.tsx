import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { meFixture, mockApi, renderApp } from "./utils";

/** YT-04: конструктор типов, шаблонов и оценок в интерфейсе. */
const tshirt = {
  id: "scale-tshirt",
  key: "tshirt",
  name: "Майки",
  kind: "ordinal",
  unit: null,
  system: true,
  values: ["XS", "S", "M", "L", "XL"].map((label) => ({ id: `t-${label}`, label })),
};
const days = { id: "scale-days", key: "days", name: "Дни", kind: "numeric", unit: "дн.", system: true, values: [] };
const converter = {
  spaceId: null,
  inherited: false,
  entries: [
    ["XS", 0.5, 1],
    ["S", 1, 2],
    ["M", 3, 5],
    ["L", 6, 10],
    ["XL", 11, 20],
  ].map(([label, minDays, maxDays]) => ({ scaleId: "scale-tshirt", valueId: `t-${label}`, minDays, maxDays })),
};
const fields = [
  {
    id: "f-size",
    key: "size",
    name: "Размер",
    kind: "estimate",
    options: [],
    multiple: false,
    scaleId: "scale-tshirt",
    dimensionId: null,
    system: true,
  },
  {
    id: "f-days",
    key: "estimate_days",
    name: "Оценка в днях",
    kind: "estimate",
    options: [],
    multiple: false,
    scaleId: "scale-days",
    dimensionId: null,
    system: true,
  },
];
const story = {
  id: "type-story",
  key: "story",
  name: "Стори",
  color: "#16A34A",
  icon: "book-open",
  fieldIds: ["f-size", "f-days"],
  rollups: { status: false, progress: "both", progressByEstimate: false, dates: false, estimates: true },
  allowedParentTypeIds: [],
  outcomes: [
    { key: "done", label: "Выполнено" },
    { key: "cancelled", label: "Отменено" },
  ],
  templates: [
    { id: "template-story", name: "Стори" },
    { id: "template-art", name: "Стори арта" },
  ],
  system: true,
};
const template = {
  id: "template-story",
  typeId: "type-story",
  name: "Стори",
  description: "## Задача\n\n## Критерии приёмки\n- \n\n<script>alert(1)</script>",
  checklist: ["Критерии приёмки проверены"],
  values: { size: "t-M", estimate_days: 6 },
  system: true,
};

function api(overrides: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru", "superadmin") }),
    "GET /api/v1/ticket-templates/template-story": () => ({ status: 200, body: template }),
    "GET /api/v1/ticket-types/type-story": () => ({ status: 200, body: story }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [story] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: fields } }),
    "GET /api/v1/estimate-scales": () => ({ status: 200, body: { items: [tshirt, days] } }),
    "GET /api/v1/estimate-converter": () => ({ status: 200, body: converter }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/people": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/dimensions": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/guilds": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/feature-teams": () => ({ status: 200, body: { items: [] } }),
    ...overrides,
  });
}

describe("ticket setup", () => {
  test("saving a status shows the missing category and outcome beside that status, then saves after correction", async () => {
    const schemePath = "/api/v1/ticket-types/type-story/scheme";
    let scheme = {
      typeId: story.id,
      spaceId: null,
      inherited: false,
      strictOrder: false,
      wipLimit: null as number | null,
      statuses: [
        {
          id: "status-done",
          name: "Готово",
          category: "done",
          waiting: false,
          outcomes: ["done", "cancelled"],
          requirements: [],
          responsibleRoles: [],
          freezeRequirements: false,
        },
      ],
    };
    const calls = api({
      [`GET ${schemePath}`]: () => ({ status: 200, body: scheme }),
      [`PUT ${schemePath}`]: (init) => {
        scheme = { ...scheme, ...JSON.parse(String(init?.body)) };
        scheme.statuses[1]!.id = "status-new";
        return { status: 200, body: scheme };
      },
    });
    const user = userEvent.setup();
    renderApp("/types/type-story/scheme");
    await user.click(await screen.findByRole("button", { name: "Добавить статус" }));
    const draft = within(screen.getByDisplayValue("Новый статус").closest("li")!);
    const category = draft.getByLabelText("Категория");
    const save = screen.getByRole("button", { name: "Сохранить" });
    await user.click(save);
    expect(draft.getByRole("alert")).toHaveTextContent("Выберите категорию статуса");
    expect(category).toHaveFocus();
    expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(0);

    await user.selectOptions(category, "done");
    await user.click(save);
    expect(draft.getByRole("alert")).toHaveTextContent("Выберите хотя бы один исход");
    expect(draft.getByRole("group", { name: "Новый статус: Исходы" })).toHaveFocus();
    expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(0);

    await user.type(screen.getByLabelText("WIP-лимит схемы"), "4");
    await user.click(draft.getByRole("checkbox", { name: "Выполнено" }));
    expect(draft.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(save);
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();
    expect(scheme.wipLimit).toBe(4);
    expect(scheme.statuses[1]).toMatchObject({ name: "Новый статус", category: "done", outcomes: ["done"] });
    expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(1);
  });

  test("status sequence selects one editor, retains edits and order, and reveals an invalid unselected status", async () => {
    const schemePath = "/api/v1/ticket-types/type-story/scheme";
    const status = (id: string, name: string) => ({
      id,
      name,
      category: "queue",
      waiting: false,
      outcomes: [],
      requirements: [],
      responsibleRoles: [],
      freezeRequirements: false,
    });
    const scheme = {
      typeId: story.id,
      spaceId: null,
      inherited: false,
      strictOrder: false,
      wipLimit: null,
      statuses: [status("first", "Очередь"), status("second", "Работа")],
    };
    const calls = api({ [`GET ${schemePath}`]: () => ({ status: 200, body: scheme }) });
    const user = userEvent.setup();
    renderApp("/types/type-story/scheme");
    const sequence = within(await screen.findByRole("list", { name: "Последовательность статусов" }));
    expect(screen.getAllByLabelText("Статус")).toHaveLength(1);
    expect(screen.getByLabelText("Статус")).toHaveValue("Очередь");
    await user.click(sequence.getByRole("button", { name: /Работа/ }));
    await user.clear(screen.getByLabelText("Статус"));
    await user.type(screen.getByLabelText("Статус"), "В работе");
    await user.selectOptions(screen.getByLabelText("Категория"), "");
    await user.click(screen.getByRole("button", { name: /Выше: В работе/ }));
    expect(sequence.getAllByRole("button")[0]).toHaveTextContent("В работе");
    await user.click(sequence.getByRole("button", { name: /Очередь/ }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByLabelText("Статус")).toHaveValue("В работе");
    expect(screen.getByLabelText("Категория")).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent("Выберите категорию статуса");
    expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /Убрать статус В работе/ }));
    expect(screen.getByLabelText("Статус")).toHaveValue("Очередь");
    expect(sequence.getAllByRole("button")).toHaveLength(1);
  });

  test("inherited scheme stays selectable and shows only active requirements without disabled edit fields", async () => {
    const schemePath = "/api/v1/ticket-types/type-story/scheme?spaceId=space-one";
    const scheme = {
      typeId: story.id,
      spaceId: "space-one",
      inherited: true,
      strictOrder: true,
      wipLimit: 3,
      statuses: [
        {
          id: "first",
          name: "Очередь",
          category: "queue",
          waiting: false,
          outcomes: [],
          requirements: [{ kind: "description" }],
          responsibleRoles: [],
          freezeRequirements: false,
        },
        {
          id: "last",
          name: "Готово",
          category: "done",
          waiting: false,
          outcomes: ["done"],
          requirements: [{ kind: "people", role: "tester" }],
          responsibleRoles: ["tester"],
          freezeRequirements: true,
        },
      ],
    };
    const calls = api({ [`GET ${schemePath}`]: () => ({ status: 200, body: scheme }) });
    const user = userEvent.setup();
    renderApp("/types/type-story/scheme?space=space-one");
    const sequence = within(await screen.findByRole("list", { name: "Последовательность статусов" }));
    const details = within(screen.getByRole("list", { name: "Настройки статуса" }));
    expect(details.getByText("Описание")).toBeInTheDocument();
    expect(details.queryByText("Чек-лист заполнен")).not.toBeInTheDocument();
    expect(details.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(details.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Сохранить" })).not.toBeInTheDocument();
    const last = sequence.getByRole("button", { name: /Готово/ });
    last.focus();
    await user.keyboard("{Enter}");
    expect(last).toHaveAttribute("aria-pressed", "true");
    expect(details.getByRole("heading", { name: "Готово" })).toBeInTheDocument();
    expect(details.queryByText("Описание")).not.toBeInTheDocument();
    expect(details.getByText("Выполнено")).toBeInTheDocument();
    expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(0);
  });

  test("story preview: both estimates visible, M shows the converter guide, rollup follows the chosen scale", async () => {
    api();
    renderApp("/templates/template-story");
    const preview = await screen
      .findByRole("region", { name: "Предпросмотр" })
      .catch(() => screen.findByLabelText("Предпросмотр"));
    await waitFor(() => expect(within(preview).getByText("≈ 3–5 дн., ориентир", { exact: false })).toBeInTheDocument());
    expect(within(preview).getByText("M", { exact: false })).toBeInTheDocument();
    expect(within(preview).getByText("6 дн.")).toBeInTheDocument();
    expect(within(preview).getByRole("heading", { name: "Критерии приёмки" })).toBeInTheDocument();
    expect(within(preview).getByText("Критерии приёмки проверены")).toBeInTheDocument();
    // Markdown не превращается в HTML: тег показан как текст.
    expect(within(preview).getByText("<script>alert(1)</script>")).toBeInTheDocument();
    expect(document.querySelector("script[src=''], .md-preview script")).toBeNull();

    // Два таких тикета: в майках M (3–5) + M (3–5) = 6–10 дней → L.
    expect(within(preview).getByRole("status")).toHaveTextContent("L · ≈ 6–10 дн., ориентир");
    await userEvent.selectOptions(within(preview).getByLabelText("Считать в шкале"), "scale-days");
    // В днях у тикета есть своя оценка — 6 дней, конвертер не нужен.
    expect(within(preview).getByRole("status")).toHaveTextContent("≈ 12 дн.");
    expect(within(preview).getByRole("status")).not.toHaveTextContent("приведено");
  });

  test("changing an estimate in the form updates the preview guide", async () => {
    api();
    renderApp("/templates/template-story");
    const size = await screen.findByLabelText("Размер");
    await userEvent.selectOptions(size, "t-S");
    expect(await screen.findByText("≈ 1–2 дн., ориентир", { exact: false })).toBeInTheDocument();
  });

  test("admin creates type «Веха»: name first, colour and icon by default, then the type page", async () => {
    const calls = api({
      "POST /api/v1/ticket-types": (init) => ({
        status: 201,
        body: {
          ...story,
          id: "type-milestone",
          key: "vekha",
          templates: [],
          system: false,
          ...JSON.parse(String(init?.body)),
        },
      }),
      "GET /api/v1/ticket-types/type-milestone": () => ({
        status: 200,
        body: {
          ...story,
          id: "type-milestone",
          name: "Веха",
          key: "vekha",
          color: "#0C5CAB",
          icon: "flag",
          templates: [],
          system: false,
        },
      }),
    });
    renderApp("/types");
    await userEvent.click(await screen.findByRole("button", { name: "Новый тип" }));
    const dialog = screen.getByRole("dialog", { name: "Новый тип" });
    await userEvent.type(within(dialog).getByLabelText("Название"), "Веха");
    await userEvent.click(within(dialog).getByRole("button", { name: "Создать" }));
    expect(await screen.findByRole("heading", { name: "Веха" })).toBeInTheDocument();
    expect(
      JSON.parse(
        String(calls.find((call) => call.method === "POST" && call.path === "/api/v1/ticket-types")?.init?.body),
      ),
    ).toEqual({
      name: "Веха",
      color: "#0C5CAB",
      icon: "flag",
      iconColor: null,
    });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Категория значков" }), "legacy");
    expect(screen.getByRole("radio", { name: "Флаг" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Удалить" })).toBeInTheDocument();
  });

  test("type page reorders fields and saves the order", async () => {
    const calls = api({
      "PATCH /api/v1/ticket-types/type-story": (init) => ({
        status: 200,
        body: { ...story, ...JSON.parse(String(init?.body)) },
      }),
    });
    renderApp("/types/type-story");
    await userEvent.click(await screen.findByRole("button", { name: "Ниже: Размер" }));
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(JSON.parse(String(calls.find((call) => call.method === "PATCH")?.init?.body)).fieldIds).toEqual([
      "f-days",
      "f-size",
    ]);
  });
});

describe("existing type editor capability", () => {
  test("custom type starts as a task and saves its own activity category", async () => {
    const type = { ...story, id: "type-review", key: "review", name: "Проверка", system: false };
    const calls = api({
      "GET /api/v1/me": () => ({ status: 200, body: { ...meFixture(), canEditTicketTypes: true } }),
      "GET /api/v1/ticket-types/type-review": () => ({ status: 200, body: type }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [story, type] } }),
      "PATCH /api/v1/ticket-types/type-review": (init) => ({
        status: 200,
        body: { ...type, ...JSON.parse(String(init?.body)) },
      }),
    });
    renderApp("/types/type-review");
    const category = await screen.findByLabelText("Как учитывать в отчёте активности YourDash");
    expect(category).toHaveValue("task");
    expect(
      within(category)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Задача", "Стори", "Баг", "Не учитывать"]);
    await userEvent.selectOptions(category, "excluded");
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();
    expect(JSON.parse(String(calls.find((c) => c.method === "PATCH")?.init?.body)).activityCategory).toBe("excluded");
    expect(category).toHaveValue("excluded");
  });

  test("PM or lead saves existing global type without create or delete", async () => {
    const calls = api({
      "GET /api/v1/me": () => ({ status: 200, body: { ...meFixture(), canEditTicketTypes: true } }),
      "PATCH /api/v1/ticket-types/type-story": (init) => ({
        status: 200,
        body: { ...story, ...JSON.parse(String(init?.body)) },
      }),
    });
    renderApp("/types/type-story");
    const name = await screen.findByLabelText("Название");
    expect(name).toBeEnabled();
    expect(screen.queryByLabelText("Как учитывать в отчёте активности YourDash")).not.toBeInTheDocument();
    expect(screen.getByText("Изменения типа действуют во всех пространствах.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Удалить" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Создать" })).not.toBeInTheDocument();
    await userEvent.clear(name);
    await userEvent.type(name, "Общая стори");
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();
    expect(JSON.parse(String(calls.find((c) => c.method === "PATCH")?.init?.body)).name).toBe("Общая стори");
  });
  test("capability absent blocks editor", async () => {
    api({
      "GET /api/v1/me": () => ({
        status: 200,
        body: {
          ...meFixture(),
          canEditTicketTypes: false,
        },
      }),
    });
    renderApp("/types/type-story");
    expect(await screen.findByLabelText("Название")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Сохранить" })).not.toBeInTheDocument();
  });
});
