import { test, expect } from "@playwright/test";
test.use({ reducedMotion: "reduce" });
test("board workflow tools and access diagnostics", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  const me = await (await page.request.get("/api/v1/me")).json();
  const board = await (
    await page.request.post("/api/v1/boards", {
      headers: { "x-yourtask-csrf": me.csrfToken },
      // An empty personal query only shows my assignments. The bulk command below claims an unassigned ticket.
      data: { name: "Релиз продукта", query: 'space = "production"', spaceId: null },
    })
  ).json();
  await page.goto("/boards/" + board.id);
  const headers = { "x-yourtask-csrf": me.csrfToken };
  const spaces = await (await page.request.get("/api/v1/spaces")).json();
  const spaceId = spaces.items.find((s: { slug: string }) => s.slug === "production").id;
  const title = "Проверить сборку перед релизом";
  const issue = await (
    await page.request.post("/api/v1/tickets", { headers, data: { title, spaceId, typeId: "type-task" } })
  ).json();
  const filter = await page.request.post("/api/v1/filters", {
    headers,
    data: { name: "Перед релизом", query: "priority = normal", shared: false },
  });
  expect(filter.ok(), await filter.text()).toBeTruthy();
  await page.goto("/boards/" + board.id);
  await page.getByRole("button", { name: "Спринты и бэклог", exact: true }).click();
  const backlog = page.locator(".board-backlog");
  await backlog.getByRole("button", { name: /Бэклог/ }).click();
  await backlog.getByLabel("Сохранённый TQL бэклога").selectOption({ label: "Перед релизом" });
  await expect(backlog.getByText(new RegExp(issue.key))).toBeVisible();
  const sprint = page.getByRole("region", { name: "Спринты", exact: true });
  const enable = sprint.getByRole("checkbox", { name: "Включить спринты на этой доске" });
  await expect(enable).not.toBeChecked();
  await expect(sprint.getByRole("button", { name: "Создать спринт" })).toHaveCount(0);
  await enable.click();
  await expect(enable).toBeChecked();
  await sprint.getByRole("button", { name: "Создать спринт" }).click();
  await sprint.getByLabel("Название").fill("Декабрь");
  await sprint.getByLabel("Цель").fill("Подготовить релиз");
  await sprint.getByText("Сохранить").click();
  await expect(sprint.locator("option").filter({ hasText: "Декабрь" })).toHaveCount(1);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 950 });
    await page.screenshot({ path: "output/workflows/board-" + width + ".png" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.getByRole("button", { name: "Настроить", exact: true }).first().click();
  await page.getByRole("tab", { name: "Карточки", exact: true }).click();
  await expect(page.getByText("Поля карточки", { exact: true })).toBeVisible();
  await page.goto("/boards/" + board.id);
  await page
    .getByLabel("Выбрать " + issue.key, { exact: true })
    .first()
    .check();
  const bulk = page.locator(".bulk-bar");
  const action = bulk.getByRole("button", { name: /^Действие · / });
  await page.setViewportSize({ width: 908, height: 426 });
  await expect(action).toBeVisible();
  const field = bulk.getByRole("combobox", { name: "Статус", exact: true });
  const buttonBox = (await action.boundingBox())!;
  const fieldBox = (await field.boundingBox())!;
  expect(Math.abs(buttonBox.y - fieldBox.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(buttonBox.height - fieldBox.height)).toBeLessThanOrEqual(1);
  await action.click();
  await bulk.getByRole("button", { name: "Команда", exact: true }).click();
  await page.getByLabel("Команда", { exact: true }).fill("приоритет высокий исполнитель я");
  const preview = page.getByRole("button", { name: "Предпросмотр", exact: true });
  const brightness = () =>
    preview.evaluate((button) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.fillStyle = getComputedStyle(button).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return r! * 0.213 + g! * 0.715 + b! * 0.072;
    });
  const review = page.getByRole("region", { name: "Результат команды" });
  const before = await (await page.request.get("/api/v1/tickets/" + issue.key)).json();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await preview.hover();
    await preview.evaluate((el) => Promise.all(el.getAnimations().map((anim) => anim.finished)));
    const initial = await brightness();
    await preview.click();
    await expect(preview).toHaveAttribute("aria-pressed", "true");
    await expect.poll(brightness).toBeLessThan(initial);
    await expect(review.getByText("Изменятся 1 из 1")).toBeInViewport();
    await expect(review.getByText(title, { exact: true })).toBeInViewport();
    await expect(review.getByRole("row")).toContainText("высокий");
    await expect(review.getByRole("row")).toContainText("Суперадмин Тестовый");
    await preview.click();
    await expect(preview).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".bulk-command table")).toHaveCount(0);
    await expect.poll(brightness).toBe(initial);
  }
  const after = await (await page.request.get("/api/v1/tickets/" + issue.key)).json();
  expect(after.version).toBe(before.version);
  expect(after.priority).toBe(before.priority);
  expect(after.people.assignees).toEqual(before.people.assignees);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await preview.click();
  const apply = page.getByRole("button", { name: "Применить пакет (1)", exact: true });
  await expect(apply).toBeVisible();
  await page.locator(".bulk-command").screenshot({ path: test.info().outputPath("command.png") });
  await apply.click();
  await expect(page.getByText(/Изменены карточки/)).toBeVisible();
  await expect(backlog.getByText(new RegExp(issue.key))).toHaveCount(0);
  await page.getByRole("button", { name: "Создать в «Бэклог»", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Пространство", exact: true }).click();
  await dialog.getByRole("option").filter({ hasText: "Производство" }).click();
  await dialog.getByLabel("Название", { exact: true }).fill(title);
  await expect(dialog.locator('a[target="_blank"]').filter({ hasText: issue.key })).toBeVisible();
  await expect(dialog.getByLabel("Название", { exact: true })).toHaveValue(title);
  await page.goto("/spaces/production?tab=settings");
  await page.getByText("Добавить правило", { exact: true }).click();
  await expect(page.getByLabel("Название правила")).toBeVisible();
  await page.goto("/access");
  await page.getByText("Проверка прав", { exact: true }).click();
  await page.getByLabel("Номер карточки").fill(issue.key);
  await page.getByLabel("Сотрудник", { exact: true }).selectOption({ label: "Анна Тестова" });
  await page.getByRole("button", { name: "Проверить право", exact: true }).click();
  await expect(page.getByText(/^(Разрешено|Запрещено)$/)).toBeVisible();
});
