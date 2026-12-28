import { createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { SPACE_RIGHTS, meFixture, mockApi, problem, renderApp } from "./utils";

describe("login", () => {
  test("anonymous user is sent to the YourSpace login page", async () => {
    mockApi({
      "GET /api/v1/me": () => problem(401, "unauthenticated"),
      "GET /api/v1/auth/config": () => ({ status: 200, body: { provider: "yourspace" } }),
    });
    renderApp("/", "ru");
    expect(await screen.findByRole("heading", { name: "Вход в YourTask" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Войти через YourSpace" })).toHaveAttribute("href", "/api/v1/auth/login");
    expect(screen.queryByRole("link", { name: /Google/ })).not.toBeInTheDocument();
    expect(screen.getByText("При первом входе профиль YourTask создаётся автоматически.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/пароль/i)).not.toBeInTheDocument();
  });

  test("deep link survives the login round-trip", async () => {
    mockApi({
      "GET /api/v1/me": () => problem(401, "unauthenticated"),
      "GET /api/v1/auth/config": () => ({ status: 200, body: { provider: "yourspace" } }),
    });
    renderApp("/spaces/test", "en");
    const link = await screen.findByRole("link", { name: "Sign in with YourSpace" });
    expect(link).toHaveAttribute("href", "/api/v1/auth/login?returnTo=%2Fspaces%2Ftest");
  });

  test("login errors from the callback are translated by code", async () => {
    mockApi({
      "GET /api/v1/me": () => problem(401, "unauthenticated"),
      "GET /api/v1/auth/config": () => ({ status: 200, body: { provider: "yourspace" } }),
    });
    renderApp("/login?error=mfa_required", "en");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Administrator sign-in requires a second factor from your identity provider.",
    );
  });
});

describe("workspace", () => {
  test("signed-in user sees the empty test space", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru") }),
      "GET /api/v1/spaces": () => ({
        status: 200,
        body: {
          items: [
            {
              id: "sp1",
              slug: "test",
              name: "Тестовое пространство",
              role: "member",
              rights: SPACE_RIGHTS,
              createdAt: "2026-01-01T00:00:00Z",
            },
          ],
        },
      }),
      "GET /api/v1/spaces/test": () => ({
        status: 200,
        body: {
          id: "sp1",
          slug: "test",
          name: "Тестовое пространство",
          role: "member",
          rights: SPACE_RIGHTS,
          enforceSubordination: false,
          createdAt: "2026-01-01T00:00:00Z",
        },
      }),
      "GET /api/v1/tickets?spaceId=sp1&archived=exclude&sort=number": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
    });
    renderApp("/spaces", "ru");
    await userEvent.click(await screen.findByRole("link", { name: /Тестовое пространство/ }));
    await userEvent.click(await screen.findByRole("link", { name: "Тикеты" }));
    expect(await screen.findByText("В пространстве пока нет тикетов")).toBeInTheDocument();
  });

  test("PM has direct access to grants from organization", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru") }),
      "GET /api/v1/spaces": () => ({
        status: 200,
        body: { items: [{ id: "s", slug: "s", name: "Team", rights: [], canDelegate: true }] },
      }),
      "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
    });
    renderApp("/");
    const group = await screen.findByRole("group", { name: "Организация" });
    expect(await within(group).findByRole("link", { name: "Права" })).toHaveAttribute("href", "/access");
  });

  test("navigation groups are ordered and setup is hidden from members", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru") }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/boards": () => ({
        status: 200,
        body: { items: [{ id: "b1", name: "Моя доска", kind: "mine", owner: { kind: "person", userId: "u1" } }] },
      }),
    });
    renderApp("/");
    const nav = await screen.findByRole("navigation", { name: "Навигация" });
    expect(
      within(nav)
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-label")),
    ).toEqual(["Мои доски", "Организация", "Я"]);
    const organization = within(nav).getByRole("group", { name: "Организация" });
    const boards = within(nav).getByRole("group", { name: "Мои доски" });
    const me = within(nav).getByRole("group", { name: "Я" });
    expect(
      within(organization)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Продукты", "Люди", "Фичекоманды", "Колодцы", "Измерения", "Корзина"]);
    expect(within(boards).getByRole("link", { name: "Мои задачи" })).toHaveAttribute("href", "/boards/b1");
    expect(
      within(me)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Поиск", "Сессии"]);
    expect(
      within(screen.getByRole("navigation", { name: "Сайты YourSpace" })).getByRole("button", { name: /Уведомления/ }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("navigation", { name: "Сайты YourSpace" })).getByRole("button", {
        name: "Командная строка",
      }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Аккаунт: Анна Тестова" }));
    expect(screen.getByRole("link", { name: "Профиль" })).toHaveAttribute("href", "/people/u1");
    for (const href of ["/types", "/fields", "/estimates", "/link-types", "/attachment-settings", "/access"]) {
      expect(nav.querySelector(`a[href="${href}"]`)).toBeNull();
    }
    expect(nav.querySelector('a[href="/api/docs"]')).toBeNull();
  });

  test("personal boards are separate and space boards are grouped both in navigation and in the catalog", async () => {
    const core = { kind: "space", spaceId: "sp1", spaceSlug: "core", spaceName: "Core" };
    const infra = { kind: "space", spaceId: "sp2", spaceSlug: "infra", spaceName: "Infra" };
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru") }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/boards": () => ({
        status: 200,
        body: {
          items: [
            { id: "b1", name: "Core", kind: "custom", owner: core },
            { id: "b2", name: "Инфраструктура", kind: "custom", owner: infra },
            { id: "b3", name: "Юрмала", kind: "custom", owner: core },
            { id: "b4", name: "Мои задачи", kind: "mine", owner: { kind: "person", userId: "u1" } },
          ],
        },
      }),
    });
    const user = userEvent.setup();
    renderApp("/boards", "ru");
    const nav = await screen.findByRole("navigation", { name: "Навигация" });
    const boards = within(nav).getByRole("group", { name: "Мои доски" });
    expect(await within(boards).findByRole("link", { name: "Мои задачи" })).toHaveAttribute("href", "/boards/b4");
    const disclosure = boards.querySelector<HTMLDetailsElement>("details:has(summary[aria-label='Core'])");
    expect(disclosure?.open).toBe(false);
    await user.click(disclosure!.querySelector("summary")!);
    expect(disclosure?.open).toBe(true);
    expect(
      new Set(
        within(disclosure!)
          .getAllByRole("link")
          .map((link) => link.textContent),
      ),
    ).toEqual(new Set(["Core", "Юрмала"]));
    const main = await screen.findByRole("main");
    const coreGroup = await within(main).findByRole("region", { name: "Core" });
    expect(
      new Set(
        within(coreGroup)
          .getAllByRole("link")
          .filter((link) => link.getAttribute("href")?.startsWith("/boards/"))
          .map((link) => link.textContent),
      ),
    ).toEqual(new Set(["Core", "Юрмала"]));
    expect(within(coreGroup).queryByRole("link", { name: "Инфраструктура" })).not.toBeInTheDocument();
    expect(within(coreGroup).getByRole("link", { name: "Настройки пространства" })).toHaveAttribute(
      "href",
      "/spaces/core?tab=settings",
    );
  });

  test("superadmin sees the full ticket setup and API docs", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en", "superadmin") }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    });
    renderApp("/", "en");
    const nav = await screen.findByRole("navigation", { name: "Navigation" });
    expect(
      within(nav)
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-label")),
    ).toEqual(["My boards", "Organization", "Me", "Administration", "Ticket setup"]);
    const setup = within(nav).getByRole("group", { name: "Ticket setup" });
    for (const href of ["/types", "/fields", "/estimates", "/link-types", "/attachment-settings", "/access"]) {
      expect(setup.querySelector(`a[href="${href}"]`)).toBeInTheDocument();
    }
    expect(nav.querySelector('a[href="/api/docs"]')).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Account: Анна Тестова" }));
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("href", "/people/u1");
  });

  test("a failed spaces list does not hide space creation from a superadmin", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru", "superadmin") }),
      "GET /api/v1/spaces": () => problem(500, "internal_error"),
    });
    const user = userEvent.setup();
    renderApp("/spaces", "ru");
    const main = await screen.findByRole("main");
    const create = await within(main).findByRole("button", { name: "Создать пространство" });
    await user.click(create);
    expect(await within(main).findByRole("button", { name: "С нуля" })).toBeVisible();
    expect(within(main).getByRole("button", { name: "Из шаблона" })).toBeVisible();
  });

  test("self profile activates account Profile without activating People", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    });
    renderApp("/people/u1", "en");
    const nav = await screen.findByRole("navigation", { name: "Navigation" });
    await userEvent.click(screen.getByRole("button", { name: "Account: Анна Тестова" }));
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "People" })).not.toHaveAttribute("aria-current", "page");
  });

  test("user without spaces gets an empty state", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    });
    renderApp("/spaces");
    expect(await screen.findByRole("heading", { name: "You have no spaces yet" })).toBeInTheDocument();
  });

  test("switching the language updates the interface and saves it to the profile", async () => {
    const calls = mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru") }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
      "PATCH /api/v1/me": (init) => ({ status: 200, body: meFixture(JSON.parse(String(init?.body)).locale) }),
    });
    renderApp("/people/u1");
    await screen.findByRole("group", { name: "Язык интерфейса" });
    const switcher = screen.getByRole("group", { name: "Язык интерфейса" });
    await userEvent.click(within(switcher).getByRole("button", { name: "EN" }));
    expect(await screen.findByRole("group", { name: "Interface language" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("en");
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    const patch = calls.find((call) => call.method === "PATCH");
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ locale: "en" });
    expect(new Headers(patch?.init?.headers).get("x-yourtask-csrf")).toBe("csrf-1");
  });

  test("profile language wins over the browser default", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    });
    renderApp("/", "ru");
    expect(await screen.findByRole("heading", { name: "Start working" })).toBeInTheDocument();
    expect(document.querySelector(".appbar-context")).toHaveTextContent("Start working");
  });

  test("sessions can be revoked from the interface", async () => {
    const calls = mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/me/sessions": () => ({
        status: 200,
        body: {
          items: [
            {
              id: "s1",
              current: true,
              method: "password",
              mfa: false,
              userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:134.0) Gecko/20100101 Firefox/134.0",
              ip: "127.0.0.1",
              createdAt: "2026-11-16T10:00:00Z",
              lastSeenAt: "2026-11-16T10:00:00Z",
              expiresAt: "2026-11-23T10:00:00Z",
            },
            {
              id: "s2",
              current: false,
              method: "google",
              mfa: false,
              userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
              ip: null,
              createdAt: "2026-11-15T10:00:00Z",
              lastSeenAt: "2026-11-15T10:00:00Z",
              expiresAt: "2026-11-22T10:00:00Z",
            },
            {
              id: "s3",
              current: false,
              method: "password",
              mfa: false,
              userAgent: "unknown-agent/1.0 " + "technical-detail ".repeat(12),
              ip: null,
              createdAt: "2026-11-15T10:00:00Z",
              lastSeenAt: "2026-11-15T10:00:00Z",
              expiresAt: "2026-11-22T10:00:00Z",
            },
          ].reverse(),
        },
      }),
      "DELETE /api/v1/me/sessions/s2": () => ({ status: 204 }),
    });
    renderApp("/settings/sessions");
    const phone = (await screen.findByText("Chrome · Android")).closest(".session-card") as HTMLElement;
    expect(screen.getByText("Firefox · Linux")).toBeInTheDocument();
    expect(screen.getByText("Unknown device")).toBeInTheDocument();
    expect(screen.queryByText(/technical-detail/)).not.toBeInTheDocument();
    expect(document.querySelector(".session-list > li:first-child")).toHaveTextContent("Firefox · Linux");
    expect(document.querySelector(".session-list > li:first-child")).toHaveTextContent("This session");
    await userEvent.click(within(phone).getByRole("button", { name: "Revoke" }));
    expect(await screen.findByText("Session revoked")).toBeInTheDocument();
    expect(calls.some((call) => call.method === "DELETE" && call.path === "/api/v1/me/sessions/s2")).toBe(true);
  });

  test("sign out everywhere clears the authenticated interface", async () => {
    let signedIn = true;
    const calls = mockApi({
      "GET /api/v1/me": () => (signedIn ? { status: 200, body: meFixture("en") } : problem(401, "unauthenticated")),
      "GET /api/v1/me/sessions": () => ({ status: 200, body: { items: [] } }),
      "POST /api/v1/me/sessions/revoke-all": () => {
        signedIn = false;
        return { status: 200, body: { revoked: 2 } };
      },
    });
    renderApp("/settings/sessions", "en");
    await userEvent.click(await screen.findByRole("button", { name: "Sign out on all devices" }));
    expect(await screen.findByRole("heading", { name: "Sign in to YourTask" })).toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST" && call.path === "/api/v1/me/sessions/revoke-all")).toBe(true);
  });

  test("revoking the current session clears the authenticated interface", async () => {
    const calls = mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/me/sessions": () => ({
        status: 200,
        body: {
          items: [
            {
              id: "s1",
              current: true,
              method: "password",
              mfa: false,
              userAgent: "Firefox",
              ip: null,
              createdAt: "2026-11-16T10:00:00Z",
              lastSeenAt: "2026-11-16T10:00:00Z",
              expiresAt: "2030-01-01T00:00:00Z",
            },
          ],
        },
      }),
      "DELETE /api/v1/me/sessions/s1": () => ({ status: 204 }),
    });
    renderApp("/settings/sessions", "en");
    expect(await screen.findByText("This session")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(await screen.findByRole("heading", { name: "Sign in to YourTask" })).toBeInTheDocument();
    const deletion = calls.find((call) => call.method === "DELETE");
    expect(new Headers(deletion?.init?.headers).get("x-yourtask-csrf")).toBe("csrf-1");
  });

  test("session termination errors are visible", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/me/sessions": () => ({
        status: 200,
        body: {
          items: [
            {
              id: "s2",
              current: false,
              method: "google",
              mfa: false,
              userAgent: "Phone",
              ip: null,
              createdAt: "2026-11-16T10:00:00Z",
              lastSeenAt: "2026-11-16T10:00:00Z",
              expiresAt: "2030-01-01T00:00:00Z",
            },
          ],
        },
      }),
      "DELETE /api/v1/me/sessions/s2": () => problem(500, "internal_error"),
    });
    renderApp("/settings/sessions", "en");
    await userEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Server error. It has been logged.");
  });

  test("API errors are shown with the request id", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/spaces": () => problem(500, "internal_error"),
    });
    renderApp("/spaces");
    expect(await screen.findByRole("alert")).toHaveTextContent("Server error. It has been logged.");
    expect(screen.getByText("ID: req-42")).toBeInTheDocument();
  });
});

