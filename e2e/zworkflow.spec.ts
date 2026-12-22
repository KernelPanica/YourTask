import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, login: "admin" | "anna") {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill(login);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (login === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
}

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

test("YT-22: configure the process, freeze and revise requirements, notify the tester and merge tags", async ({
  page,
  browser,
  baseURL,
}) => {
  await signIn(page, "admin");
  const people = await api<{ items: { id: string; catalog?: { username: string } }[] }>(page, "GET", "/api/v1/people");
  const tester = people.items.find((person) => person.catalog?.username === "anna")!;
  type Ticket = { key: string; version: number; tags: string[] };
  function create(typeId: string, title: string, parentKey?: string) {
    return api<Ticket>(page, "POST", "/api/v1/tickets", { spaceId: "space-production", typeId, title, parentKey });
  }
  const goal = await create("type-goal", "Цель процесса YT-22");
  const story = await create("type-story", "Проверка работы камеры", goal.key);
  const other = await create("type-task", "Подсказки управления камерой");
  await api(page, "PATCH", `/api/v1/tickets/${story.key}`, {
    version: story.version,
    description: "Камера сохраняет цель.",
    values: {
      due_date: "2030-12-18",
      estimate_days: 3,
      feature_goal: "Управление в реальном времени",
      work_scope: "Камера",
      specification: "https://example.com/spec",
      technical_specification: "https://example.com/technical",
    },
    checklist: [{ id: "criterion", text: "Цель камеры сохраняется", done: false }],
    people: { assigneeIds: [tester.id], testerId: tester.id },
    tags: ["Веха YT-22"],
  });
  await api(page, "PATCH", `/api/v1/tickets/${other.key}`, { version: other.version, tags: ["Дубль YT-22"] });

  await page.goto("/types/type-story/scheme");
  await page.getByRole("button", { name: /^\d+ To Do / }).click();
  await page
    .getByRole("list", { name: "Настройки статуса" })
    .getByRole("button", { name: "Изменить", exact: true })
    .click();
  const toDo = page.getByRole("group", { name: "To Do: Обязательно на входе", exact: true });
  const requirement = toDo.getByRole("checkbox", { name: "Размер", exact: true });
  await requirement.check();
  await expect(requirement).toBeChecked();
  await requirement.uncheck();
  // The scheme scenario may have added this requirement earlier in the same suite.
  await toDo.getByRole("checkbox", { name: "Стрим", exact: true }).uncheck();
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("Сохранено", { exact: true })).toBeVisible();

  await page.goto(`/tickets/${story.key}`);
  const move = async (name: string, role: string) => {
    if (!(await page.locator(".ticket-status-control[open]").count())) {
      await page.locator(".ticket-status-control > summary").click();
    }
    await page.getByLabel("Перевести в").selectOption({ label: name });
    await page.getByRole("button", { name: "Перевести", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: `Ожидает действия: ${role}` })).toBeVisible();
  };
  await move("Discovery", "ГД");
  await move("Discovery Done", "ПМ");
  await page.getByRole("button", { name: "Изменить требования", exact: true }).click();
  await page.getByRole("textbox", { name: "Описание", exact: true }).fill("Камера плавно возвращается к цели.");
  await page.getByRole("textbox", { name: "Критерий 1" }).fill("Возврат камеры плавный");
  const submit = page.getByRole("button", { name: "Изменить требования", exact: true });
  await expect(submit).toBeDisabled();
  await page.getByRole("textbox", { name: "Причина изменения требований" }).fill("После плейтеста");
  await submit.click();
  await expect(page.getByRole("textbox", { name: "Причина изменения требований" })).toHaveCount(0);
  await expect(page.getByText("Камера плавно возвращается к цели.", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Действия" }).click();
  await expect(page.getByText(/Требования изменены.*После плейтеста/).first()).toBeVisible();
  await move("To Do", "Исполнители");
  await move("Test", "Тестировщик, Исполнители");

  const context = await browser.newContext({ baseURL, locale: "ru-RU" });
  try {
    const anna = await context.newPage();
    await signIn(anna, "anna");
    await anna.getByRole("button", { name: /Уведомления, новых:/ }).click();
    const bell = anna.getByRole("region", { name: "Уведомления" });
    await expect(bell.getByText(/От вас ждут действия в статусе «Test»/).filter({ hasText: story.key })).toBeVisible();
    await expect(bell.getByText(/изменил требования/).filter({ hasText: story.key })).toBeVisible();
  } finally {
    await context.close();
  }

  await page.locator(".ticket-more-properties > summary").click();
  await page.locator(".ticket-property > summary").filter({ hasText: /^Теги/ }).click();
  await page.getByRole("textbox", { name: "Теги", exact: true }).fill("веха yt-22");
  await expect(page.getByRole("button", { name: "Веха YT-22", exact: true })).toBeVisible();
  await page.goto("/tags");
  await page.getByLabel("Исходный тег").selectOption("Дубль YT-22");
  await page.getByLabel("Новое имя или существующий тег").fill("Веха YT-22");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Тег «Веха YT-22» обновлён" })).toBeVisible();
  for (const { key } of [story, other]) {
    const ticket = await api<Ticket>(page, "GET", `/api/v1/tickets/${key}`);
    expect(ticket.tags).toEqual(["Веха YT-22"]);
  }
});
