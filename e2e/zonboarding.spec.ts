import { expect, test, type Page } from "@playwright/test";
import type { Me, Ticket } from "@yourtask/contracts";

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
}
async function post<T>(page: Page, path: string, data: unknown): Promise<T> {
  const { csrfToken } = (await (await page.request.get("/api/v1/me")).json()) as Me;
  const response = await page.request.post(path, { data, headers: { "x-yourtask-csrf": csrfToken } });
  expect(response.status(), await response.text()).toBe(201);
  return response.json() as Promise<T>;
}
async function openGuide(page: Page, language: "ru" | "en") {
  await page.getByRole("button", { name: /Аккаунт:|Account:/ }).click();
  await page.getByRole("link", { name: language === "ru" ? "Инструкция" : "Guide", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: language === "ru" ? "Краткое руководство" : "Quick guide" }),
  ).toBeVisible();
}

test("a newcomer sees a real team board, creates the first ticket and controls the tips", async ({
  page,
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL });
  try {
    const newcomer = await context.newPage();
    await signIn(newcomer, "anna");
    const { user } = (await (await newcomer.request.get("/api/v1/me")).json()) as Me;
    await signIn(page, "admin");
    const team = await post<{ id: string }>(page, "/api/v1/feature-teams", {
      name: "Команда новичка",
      key: "Newcomers",
      memberIds: [user.id],
    });
    const existing = await post<Ticket>(page, "/api/v1/tickets", {
      title: "Подготовить материалы команды",
      typeId: "type-task",
      spaceId: "space-production",
    });
    const { csrfToken } = (await (await page.request.get("/api/v1/me")).json()) as Me;
    expect(
      (
        await page.request.patch(`/api/v1/tickets/${existing.key}`, {
          data: { version: existing.version, values: { team: team.id } },
          headers: { "x-yourtask-csrf": csrfToken },
        })
      ).ok(),
    ).toBe(true);

    await openGuide(page, "ru");
    await expect(page.getByRole("heading", { name: "Создать доску", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Доски", exact: true }).click();
    const newBoard = page.locator("form").filter({ has: page.getByLabel("Фильтр TQL", { exact: true }) });
    await newBoard.getByLabel("Название доски").fill("Доска команды новичка");
    await newBoard.getByLabel("Фильтр TQL").fill("team = Newcomers");
    await newBoard.getByLabel("Владелец").selectOption({ label: "Производство" });
    await newBoard.getByRole("button", { name: "Создать доску" }).click();
    await expect(page).toHaveURL(/\/boards\/[^/]+$/);

    await newcomer.goto(page.url());
    const boardTip = newcomer.getByTestId("onboarding-board");
    await newcomer.getByRole("button", { name: "Вид и фильтры", exact: true }).click();
    await newcomer.getByText("Как это работает?", { exact: true }).click();
    await expect(boardTip).toBeVisible();
    await expect(boardTip.getByRole("link")).toHaveAttribute("href", `/tickets/${existing.key}`);
    await expect(newcomer.getByRole("article", { name: /Подготовить материалы команды/ }).first()).toBeVisible();

    await newcomer.keyboard.press("Escape");
    await newcomer
      .getByRole("button", { name: /^(Создать|Создать в «Discovery»)$/ })
      .first()
      .click();
    const create = newcomer.getByRole("dialog");
    await create.getByText("Как это работает?", { exact: true }).click();
    await expect(create.getByTestId("onboarding-create")).toBeVisible();
    await create.getByLabel("Название", { exact: true }).fill("Мой первый тикет");
    await create.getByRole("button", { name: "Создать", exact: true }).click();
    await expect(newcomer.getByRole("article", { name: /Мой первый тикет/ }).first()).toBeVisible();
    await newcomer.getByRole("button", { name: "Вид и фильтры", exact: true }).click();
    await newcomer.getByText("Как это работает?", { exact: true }).click();
    await boardTip.getByRole("button", { name: "Выключить подсказки" }).click();
    await newcomer.reload();
    await expect(newcomer.getByRole("heading", { name: "Доска команды новичка" })).toBeVisible();
    await expect(boardTip).toHaveCount(0);

    await newcomer.getByRole("button", { name: /Аккаунт:/ }).click();
    await newcomer.getByRole("link", { name: "Профиль", exact: true }).click();
    await newcomer.getByTestId("onboarding-enabled").check();
    await newcomer.goto(page.url());
    await newcomer.getByRole("button", { name: "Вид и фильтры", exact: true }).click();
    await newcomer.getByText("Как это работает?", { exact: true }).click();
    await expect(boardTip).toBeVisible();
    await newcomer.keyboard.press("Escape");
    await expect(boardTip).toBeHidden();
  } finally {
    await context.close();
  }
});

test("the in-app guide follows the profile language", async ({ page }) => {
  await signIn(page, "ben");
  await page.getByRole("button", { name: /Аккаунт:|Account:/ }).click();
  await page.getByRole("link", { name: /^(Профиль|Profile)$/ }).click();
  const english = page.getByRole("button", { name: "EN", exact: true });
  if ((await english.getAttribute("aria-pressed")) !== "true") {
    const saved = page.waitForResponse(
      (response) => response.request().method() === "PATCH" && response.url().endsWith("/api/v1/me"),
    );
    await english.click();
    expect((await saved).ok()).toBe(true);
  }
  await page.reload();
  await openGuide(page, "en");
  await expect(page.getByRole("heading", { name: "Create a board", exact: true })).toBeVisible();
});

test("a superadmin publishes team process notes independently of tool tips", async ({ page }) => {
  await signIn(page, "admin");
  const ticket = await post<Ticket>(page, "/api/v1/tickets", {
    title: "Задача с рабочим регламентом",
    typeId: "type-task",
    spaceId: "space-production",
  });
  await page.getByRole("link", { name: "Как у нас", exact: true }).click();
  const editor = page.getByTestId("process-hints-settings");
  await editor.getByRole("combobox", { name: "Категория" }).selectOption("status");
  await editor.getByRole("combobox", { name: "Для чего" }).selectOption(ticket.statusId);
  const regulationUrl = "https://wiki.example.test/docs/team-process";
  const note = "Перед началом договоритесь в команде, как проверять результат.";
  await editor.getByLabel("Текст на русском").fill(note);
  await editor.getByLabel("Текст на английском").fill("Agree on acceptance before starting work.");
  await editor.getByLabel("Ссылка на регламент в YourWiki (необязательно)").fill(regulationUrl);
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PUT" && response.url().includes("/api/v1/process-hints/"),
  );
  await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
  expect((await saved).ok()).toBe(true);

  await page.goto(`/tickets/${ticket.key}`);
  await page.getByText("Правила процесса", { exact: true }).click();
  const mechanicTip = page.getByTestId("onboarding-ticket");
  await expect(mechanicTip).toBeVisible();
  await expect(mechanicTip.getByRole("link", { name: /Регламент/ })).toHaveCount(0);
  await mechanicTip.getByRole("button", { name: "Выключить подсказки" }).click();
  await expect(mechanicTip).toHaveCount(0);

  const processTip = page.getByTestId("process-hints").first();
  await processTip.getByText("Как у нас", { exact: true }).click();
  await expect(processTip.getByText(note, { exact: true })).toBeVisible();
  await expect(processTip.getByRole("link", { name: "Регламент в YourWiki" })).toHaveAttribute("href", regulationUrl);
});
