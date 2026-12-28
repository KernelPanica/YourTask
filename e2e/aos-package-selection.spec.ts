import { test, expect, type Page, type Locator } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Ticket, Space, Board, TicketType, StatusScheme } from "@yourtask/contracts";
const output = resolve(process.env.AOS_REVIEW_DIR ?? "../engineering/output/aos-acceptance");
test.use({ reducedMotion: "reduce" });
async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const r = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
  return r.status() === 204 ? (undefined as T) : await r.json();
}
async function openPackage(page: Page, count: number) {
  const panel = page.locator("details.consolidation-actions");
  if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator("summary").first().click();
  await expect(panel.getByText(`В согласованный пакет включено: ${count}`, { exact: true })).toBeVisible();
  return panel;
}
async function capture(page: Page, panel: Locator, name: string) {
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 950 });
    await panel.screenshot({ path: resolve(output, `task-st12a-${name}-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1366, height: 950 });
}
test("same40 across board/table/tree and cross-page search: explicit/all/exclusions, validated separate statuses and undo", async ({
  page,
}) => {
  test.setTimeout(240000);
  mkdirSync(output, { recursive: true });
  await page.setViewportSize({ width: 1366, height: 950 });
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
  const a = await api<Space>(page, "POST", "/api/v1/spaces", { name: "ST12A browser A" }),
    b = await api<Space>(page, "POST", "/api/v1/spaces", { name: "ST12A browser B" });
  const type = await api<TicketType>(page, "POST", "/api/v1/ticket-types", {
    name: "ST12A browser type",
    color: "#556677",
    icon: "flag",
    fieldIds: [],
  });
  const scheme = await api<StatusScheme>(page, "PUT", `/api/v1/ticket-types/${type.id}/scheme`, {
    spaceId: null,
    strictOrder: false,
    statuses: [
      {
        name: "Synthetic queue",
        category: "queue",
        waiting: false,
        outcomes: [],
        requirements: [],
        responsibleRoles: [],
        freezeRequirements: false,
      },
      {
        name: "Synthetic doing",
        category: "in_progress",
        waiting: false,
        outcomes: [],
        requirements: [],
        responsibleRoles: [],
        freezeRequirements: false,
      },
      {
        name: "Synthetic review",
        category: "in_progress",
        waiting: false,
        outcomes: [],
        requirements: [],
        responsibleRoles: [],
        freezeRequirements: false,
      },
      {
        name: "Synthetic cancelled",
        category: "done",
        waiting: false,
        outcomes: ["cancelled"],
        requirements: [],
        responsibleRoles: [],
        freezeRequirements: false,
      },
    ],
  });
  const cards: Ticket[] = [];
  for (let i = 0; i < 40; i++)
    cards.push(
      await api<Ticket>(page, "POST", "/api/v1/tickets", {
        spaceId: i % 2 ? a.id : b.id,
        typeId: type.id,
        title: `Synthetic browser choice ${String(i).padStart(2, "0")}`,
      }),
    );
  for (const parent of cards.slice(0, 2))
    await api(page, "POST", `/api/v1/tickets/${cards[39]!.key}/parents`, { parentKey: parent.key });
  const query = `type = "${type.key}" ORDER BY created ASC, key ASC`,
    board = await api<Board>(page, "POST", "/api/v1/boards", {
      name: "ST12A exact cross-space board",
      spaceId: a.id,
      query,
    });
  const allName = "Все результаты фильтра (после проверки предела)";
  await page.goto(`/boards/${board.id}`);
  await page.locator(".board-package-selection > summary").click();
  await page.getByRole("button", { name: allName, exact: true }).click();
  let panel = await openPackage(page, 40);
  await capture(page, panel, "board-selection");
  await page.locator(".board-navigation").getByRole("button", { name: "Список", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?/);
  await page.getByRole("button", { name: allName, exact: true }).click();
  panel = await openPackage(page, 40);
  await capture(page, panel, "table-selection");
  await page.getByRole("link", { name: "Дерево", exact: true }).click();
  await expect(page).toHaveURL(/\/tree\?/);
  await page.getByRole("button", { name: allName, exact: true }).click();
  panel = await openPackage(page, 40);
  await capture(page, panel, "tree-selection");
  await page.goto(`/search?q=${encodeURIComponent(query)}&view=table&limit=20`);
  await page.getByRole("button", { name: "Добавить текущую страницу", exact: true }).click();
  await expect(page.getByText(/Выбрано явно: 20\./)).toBeVisible();
  await page.getByRole("button", { name: "Следующая страница", exact: true }).click();
  await expect(page.locator(`tr[data-table-key="${cards[20]!.key}"]`)).toBeVisible();
  await page.getByRole("button", { name: "Добавить текущую страницу", exact: true }).click();
  await expect(page.getByText(/Выбрано явно: 40\./)).toBeVisible();
  await page.getByLabel("Таблица", { exact: true }).selectOption("list");
  await expect(page.getByText(/Выбрано явно: 40\./)).toBeVisible();
  await page.getByLabel("Таблица", { exact: true }).selectOption("table");
  await expect(page.getByText(/Выбрано явно: 40\./)).toBeVisible();
  await page.getByRole("button", { name: allName, exact: true }).click();
  await page.getByLabel(`Выбрать ${cards[20]!.key}`, { exact: true }).uncheck();
  await expect(page.getByText(/исключений: 1\./)).toBeVisible();
  panel = await openPackage(page, 39);
  await page.getByLabel(`Выбрать ${cards[20]!.key}`, { exact: true }).check();
  await expect(panel.getByText("В согласованный пакет включено: 40", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Очистить выбор", exact: true }).click();
  await page.getByRole("button", { name: "Добавить текущую страницу", exact: true }).click();
  await page.getByRole("button", { name: "Предыдущая страница", exact: true }).click();
  await expect(page.locator(`tr[data-table-key="${cards[0]!.key}"]`)).toBeVisible();
  await page.getByRole("button", { name: "Добавить текущую страницу", exact: true }).click();
  await expect(page.getByText(/Выбрано явно: 40\./)).toBeVisible();
  panel = await openPackage(page, 40);
  await panel.getByLabel("Включить потомков (общие дети учитываются один раз)", { exact: true }).check();
  await expect(panel.getByText("В согласованный пакет включено: 40", { exact: true })).toBeVisible();
  await panel.getByLabel(`${a.name}: ${type.name} (20)`, { exact: true }).selectOption("Synthetic doing");
  await panel.getByLabel(`${b.name}: ${type.name} (20)`, { exact: true }).selectOption("Synthetic review");
  await panel.getByLabel("Общий приоритет", { exact: true }).selectOption("high");
  await panel.getByRole("button", { name: "Предпросмотр пакета", exact: true }).click();
  await expect(panel.getByText("Проверено карточек: 40.", { exact: false })).toBeVisible();
  await capture(page, panel, "forty-preview");
  await panel.getByRole("button", { name: "Подтвердить именно этот пакет", exact: true }).click();
  await expect(panel.getByText("Пакет выполнен: 40", { exact: true })).toBeVisible();
  for (const index of [0, 1, 39]) {
    const card = await api<Ticket>(page, "GET", `/api/v1/tickets/${cards[index]!.key}`);
    expect(card.priority).toBe("high");
    expect(card.statusId).toBe(
      scheme.statuses.find(
        (status) => status.name === (card.spaceId === a.id ? "Synthetic doing" : "Synthetic review"),
      )!.id,
    );
  }
  await panel.getByRole("button", { name: "Безопасно отменить пакет", exact: true }).click();
  await expect
    .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${cards[39]!.key}`)).statusId)
    .toBe(scheme.statuses[0]!.id);
});
