import { expect, test, type Page } from "@playwright/test";
import { useRussianLocale, restoreLocale } from "./tree-ticket-ui";

async function open(page: Page) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await useRussianLocale(page);
  await page.getByRole("link", { name: "Продукты", exact: true }).first().click();
}
async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  if (process.env.AOS_REVIEW_DIR)
    await page.screenshot({
      path: process.env.AOS_REVIEW_DIR + "/task-" + name + ".png",
      animations: "disabled",
      fullPage: true,
    });
}
test("a named product accepts events without an open tab, preserves history, and revokes a source", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await open(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const submit = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  await button("Создать продукт").click();
  await dialog.getByLabel("Название").fill("Коллекция миниатюр");
  await dialog.getByLabel("Что измеряем").fill("Оплаченные заказы");
  await dialog.getByLabel("Цель").fill("120");
  await dialog.getByLabel("Единица измерения").fill("шт.");
  await dialog.getByLabel("Пространство").selectOption("space-production");
  await submit("Создать продукт");
  await expect(page.getByRole("heading", { name: "Коллекция миниатюр" })).toBeVisible();
  const address = page.url();
  await button("Добавить этап").click();
  await dialog.getByLabel("Название").fill("Предзаказы");
  await submit("Добавить этап");
  await expect(button("Предзаказы")).toBeVisible();
  await button("Подключить источник").click();
  await dialog.getByLabel("Название").fill("Витрина");
  await dialog.getByLabel("Этап").selectOption({ label: "Предзаказы" });
  await dialog.getByLabel("События").selectOption("custom");
  await dialog.getByLabel("Действие").selectOption("set");
  await submit("Подключить источник");
  const endpoint = await dialog.getByLabel("Адрес для POST").inputValue();
  expect(new URL(endpoint).origin).toBe(new URL(address).origin);
  const authorization = await dialog.getByLabel("Заголовок Authorization").inputValue();
  await submit("Готово");
  await page.goto("about:blank");
  const post = (id: string, text: string, value: string, date: string) =>
    page.request.post(endpoint, {
      headers: { authorization },
      data: { eventId: id, text, value, occurredAt: date + "T12:15:00Z" },
    });
  for (const [id, text, value] of [
    ["10", "Открыли первые заказы", "8"],
    ["11", "Добавили серию фигурок", "15"],
    ["12", "Запустили доставку", "26"],
    ["13", "Открыли международные заказы", "45"],
    ["15", "Первая партия в производстве", "64"],
  ] as const) {
    const res = await post(id, text, value, "2025-11-" + id);
    expect(res.status()).toBe(200);
  }
  await page.goto(address);
  await expect(page.locator(".progress-value strong")).toHaveText("64 шт.");
  await button("Добавить запись").click();
  await dialog.getByLabel("Что изменилось").fill("Подтвердили заказы из магазинов и проверили упаковку.");
  await dialog.getByLabel("Новое значение").fill("72");
  await submit("Добавить запись");
  await expect(page.locator(".progress-value strong")).toHaveText("72 шт.");
  await shot(page, "product-1366");
  await page.locator(".progress-point").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".progress-selected")).toContainText("Открыли первые заказы");
  await button("Сбросить").click();
  await expect(page.locator(".progress-selected")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "product-390");
  await button("Добавить запись").click();
  await shot(page, "entry-390");
  await page.keyboard.press("Escape");
  await button("Источники").click();
  await expect(button("Пауза")).toBeVisible();
  await expect(page.getByText("Витрина", { exact: true })).toBeVisible();
  await button("Пауза").click();
  await expect(button("Возобновить")).toBeVisible();
  expect((await post("18", "Новый заказ", "99", "2025-11-18")).status()).toBe(401);
  await button("Отозвать").click();
  await submit("Отозвать");
  await expect(button("Возобновить")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/Значение · Отозван/)).toBeVisible();
  await button("Прогресс").click();
  await expect(page.locator(".progress-value strong")).toHaveText("72 шт.");
  await restoreLocale(page);
});

test("TQL → selected link → approved release, keeping an excluded feature in its parent", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await open(page);
  const profile = await (await page.request.get("/api/v1/me")).json();
  const create = async (path: string, data: object) => {
    const response = await page.request.post("/api/v1/" + path, {
      data,
      headers: { "x-yourtask-csrf": profile.csrfToken },
    });
    expect(response.ok(), String(response.status())).toBe(true);
    return response.json();
  };
  const spaceId = "space-production";
  const epic = await create("tickets", { spaceId, typeId: "type-epic", title: "Осенняя выставка" });
  const parent = await create("tickets", { spaceId, typeId: "type-epic", title: "Исследование мира" });
  const first = await create("tickets", {
    spaceId,
    typeId: "type-story",
    title: "Осенний показ. Карта мира",
    parentKey: parent.key,
  });
  const second = await create("tickets", {
    spaceId,
    typeId: "type-story",
    title: "Осенний показ. Обучение",
    parentKey: parent.key,
  });
  const type = await create("link-types", {
    name: "Запланировано в выпуск",
    inverseName: "В планах",
    symmetric: false,
  });
  const product = await create("tracked-products", {
    name: "Мир и события",
    metric: "Подготовка к выставке",
    unit: "%",
    target: "100",
    spaceId,
  });
  const stage = await create("tracked-products/" + product.id + "/stages", {
    kind: "release",
    ticketKey: epic.key,
    name: "Выставочная версия",
  });
  await page.goto("/search?q=" + encodeURIComponent('text ~ "Осенний показ"'));
  for (const card of [first, second])
    await page
      .locator(".search-list")
      .getByRole("checkbox", { name: new RegExp(card.key + "\\b") })
      .check();
  await page.getByRole("button", { name: /Связи с эпиком/ }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Ключ эпика").fill(epic.key);
  await form.getByLabel("Тип связи").selectOption(type.id);
  await shot(page, "epic-links-1366");
  await form.getByRole("button", { name: /Применить/ }).click();
  await expect(page.getByText(/Изменено 2 из 2/)).toBeVisible();
  await page.goto("/products/" + product.id);
  await page.getByRole("button", { name: "Этапы", exact: true }).click();
  await page.getByRole("button", { name: "Состав выпуска" }).click();
  const panel = page.locator(".progress-release");
  await panel.getByLabel("Связь карточки с эпиком").selectOption(type.id);
  await panel.getByRole("button", { name: "Исключить " + first.key }).click();
  await expect(panel.getByText("В составе · 1")).toBeVisible();
  await shot(page, "release-1366");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "release-390");
  await panel.getByRole("button", { name: "Подтвердить выпуск" }).click();
  await form.getByRole("button", { name: "Зафиксировать состав" }).click();
  await expect(panel.getByText(/Состав зафиксирован/)).toBeVisible();
  await page.reload();
  await expect(panel.getByText("Исключено")).toBeVisible();
  await expect(panel.getByText("Добавлено")).toBeVisible();
  expect((await (await page.request.get("/api/v1/tickets/" + first.key)).json()).relations.parents[0].key).toBe(
    parent.key,
  );
  expect((await (await page.request.get("/api/v1/tracked-products/" + product.id)).json()).entries[0].stageId).toBe(
    stage.id,
  );
  await restoreLocale(page);
});
