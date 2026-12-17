import { test, expect, type Page } from "@playwright/test";

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
async function login(p: Page, user = "admin") {
  await p.goto("/login");
  await p.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await p.getByLabel("Логин / Login").fill(user);
  await p.getByLabel("Пароль / Password").fill("yourspace");
  await button(p, "Войти / Sign in").click();
  if (user === "admin") {
    await p.getByLabel("Код / Code").fill("123456");
    await button(p, "Подтвердить / Verify").click();
  }
  await expect(p.locator(".app-shell")).toBeVisible();
}
async function post(p: Page, path: string, data: object) {
  const { csrfToken } = await (await p.request.get("/api/v1/me")).json();
  const response = await p.request.post("/api/v1/" + path, { data, headers: { "x-yourtask-csrf": csrfToken } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
test("Long board titles respect density and retain the full accessible name", async ({ page }) => {
  await login(page);
  const title = "Воспроизведение " + "длинного".repeat(22);
  const spaceId = "space-production";
  const board = await post(page, "boards", { spaceId, name: "Проверка названий", query: "" });
  const ticket = await post(page, "tickets", { spaceId, typeId: "type-task", title });
  for (const [density, lines] of [
    ["normal", 3],
    ["compact", 1],
    ["detailed", 6],
  ] as const) {
    await page.goto("/boards/" + board.id + "?density=" + density);
    const link = page.locator(".board-card--" + density + " .board-card__title").filter({ hasText: title });
    await expect(link).toBeVisible();
    await link.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await page.evaluate(() => document.fonts.ready);
    if (process.env.REVIEW && density === "normal")
      await page.screenshot({ path: "output/video-review/" + process.env.REVIEW + ".png" });
    const height = await link.evaluate(
      (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
    );
    expect(height).toBeLessThanOrEqual(lines + 0.1);
    await expect(link).toHaveAccessibleName(title);
    await expect(link).toHaveAttribute("title", title);
    await expect(link).toHaveAttribute("href", "/tickets/" + ticket.key);
  }
});

test("Both create dialogs persist a multiline description", async ({ page }) => {
  await login(page);
  const spaceId = "space-production";
  const board = await post(page, "boards", { spaceId, name: "Разбор записи", query: 'space = "production"' });
  for (const source of ["board", "space"]) {
    const fromBoard = source === "board";
    await page.goto(fromBoard ? "/boards/" + board.id : "/spaces/production?tab=tickets");
    await page
      .getByRole("button", { name: fromBoard ? /^(Создать|Создать в «Discovery»)$/ : "Создать тикет", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    const title = fromBoard ? "Проверить освещение в порту" : "Согласовать план релиза";
    await dialog.getByLabel(fromBoard ? "Название" : "Название нового тикета", { exact: true }).fill(title);
    const description = "**Сверить список изменений.**\nДобавить результаты проверки.";
    const trigger = dialog.getByRole("button", { name: /Описание.*Markdown/ });
    await trigger.click();
    const editor = dialog.getByRole("textbox", { name: "Описание", exact: true });
    await expect(editor).toBeFocused();
    await page.keyboard.insertText(description);
    await dialog.getByRole("button", { name: "Режим просмотра" }).click();
    await dialog.getByRole("button", { name: "Предпросмотр" }).click();
    await expect(dialog.locator("strong").filter({ hasText: "Сверить список изменений." })).toBeVisible();
    await dialog.getByRole("button", { name: /Описание.*Свернуть/ }).click();
    await expect(trigger).toContainText(description);
    await trigger.click();
    await expect(editor).toContainText("Добавить результаты проверки.");
    await page.setViewportSize({ width: 390, height: 844 });
    if (process.env.REVIEW) await dialog.screenshot({ path: "output/video-review/" + source + "-md-mobile.png" });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1280, height: 850 });
    if (process.env.REVIEW) await expect(dialog.getByText(/Ищем родителей/)).toHaveCount(0);
    if (process.env.REVIEW) await dialog.screenshot({ path: "output/video-review/" + source + "-md.png" });
    const created = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && r.url().includes("/tickets") && r.request().postDataJSON()?.title === title,
    );
    await dialog.getByRole("button", { name: fromBoard ? "Создать" : "Создать тикет", exact: true }).click();
    const response = await created;
    expect(response.ok()).toBe(true);
    const result = await response.json();
    const key = (result.ticket ?? result).key;
    await page.goto("/tickets/" + key);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(page.locator("strong").filter({ hasText: "Сверить список изменений." })).toBeVisible();
    await expect(page.getByText(/Добавить результаты проверки/)).toBeVisible();
  }
});

test("Compact selection uses the live theme and formats only the selected text", async ({ page }) => {
  await login(page);
  const board = await post(page, "boards", {
    spaceId: "space-production",
    name: "Сцены",
    query: 'space = "production"',
  });
  await page.goto("/boards/" + board.id);
  await page
    .getByRole("button", { name: /^(Создать|Создать в «Discovery»)$/, exact: true })
    .first()
    .click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Название", { exact: true }).fill("Проверить освещение в порту");
  await d.getByRole("button", { name: /Описание.*Markdown/ }).click();
  const editor = d.getByRole("textbox", { name: "Описание", exact: true });
  const bubble = d.getByRole("group", { name: "Формат выделения" });
  const shot = async (name: string) => {
    if (process.env.COMPACT_REVIEW) await d.screenshot({ path: "output/md-combined/" + name + ".png" });
  };
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("Сравнить дневную и ночную сцены.\nПроверить отражения на воде.");
  await expect(bubble).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(1, 1);
  await expect(d.getByText(/Ищем родителей/)).toHaveCount(0);
  await shot("normal");
  await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < "отражения на воде".length; i++) await page.keyboard.press("Shift+ArrowLeft");
  await expect(bubble).toBeVisible();
  const colors = new Set<string>();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(280);
      await expect(bubble).toBeInViewport({ ratio: 1 });
      colors.add(await bubble.evaluate((e) => getComputedStyle(e).backgroundColor));
      await shot(theme + "-" + width);
    }
  }
  expect(colors.size).toBe(2);
  await bubble.getByRole("button", { name: "Жирный" }).click();
  await expect(editor).toContainText("**отражения на воде**");
  await page.keyboard.press("ArrowRight");
  await expect(bubble).toBeHidden();
  await d.getByRole("button", { name: "Вставить", exact: true }).click();
  await shot("menu");
  await d.getByRole("button", { name: "Таблица", exact: true }).click();
  await expect(editor).toContainText("|");
  await d.getByRole("button", { name: "Форматирование", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(d).toBeVisible();
});
