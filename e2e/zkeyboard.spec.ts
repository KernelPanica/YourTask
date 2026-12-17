import { resolve } from "node:path";
import Database from "better-sqlite3";
import { expect, test, type Page } from "@playwright/test";
import type { Ticket } from "@yourtask/contracts";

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

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
  await page.reload();
  await expect(page.locator(".app-shell")).toBeVisible();
}

async function openPalette(page: Page) {
  await expect(page.locator(".app-shell")).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Командная строка" });
  await expect(palette).toBeVisible();
  return palette;
}

test("Russian keyboard palette finds a ticket by key and imported number", async ({ page }) => {
  await signIn(page);
  const ticket = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    title: "Проверка клавиатурного поиска",
    typeId: "type-task",
    spaceId: "space-production",
  });
  // Imported numbers are intentionally read-only in the API; seed one as an import would.
  const database = new Database(resolve(process.env.YOURTASK_E2E_DATA_DIR ?? "test-results/e2e-data", "yourtask.db"));
  try {
    database.prepare("UPDATE tickets SET legacy_number = ? WHERE id = ?").run("General #572391", ticket.id);
  } finally {
    database.close();
  }

  for (const term of [ticket.key, "#572391"]) {
    await page.goto("/spaces");
    const palette = await openPalette(page);
    const input = palette.getByLabel("Поиск или команда");
    await input.fill(term);
    await expect(palette.getByRole("listbox").getByRole("option").filter({ hasText: ticket.key })).toBeVisible();
    await input.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/tickets/${ticket.key}$`));
    await expect(page.getByRole("heading", { name: ticket.title, exact: true })).toBeVisible();
  }
});

test("palette opens a saved space filter and a board by keyboard", async ({ page }) => {
  await signIn(page);
  const filterName = "Клавиатурный фильтр производства";
  const boardName = "Клавиатурная доска производства";
  await api(page, "POST", "/api/v1/filters", {
    name: filterName,
    query: "type = task",
    shared: true,
    spaceId: "space-production",
  });
  const board = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
    name: boardName,
    query: "type = task",
    spaceId: "space-production",
  });

  let palette = await openPalette(page);
  let input = palette.getByLabel("Поиск или команда");
  await input.fill(filterName);
  await expect(palette.getByRole("listbox").getByRole("option").filter({ hasText: filterName })).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?/);
  await expect.poll(() => new URL(page.url()).searchParams.get("space")).toBe("production");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("type = task");

  palette = await openPalette(page);
  input = palette.getByLabel("Поиск или команда");
  await input.fill(boardName);
  await expect(palette.getByRole("listbox").getByRole("option").filter({ hasText: boardName })).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/boards/${board.id}$`));
});

test("keyboard actions change status, create a child and show help", async ({ page }) => {
  await signIn(page);
  const parent = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    title: "Родитель для клавиатуры",
    typeId: "type-task",
    spaceId: "space-production",
  });
  await page.goto(`/tickets/${parent.key}`);

  let palette = await openPalette(page);
  let input = palette.getByLabel("Поиск или команда");
  await input.fill("Сменить статус");
  await expect(palette.getByRole("listbox").getByRole("option").filter({ hasText: "Сменить статус" })).toBeVisible();
  await input.press("Enter");
  await palette.getByRole("combobox", { name: "Перевести в" }).selectOption({ label: "Creation" });
  await palette.getByRole("button", { name: "Перевести", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${parent.key}`)).statusId)
    .toBe("status-task-creation");

  palette = await openPalette(page);
  input = palette.getByLabel("Поиск или команда");
  await input.fill("+ ребёнок");
  await expect(palette.getByRole("listbox").getByRole("option").filter({ hasText: "+ ребёнок" })).toBeVisible();
  await input.press("Enter");
  await palette.getByRole("textbox", { name: "+ ребёнок" }).fill("Дочерний тикет с клавиатуры");
  await palette.getByRole("textbox", { name: "+ ребёнок" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Дочерний тикет с клавиатуры", exact: true })).toBeVisible();
  const childKey = new URL(page.url()).pathname.split("/").at(-1);
  const child = await api<Ticket>(page, "GET", `/api/v1/tickets/${childKey}`);
  expect(child.relations.parents.map((relation) => relation.key)).toContain(parent.key);

  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Горячие клавиши" });
  await expect(help).toBeVisible();
  await expect(help).toContainText("Ctrl");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
});
