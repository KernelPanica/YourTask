import { focusManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { AppNotification } from "@yourtask/contracts";
import { meFixture, mockApi, renderApp } from "./utils";

/** YT-18 в интерфейсе: колокольчик, пакет, живая запись, всплывающее, настройки, массовая правка. */
const person = { id: "u2", name: "Бен Тестер", email: "ben@yourspace.test", deactivated: false };
const ticket = (key: string, title: string, available = true) => ({
  id: `id-${key}`,
  key: available ? key : null,
  title: available ? title : null,
  available,
});
const note = (id: string, extra: Partial<AppNotification>): AppNotification => ({
  id,
  kind: "status_changed",
  actor: person,
  tickets: [ticket("AOS-5", "Скрипт смены камеры")],
  entries: [
    { ticket: ticket("AOS-5", "Скрипт смены камеры"), from: "Backlog", to: "To Do", excerpt: null, commentId: null },
  ],
  batch: false,
  live: true,
  batchId: null,
  createdAt: "2026-11-21T10:00:00.000Z",
  updatedAt: "2026-11-21T10:00:00.000Z",
  read: false,
  ...extra,
});
const thirty = Array.from({ length: 30 }, (_, index) => ticket(`AOS-${100 + index}`, `Задача ${index + 1}`));

function api(items: () => AppNotification[], extra: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru") }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/products": () => ({ status: 200, body: { products: [] } }),
    "GET /api/v1/notifications": () => {
      const list = items();
      return { status: 200, body: { items: list, unread: list.filter((item) => !item.read).length } };
    },
    "POST /api/v1/notifications/read": () => ({ status: 204 }),
    ...extra,
  });
}

const openBell = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /Уведомления, новых/ }));
  return screen.getByRole("region", { name: "Уведомления" });
};

describe("bell", () => {
  test("a handoff and a requirements revision have distinct messages", async () => {
    api(() => [
      note("handoff", {
        kind: "status_action_required",
        entries: [
          {
            ticket: ticket("AOS-5", "Скрипт смены камеры"),
            from: "Creation",
            to: "Test",
            excerpt: null,
            commentId: null,
          },
        ],
      }),
      note("revision", { kind: "requirements_changed" }),
    ]);
    renderApp("/");
    const panel = await openBell();
    expect(within(panel).getByText(/От вас ждут действия в статусе «Test»/)).toBeVisible();
    expect(within(panel).getByText(/Бен Тестер изменил требования/)).toBeVisible();
  });

  test("saved filter matches have their own bell message", async () => {
    api(() => [note("filter-match", { kind: "filter_matched", actor: null })]);
    renderApp("/");
    const panel = await openBell();
    expect(within(panel).getByText(/Новые совпадения сохранённого фильтра: AOS-5/)).toBeVisible();
  });

  test("the notification panel closes when another navigation control receives focus", async () => {
    api(() => [note("n1", {})]);
    renderApp("/");
    await openBell();
    fireEvent.focusIn(screen.getByRole("button", { name: /Аккаунт:/ }));
    expect(screen.queryByRole("region", { name: "Уведомления" })).toBeNull();
  });

  test("sidebar panel is portalled, retains internal focus, closes outside and restores focus on Escape", async () => {
    api(() => [note("n1", {})]);
    renderApp("/");
    fireEvent.click(await screen.findByRole("button", { name: "Открыть меню" }));
    const panel = await openBell();
    const trigger = screen.getByRole("button", { name: /Уведомления, новых/ });
    expect(panel.parentElement).toBe(document.body);
    const settings = within(panel).getByRole("link", { name: "Настроить" });
    settings.focus();
    expect(panel).toBeInTheDocument();
    fireEvent.keyDown(settings, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Уведомления" })).toBeNull();
    expect(trigger).toHaveFocus();
    expect(document.getElementById("app-sidebar")).toHaveClass("is-open");
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("region", { name: "Уведомления" })).toBeNull();
  });

  test("status change with its path, a batch of 30 as one line, a hidden ticket without its name", async () => {
    api(() => [
      note("n1", {
        entries: [
          {
            ticket: ticket("AOS-5", "Скрипт смены камеры"),
            from: "Backlog",
            to: "To Do",
            excerpt: null,
            commentId: null,
          },
          {
            ticket: ticket("AOS-5", "Скрипт смены камеры"),
            from: "To Do",
            to: "Creation",
            excerpt: null,
            commentId: null,
          },
        ],
      }),
      note("n2", {
        kind: "assigned",
        tickets: thirty,
        entries: thirty.map((item) => ({ ticket: item, from: null, to: null, excerpt: null, commentId: null })),
        batch: true,
        live: false,
      }),
      note("n3", {
        tickets: [ticket("AOS-9", "", false)],
        entries: [{ ticket: ticket("AOS-9", "", false), from: null, to: null, excerpt: null, commentId: null }],
        read: true,
      }),
    ]);
    renderApp("/");
    const panel = await openBell();
    const items = within(panel).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Бен Тестер: AOS-5 «Скрипт смены камеры» — Backlog → To Do → Creation");
    expect(items[0]).toHaveTextContent("новое");
    expect(items[0]).toHaveTextContent("обновлялось 2 раз");
    expect(items[1]).toHaveTextContent("вас назначили на 30 тикетов");
    expect(items[1]).toHaveTextContent("и ещё 27");
    expect(items[1]).toHaveTextContent("одно сообщение на пакет");
    expect(items[2]).toHaveTextContent("Связанный тикет недоступен");
    expect(items[2]).not.toHaveTextContent("новое");
  });

  test("a click marks it read and opens the ticket; a batch opens the search by keys", async () => {
    const calls = api(() => [note("n1", {})]);
    renderApp("/");
    const panel = await openBell();
    fireEvent.click(within(panel).getByRole("button", { name: /Скрипт смены камеры/ }));
    await waitFor(() => expect(calls.some((call) => call.path === "/api/v1/tickets/AOS-5")).toBe(true));
    const read = calls.find((call) => call.method === "POST" && call.path === "/api/v1/notifications/read");
    expect(JSON.parse(String(read?.init?.body))).toEqual({ ids: ["n1"] });
  });

  test("a new event pops up without opening the bell", async () => {
    let list: AppNotification[] = [];
    api(() => list);
    renderApp("/");
    await screen.findByRole("button", { name: "Уведомления" });
    list = [
      note("n1", {
        kind: "commented",
        entries: [
          {
            ticket: ticket("AOS-5", "Скрипт смены камеры"),
            from: null,
            to: null,
            excerpt: "Камера дёргается",
            commentId: "c1",
          },
        ],
      }),
    ];
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    const popup = await screen.findByText(/новый комментарий в AOS-5/);
    expect(popup.closest("[role=status]")).not.toBeNull();
    expect(await screen.findByRole("button", { name: "Уведомления, новых: 1" })).toBeInTheDocument();
  });
});

