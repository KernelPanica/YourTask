import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, test, vi } from "vitest";
import { DEFAULT_BOARD_PREFS, type StatusScheme, type TicketType } from "@yourtask/contracts";
import { SchemePage } from "../features/setup/SchemePage";
import { BoardSettings } from "../features/boards/BoardSettings";
import type { LoadedBoard } from "../api/boards";
import { I18nProvider } from "../i18n";
import { meFixture, mockApi, problem } from "./utils";

const scheme: StatusScheme = {
  typeId: "type-task",
  spaceId: null,
  inherited: false,
  strictOrder: false,
  wipLimit: null,
  statuses: [
    {
      id: "queued",
      name: "Очередь",
      category: "queue",
      waiting: false,
      outcomes: [],
      requirements: [],
      responsibleRoles: [],
      freezeRequirements: false,
    },
  ],
};
const type = {
  id: "type-task",
  name: "Задача",
  fieldIds: [],
  outcomes: [],
  color: "#123456",
  icon: "circle",
  rollups: {},
} as unknown as TicketType;
const board: LoadedBoard = {
  board: {
    id: "test",
    name: "Доска",
    kind: "custom",
    owner: { kind: "person", personId: "u1", personName: "Анна" },
    query: "",
    lanes: "none",
    sort: "due",
    doneDays: 14,
    chips: [],
    tqlLanes: [],
    tqlChips: [],
    canEdit: true,
    zones: [{ id: "backlog", name: "Бэклог", parentId: null, statuses: ["Очередь"], wipLimit: null }],
  },
  prefs: DEFAULT_BOARD_PREFS,
  cards: [],
  statuses: [],
  overflow: 0,
} as unknown as LoadedBoard;

const zoneCatalog = (...statuses: string[]) => ({
  status: 200,
  body: { items: [{ typeId: type.id, typeName: type.name, statuses }] },
});
const statusNames = "GET /api/v1/ticket-types/schemes/status-names";

function harness(path: string, content: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>
      <I18nProvider locale="ru">
        <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
  return { client, ...render(content, { wrapper }) };
}

function schemeApi() {
  mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru", "superadmin") }),
    "GET /api/v1/ticket-types/type-task": () => ({ status: 200, body: type }),
    "GET /api/v1/ticket-types/type-task/scheme": () => ({ status: 200, body: scheme }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
  });
}

