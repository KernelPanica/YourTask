import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi, afterEach } from "vitest";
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

describe("scheme workspace", () => {
  afterEach(() => vi.unstubAllGlobals());
  function fixture() {
    const scheme = {
      typeId: story.id,
      spaceId: null,
      inherited: false,
      strictOrder: true,
      wipLimit: null,
      statuses: ["Очередь", "Работа", "Готово"].map((name, index) => ({
        id: `status-${index}`,
        name,
        category: "queue",
        waiting: false,
        outcomes: [],
        requirements: index === 1 ? [{ kind: "description" }] : [],
        responsibleRoles: [],
        freezeRequirements: false,
      })),
    };
    const calls = api({
      "GET /api/v1/ticket-types/type-story/scheme": () => ({ status: 200, body: scheme }),
      "PUT /api/v1/ticket-types/type-story/scheme": (init) => ({
        status: 200,
        body: { ...scheme, ...JSON.parse(String(init?.body)) },
      }),
    });
    return { scheme, calls };
  }
  test("summarizes requirements and actual outgoing transitions, expands without changing payload", async () => {
    const { scheme, calls } = fixture();
    const user = userEvent.setup();
    renderApp("/types/type-story/scheme");
    const sequence = within(await screen.findByRole("list", { name: "Последовательность статусов" }));
    await user.click(sequence.getByRole("button", { name: /Работа/ }));
    expect(screen.getByText("Для перехода нужны: Описание")).toBeInTheDocument();
    expect(screen.getByText(/Разрешённые переходы:/).parentElement).toHaveTextContent("Очередь · Готово");
    expect(screen.queryByRole("group", { name: "Работа: Требования при входе" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Изменить" }));
    expect(screen.getByRole("checkbox", { name: "Описание" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Скрыть условия" }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText("Сохранено");
    const put = calls.find(({ method }) => method === "PUT");
    expect(JSON.parse(String(put?.init?.body)).statuses).toEqual(scheme.statuses);
  });
  test("an empty name in an unselected status opens its field on save", async () => {
    const { calls } = fixture();
    const user = userEvent.setup();
    renderApp("/types/type-story/scheme");
    await screen.findByDisplayValue("Очередь");
    await user.clear(screen.getByLabelText("Статус"));
    const sequence = within(screen.getByRole("list", { name: "Последовательность статусов" }));
    await user.click(sequence.getByRole("button", { name: /Работа/ }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByLabelText("Статус")).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent("Введите название статуса");
    expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(0);
  });
  test("mobile selection moves focus into detail and returns to selected row with draft retained", async () => {
    fixture();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    const user = userEvent.setup();
    renderApp("/types/type-story/scheme");
    const sequence = within(await screen.findByRole("list", { name: "Последовательность статусов" }));
    await user.click(sequence.getByRole("button", { name: /Работа/ }));
    expect(screen.getByRole("list", { name: "Настройки статуса" })).toHaveFocus();
    await user.clear(screen.getByLabelText("Статус"));
    await user.type(screen.getByLabelText("Статус"), "Черновик");
    await user.click(screen.getByRole("button", { name: "К списку статусов" }));
    expect(sequence.getByRole("button", { name: /Черновик/ })).toHaveFocus();
    await user.click(sequence.getByRole("button", { name: /Очередь/ }));
    await user.click(screen.getByRole("button", { name: /Сохранить/ }));
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();
  });
});