describe("settings and bulk edit", () => {
  test("each kind of event switches off in the profile", async () => {
    let saved: unknown = null;
    api(() => [], {
      "GET /api/v1/me/notification-settings": () => ({
        status: 200,
        body: {
          items: [
            { kind: "assigned", enabled: true },
            { kind: "mentioned", enabled: true },
            { kind: "status_changed", enabled: true },
            { kind: "commented", enabled: true },
            { kind: "team_ticket_trashed", enabled: true },
          ],
        },
      }),
      "PUT /api/v1/me/notification-settings": (init) => {
        saved = JSON.parse(String(init?.body));
        return { status: 200, body: { items: [{ kind: "status_changed", enabled: false }] } };
      },
    });
    renderApp("/settings/notifications");
    fireEvent.click(await screen.findByRole("checkbox", { name: /^Смена статуса/ }));
    await waitFor(() => expect(saved).toEqual({ items: [{ kind: "status_changed", enabled: false }] }));
  });

  test("email preferences save the morning schedule and validate the time zone", async () => {
    let email = { enabled: true, mode: "batched", timeZone: "UTC", available: true };
    let saved: unknown;
    api(() => [], {
      "GET /api/v1/me/notification-settings": () => ({ status: 200, body: { items: [], email } }),
      "PUT /api/v1/me/notification-settings": (init) => {
        saved = JSON.parse(String(init?.body));
        email = { ...email, ...(saved as { email: typeof email }).email };
        return { status: 200, body: { items: [], email } };
      },
    });
    renderApp("/settings/notifications");
    fireEvent.change(await screen.findByLabelText("Расписание доставки"), { target: { value: "morning" } });
    const zone = screen.getByLabelText("Часовой пояс");
    fireEvent.change(zone, { target: { value: "Mars/Olympus" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить настройки почты" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Укажите корректный часовой пояс");
    expect(saved).toBeUndefined();
    fireEvent.change(zone, { target: { value: "Europe/Moscow" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить настройки почты" }));
    await waitFor(() =>
      expect(saved).toEqual({ email: { enabled: true, mode: "morning", timeZone: "Europe/Moscow" } }),
    );
    expect(await screen.findByText("Сохранено")).toBeInTheDocument();
  });

  test("unconfigured email explains availability and preserves bell controls", async () => {
    api(() => [], {
      "GET /api/v1/me/notification-settings": () => ({
        status: 200,
        body: {
          items: [],
          email: { enabled: false, mode: "batched", timeZone: "UTC", available: false },
        },
      }),
    });
    renderApp("/settings/notifications");
    expect(await screen.findByText(/Доставка почты не настроена/)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Получать уведомления на почту" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Сохранить настройки почты" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /^Смена статуса/ })).toBeEnabled();
  });

  test("search results: explicit page selection → reviewed status package → one atomic confirmation", async () => {
    let body: Record<string, unknown> | null = null;
    const summary = (key: string, title: string) => ({
      id: `id-${key}`,
      key,
      title,
      typeId: "type-task",
      statusId: "s1",
      outcome: null,
      priority: "normal",
      assignees: [],
      blocked: false,
      archived: false,
      updatedAt: "2026-11-19T00:00:00Z",
      titleOnly: false,
      progress: null,
      coverage: 0,
      numbers: [],
      spaceId: "space-production",
    });
    api(() => [], {
      "GET /api/v1/search?q=type%20%3D%20task&limit=100": () => ({
        status: 200,
        body: {
          items: [summary("AOS-1", "Первая"), summary("AOS-2", "Вторая")],
          total: 2,
          query: "type = task",
          tree: { where: null, orderBy: [] },
          tookMs: 5,
        },
      }),
      "GET /api/v1/search/vocabulary": () => ({
        status: 200,
        body: { customFields: [], values: { status: [{ name: "To Do", label: "To Do" }], person: [] } },
      }),
      "GET /api/v1/filters": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/people": () => ({ status: 200, body: { items: [] } }),
      "POST /api/v1/consolidation/capabilities": () => ({
        status: 200,
        body: {
          count: 2,
          maximum: 200,
          selectionDigest: "a".repeat(64),
          items: [summary("AOS-1", "Первая"), summary("AOS-2", "Вторая")],
          statusGroups: [
            {
              id: "tasks",
              name: "Production tasks",
              keys: ["AOS-1", "AOS-2"],
              statuses: [{ name: "To Do", category: "queue", outcomes: [] }],
            },
          ],
          editRights: { edit: false, status: true, assign: false, dates: false },
          allowed: {
            edit: true,
            transfer: false,
            merge: false,
            clone: false,
            parents: false,
            archive: false,
            unarchive: false,
            trash: false,
            restore: false,
          },
        },
      }),
      "POST /api/v1/consolidation/preview": (init) => {
        body = JSON.parse(String(init?.body));
        return {
          status: 200,
          body: {
            id: "status-package",
            count: 2,
            affected: 2,
            items: [
              { ...summary("AOS-1", "Первая"), version: 1 },
              { ...summary("AOS-2", "Вторая"), version: 1 },
            ],
          },
        };
      },
      "POST /api/v1/consolidation/status-package/confirm": () => ({
        status: 200,
        body: { id: "status-package", keys: ["AOS-1", "AOS-2"], undoAvailable: true },
      }),
    });
    renderApp("/search?q=type%20%3D%20task");
    await screen.findByText("Вторая");
    fireEvent.click(screen.getByRole("button", { name: "Добавить текущую страницу" }));
    fireEvent.click(await screen.findByText("Проверенный пакет: перенос, дубли и восстановление"));
    fireEvent.change(await screen.findByLabelText("Production tasks (2)"), { target: { value: "To Do" } });
    expect(body).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Предпросмотр пакета" }));
    const confirm = await screen.findByRole("button", { name: "Подтвердить именно этот пакет" });
    expect(body).toMatchObject({
      selection: { keys: ["AOS-1", "AOS-2"], expectedDigest: "a".repeat(64) },
      action: { kind: "edit", statusTargets: [{ keys: ["AOS-1", "AOS-2"], status: "To Do" }] },
    });
    fireEvent.click(confirm);
    expect(await screen.findByText("Пакет выполнен: 2")).toBeInTheDocument();
  });
});