describe("settings feedback and draft protection", () => {
  test("scheme keeps dirty edits across refetches and locks fields until a slow save completes", async () => {
    schemeApi();
    const originalFetch = vi.mocked(globalThis.fetch).getMockImplementation()!;
    let complete!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      init?.method === "PUT"
        ? new Promise<Response>((resolve) => {
            complete = resolve;
          })
        : originalFetch(input, init),
    );
    const { client } = harness(
      "/types/type-task/scheme",
      <Routes>
        <Route path="/types/:id/scheme" element={<SchemePage />} />
      </Routes>,
    );
    const user = userEvent.setup();
    const name = await screen.findByDisplayValue("Очередь");
    await user.clear(name);
    await user.type(name, "Версия А");
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(name).toHaveValue("Версия А");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(name).toBeDisabled());
    expect(screen.getByRole("button", { name: "Добавить статус" })).toBeDisabled();
    await act(async () => {
      complete(Response.json({ ...scheme, statuses: [{ ...scheme.statuses[0], name: "Версия А" }] }));
    });
    await screen.findByText("Сохранено");
    expect(name).toBeEnabled();
    expect(name).toHaveValue("Версия А");
    await user.clear(name);
    await user.type(name, "Версия Б");
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(name).toHaveValue("Версия Б");
    expect(screen.queryByText("Сохранено")).not.toBeInTheDocument();
  });

  test("zone success stays on zones; a failed deletion shows a retry and clears stale success", async () => {
    let attempts = 0;
    let zoneAttempts = 0;
    mockApi({
      [statusNames]: () => zoneCatalog("Очередь"),
      "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
      "PUT /api/v1/boards/test/zones": () =>
        ++zoneAttempts === 1 ? problem(503, "zones_failed") : { status: 200, body: board.board },
      "PATCH /api/v1/boards/test": () => ({ status: 200, body: board.board }),
      "DELETE /api/v1/boards/test": () => (++attempts === 1 ? problem(503, "delete_failed") : { status: 204 }),
    });
    harness(
      "/board",
      <Routes>
        <Route path="/board" element={<BoardSettings data={board} onClose={() => {}} />} />
        <Route path="/boards" element={<p>Список досок</p>} />
      </Routes>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Зоны" }));
    await user.click(screen.getByRole("button", { name: "Сохранить зоны" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Основное" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Зоны" }));
    await user.click(screen.getByRole("button", { name: "Сохранить зоны" }));
    expect(await screen.findByText("Сохранено")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Основное" }));
    expect(screen.queryByText("Сохранено")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText("Сохранено")).toBeVisible();
    await user.click(screen.getByText("Удаление доски"));
    await user.click(screen.getByRole("button", { name: "Удалить доску" }));
    await user.click(screen.getByRole("button", { name: "Подтвердить удаление" }));
    expect(await screen.findByRole("button", { name: "Повторить удаление" })).toBeEnabled();
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText("Сохранено")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Повторить удаление" }));
    expect(await screen.findByText("Список досок")).toBeVisible();
    expect(attempts).toBe(2);
  });

  test("board refetch refreshes clean sections and preserves unsaved zone changes", async () => {
    mockApi({
      [statusNames]: () => zoneCatalog("Очередь"),
      "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
    });
    const { rerender } = harness("/board", <BoardSettings data={board} onClose={() => {}} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Зоны" }));
    await user.click(screen.getByRole("button", { name: /Бэклог/, expanded: false }));
    const zoneName = screen.getByRole("textbox", { name: "Зона" });
    await user.clear(zoneName);
    await user.type(zoneName, "Мой черновик");
    rerender(
      <BoardSettings
        data={{
          ...board,
          board: { ...board.board, name: "Обновлено", zones: [{ ...board.board.zones[0]!, name: "С сервера" }] },
        }}
        onClose={() => {}}
      />,
    );
    expect(zoneName).toHaveValue("Мой черновик");
    await user.click(screen.getByRole("tab", { name: "Основное" }));
    expect(screen.getByRole("textbox", { name: "Название доски" })).toHaveValue("Обновлено");
  });
  test("searches real scheme statuses and preserves values outside the scheme", async () => {
    let payload: unknown;
    mockApi({
      "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [type] } }),
      [statusNames]: () => zoneCatalog("Очередь", "Готово"),
      "PUT /api/v1/boards/test/zones": (init) => {
        payload = JSON.parse(String(init?.body));
        return { status: 200, body: board.board };
      },
    });
    const custom = {
      ...board,
      board: { ...board.board, zones: [{ ...board.board.zones[0]!, statuses: ["Очередь", "Старый статус"] }] },
    };
    harness("/board", <BoardSettings data={custom} onClose={() => {}} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Зоны" }));
    await screen.findByText("Статусы без колонки");
    await user.click(screen.getByRole("button", { name: /Бэклог/, expanded: false }));
    expect(screen.getByRole("checkbox", { name: /Старый статус/ })).toBeChecked();
    await user.type(screen.getByRole("textbox", { name: "Поиск статуса" }), "Гото");
    expect(screen.queryByRole("checkbox", { name: /Старый статус/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Готово" }));
    await user.click(screen.getByRole("button", { name: "Сохранить зоны" }));
    await waitFor(() =>
      expect(payload).toEqual({
        zones: [expect.objectContaining({ statuses: ["Очередь", "Старый статус", "Готово"] })],
      }),
    );
  });

  test("a failed catalog request does not mislabel selected statuses and retry preserves a draft", async () => {
    let requests = 0;
    mockApi({
      "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [type] } }),
      [statusNames]: () => (++requests === 1 ? problem(503, "failed") : zoneCatalog("Очередь", "Готово")),
    });
    harness("/board", <BoardSettings data={board} onClose={() => {}} />);
    const user = userEvent.setup();
    expect(requests).toBe(0);
    await user.click(screen.getByRole("tab", { name: "Зоны" }));
    await user.click(screen.getByRole("button", { name: /Бэклог/, expanded: false }));
    const retry = await screen.findByRole("button", { name: "Повторить загрузку схем" });
    expect(screen.getByRole("checkbox", { name: "Очередь" })).toBeChecked();
    expect(screen.queryByText(/вне схемы/)).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Зона" }), " 2");
    await user.click(retry);
    expect(await screen.findByRole("checkbox", { name: "Готово" })).not.toBeChecked();
    expect(screen.getByRole("textbox", { name: "Зона" })).toHaveValue("Бэклог 2");
    expect(screen.getByRole("checkbox", { name: "Очередь" })).toBeChecked();
    expect(requests).toBe(2);
  });

  test("close guard keeps drafts, can return to editing and saves both sections", async () => {
    const close = vi.fn();
    let guard: (() => void) | null = null;
    const savedSections: string[] = [];
    mockApi({
      [statusNames]: () => zoneCatalog("Очередь"),
      "GET /api/v1/fields": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
      "PATCH /api/v1/boards/test": () => {
        savedSections.push("general");
        return { status: 200, body: board.board };
      },
      "PUT /api/v1/boards/test/zones": () => {
        savedSections.push("zones");
        return { status: 200, body: board.board };
      },
    });
    harness(
      "/board",
      <BoardSettings
        data={board}
        onClose={close}
        registerCloseGuard={(handler) => {
          guard = handler;
        }}
      />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Название доски" }), " черновик");
    await user.click(screen.getByRole("tab", { name: "Зоны" }));
    await user.click(screen.getByRole("button", { name: /Бэклог/, expanded: false }));
    await user.type(screen.getByRole("textbox", { name: "Зона" }), " новая");
    act(() => guard?.());
    await user.click(screen.getByRole("button", { name: "Вернуться к редактированию" }));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Зона" })).toHaveValue("Бэклог новая");
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    await user.click(screen.getByRole("button", { name: "Сохранить и закрыть" }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(savedSections).toEqual(["general", "zones"]);
  });
});