describe("sidebar layout", () => {
  test("resizes with keyboard and pointer, persists a bounded width and keeps compact names", async () => {
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    });
    localStorage.setItem("yourtask.sidebar-width", "9999");
    renderApp("/", "en");
    const separator = await screen.findByRole("separator", { name: "Resize sidebar" });
    expect(separator).toHaveAttribute("aria-valuenow", "360");
    fireEvent.keyDown(separator, { key: "Home" });
    expect(separator).toHaveAttribute("aria-valuenow", "72");
    expect(document.querySelector(".app-shell")).toHaveClass("is-sidebar-compact");
    expect(screen.getByRole("link", { name: "People" })).toHaveAttribute("title", "People");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(localStorage.getItem("yourtask.sidebar-width:u1")).toBe("88");
    expect(localStorage.getItem("yourtask.sidebar-width")).toBe("9999");
    Object.defineProperty(separator, "setPointerCapture", { value: () => {} });
    const down = createEvent.pointerDown(separator);
    Object.defineProperties(down, { button: { value: 0 }, clientX: { value: 88 }, pointerId: { value: 1 } });
    fireEvent(separator, down);
    const move = createEvent.pointerMove(separator);
    Object.defineProperty(move, "clientX", { value: 256 });
    fireEvent(separator, move);
    fireEvent.pointerUp(separator);
    expect(separator).toHaveAttribute("aria-valuenow", "256");
    expect(localStorage.getItem("yourtask.sidebar-width:u1")).toBe("256");
    expect(document.querySelector(".app-topbar")).toBeNull();
    expect(screen.queryByRole("group", { name: "Interface language" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(document.getElementById("app-sidebar")).toHaveClass("is-open");
  });
});

test("application administrator sees business setup and cannot reach system controls", async () => {
  mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: { ...meFixture("en"), canAdminister: true } }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
  });
  renderApp("/spaces", "en");
  expect(await screen.findByRole("link", { name: "Access rights" })).toBeInTheDocument();
  expect(document.querySelector('a[href="/types"]')).toBeInTheDocument();
  expect(document.querySelector('a[href="/fields"]')).toBeInTheDocument();
  expect(document.querySelector('a[href="/settings/backup"]')).toBeNull();
  expect(document.querySelector('a[href="/attachment-settings"]')).toBeNull();
  expect(await screen.findByRole("button", { name: "Create space" })).toBeInTheDocument();
});
