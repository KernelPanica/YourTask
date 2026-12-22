import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { SharedWorkView, Ticket } from "@yourtask/contracts";

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const { csrfToken } = await (await fetch("/api/v1/me")).json();
      const response = await fetch(path, {
        method,
        headers: { "content-type": "application/json", "x-yourtask-csrf": csrfToken },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.json();
    },
    { method, path, body },
  );
}

async function signIn(page: Page, login: "admin" | "anna" | "ben") {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill(login);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (login === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
  if (login === "ben") {
    await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
    await page.reload();
  }
}

test("YT-24: a coordinator creates one Build for three team boards and progress follows the parts", async ({
  page,
  browser,
  baseURL,
}) => {
  await signIn(page, "admin");
  const people = (await api<{ items: { id: string; catalog?: { username: string } }[] }>(page, "GET", "/api/v1/people"))
    .items;
  const ben = people.find((user) => user.catalog?.username === "ben")!.id;
  const run = randomUUID().slice(0, 8);
  const teams = await Promise.all(
    [
      { name: "Жабы", key: "Frogs", pmId: ben },
      { name: "Хрюшки", key: "Pigs" },
      { name: "Ящеры", key: "Lizards" },
    ].map((team) =>
      api<{ id: string; name: string }>(page, "POST", "/api/v1/feature-teams", {
        ...team,
        name: `${team.name} ${run}`,
        key: `${team.key}${run}`,
      }),
    ),
  );
  const spaceId = "space-production";
  // The current Member profile may create a card but cannot assign teams. Grant just that extra capability to the coordinator.
  const coordinatorId = people.find((user) => user.catalog?.username === "anna")!.id;
  const directory = await api<{ people: { id: string; roleIds: string[] }[] }>(
    page,
    "GET",
    "/api/v1/access/roles?spaceId=" + spaceId,
  );
  const expected = directory.people.find((person) => person.id === coordinatorId)!.roleIds;
  await api(page, "POST", "/api/v1/access/roles/profiles", {
    spaceId,
    name: "Координатор " + run,
    rights: { view: ["all"], assign: ["all"] },
    assignTo: { userId: coordinatorId, expected },
  });
  const source = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
    name: "Образец доски команды",
    query: `team = Frogs${run}`,
    spaceId,
  });
  const template = await api<{ id: string }>(page, "POST", `/api/v1/boards/${source.id}/templates`, {
    name: "Доска фичекоманды",
    parameterKind: "team",
  });
  const boards = await Promise.all(
    teams.map((team) =>
      api<{ id: string; query: string }>(page, "POST", `/api/v1/board-templates/${template.id}/instantiate`, {
        name: `Доска · ${team.name}`,
        spaceId,
        parameterId: team.id,
        requestId: randomUUID(),
      }),
    ),
  );
  for (const board of boards) expect(board.query).toMatch(/team = .+ or involvedTeams = /i);

  const coordinatorContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  const pmContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  try {
    const coordinator = await coordinatorContext.newPage();
    const pm = await pmContext.newPage();
    await signIn(coordinator, "anna");
    await signIn(pm, "ben");
    await coordinator.goto("/spaces/production?tab=tickets");
    await coordinator.getByRole("button", { name: "Создать тикет", exact: true }).click();
    const create = coordinator.getByRole("dialog", { name: "Создать тикет" });
    const title = "Билд плейтеста 0.3";
    await create.getByLabel("Название нового тикета").fill(title);
    await create.getByRole("combobox", { name: "Тип", exact: true }).click();
    await create.getByRole("option", { name: "Билд", exact: true }).click();
    await create.getByRole("button", { name: "Создать тикет", exact: true }).click();
    await coordinator.getByRole("link", { name: "Открыть тикет", exact: true }).click();
    await expect(coordinator.getByRole("heading", { name: title, exact: true })).toBeVisible();
    const ticketUrl = new URL(coordinator.url()).pathname;
    const sharedPath = `/api/v1${ticketUrl}/shared`;
    const task = await api<Ticket>(coordinator, "GET", `/api/v1${ticketUrl}`);
    expect(task.checklist).toHaveLength(4);
    await coordinator.getByRole("button", { name: "Создать части для команд", exact: true }).click();
    const parts = coordinator.getByRole("form", { name: "Создать части для команд" });
    for (const team of teams) await parts.getByRole("checkbox", { name: team.name, exact: true }).check();
    await parts.getByRole("button", { name: "Создать части (3)", exact: true }).click();
    await expect(coordinator.getByText("Готово 0 из 3", { exact: true })).toBeVisible();
    const shared = await api<SharedWorkView>(coordinator, "GET", sharedPath);

    const card = coordinator.getByRole("article", { name: `${task.key} ${title}`, exact: true });
    for (const board of boards) {
      await coordinator.goto(`/boards/${board.id}`);
      await expect(coordinator.getByText("Общие", { exact: true })).toBeVisible();
      await expect(card).toHaveCount(1);
      await expect(card.getByText("Части готовы: 0 из 3", { exact: true })).toBeVisible();
    }

    const frog = shared.parts.find(({ team }) => team?.id === teams[0]!.id)!.ticket;
    await pm.goto(`/tickets/${frog.key}`);
    const move = async (status: string, id: string) => {
      if (!(await pm.locator(".ticket-status-control[open]").count())) {
        await pm.locator(".ticket-status-control > summary").click();
      }
      await pm.getByLabel("Перевести в").selectOption({ label: status });
      await pm.getByRole("button", { name: "Перевести", exact: true }).click();
      await expect.poll(async () => (await api<Ticket>(pm, "GET", `/api/v1/tickets/${frog.key}`)).statusId).toBe(id);
    };
    await move("Creation", "status-task-creation");
    await move("Done", "status-task-done");
    await expect(card.getByText("Части готовы: 1 из 3", { exact: true })).toBeVisible();
    await expect(card.getByText("Creation", { exact: true })).toBeVisible();
  } finally {
    await coordinatorContext.close();
    const pm = pmContext.pages()[0];
    if (pm) await api(pm, "PATCH", "/api/v1/me", { locale: "en" });
    await pmContext.close();
  }
});
