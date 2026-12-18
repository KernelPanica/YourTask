import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, user: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill(user);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
}

test("private TQL: save during board creation, load in search and Ctrl+K, isolate by account", async ({
  page,
  browser,
  baseURL,
}) => {
  await login(page, "anna");
  await page.goto("/boards");
  const name = "Срочные карточки";
  const field = page.getByLabel("Фильтр TQL", { exact: true });
  await field.fill("priority = Urgent");
  await page.getByRole("button", { name: "Сохранить фильтр" }).click();
  await page.getByLabel("Сохранить как").fill(name);
  await page.getByLabel("Сохранить как").press("Enter");
  await expect(page.getByRole("status").filter({ hasText: name })).toBeVisible();
  await expect(page).toHaveURL(/\/boards$/);
  await page.reload();
  const selector = page.getByLabel("Шаблон фильтра", { exact: true });
  await selector.selectOption({ label: name });
  if (process.env.YOURTASK_TQL_SHOTS)
    await selector.locator("xpath=ancestor::form").screenshot({ path: "output/tql/board.png", animations: "disabled" });
  await expect(field).toHaveValue(/priority = "?Urgent"?/i);
  await page.goto("/search");
  await page.getByRole("button", { name: "Текст", exact: true }).click();
  await page.getByRole("combobox", { name: "Сохранённые фильтры" }).selectOption({ label: name });
  await expect(page.getByLabel("Запрос TQL", { exact: true })).toHaveValue(/priority = "?Urgent"?/i);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Сохранённые фильтры" }).selectOption({ label: name });
  await expect(dialog.locator('input[role="combobox"]')).toHaveValue(/priority = "?Urgent"?/i);
  expect(
    await dialog.locator(".filter-templates").evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  const other = await browser.newPage({ baseURL, locale: "ru-RU" });
  try {
    await login(other, "ben");
    const filters = await other.request.get("/api/v1/filters");
    expect(filters.ok()).toBe(true);
    expect((await filters.json()).items.some((item: { name: string }) => item.name === name)).toBe(false);
  } finally {
    await other.close();
  }
});

test("first tracker visit is shared across browser contexts and can be replayed manually", async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(
    process.env.YOURTASK_E2E_ONBOARDING !== "1",
    "Run this case separately on a fresh fixture with YOURTASK_E2E_ONBOARDING=1.",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "anna");
  const tour = page.locator(".first-visit-tour");
  await expect(tour).toBeVisible();
  await expect(tour.locator(".yws-tour-ring")).toBeVisible();
  if (process.env.YOURTASK_TQL_SHOTS) await page.screenshot({ path: "output/tql/tour.png", animations: "disabled" });
  expect(await tour.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await tour.getByRole("button", { name: "Далее" }).click();
  await expect(page).toHaveURL(/\/spaces\/[^/?]+$/);
  await expect(tour.locator("h2")).toHaveText("Карточки пространства");
  await tour.getByRole("button", { name: "Назад" }).click();
  await expect(tour.locator("h2")).toHaveText("Добро пожаловать в YourTask");
  await tour.getByRole("button", { name: "Пропустить тур" }).click();
  await expect(tour).toBeHidden();
  const fresh = await browser.newPage({ baseURL, locale: "ru-RU" });
  try {
    const visit = fresh.waitForResponse((r) => r.url().endsWith("/api/v1/me/onboarding/visit"));
    await login(fresh, "anna");
    expect(await (await visit).json()).toEqual({ show: false });
    const again = fresh.locator(".first-visit-tour");
    await expect(again).toBeHidden();
    const me = await (await fresh.request.get("/api/v1/me")).json();
    await fresh.goto("/people/" + me.user.id);
    await fresh.getByTestId("onboarding-replay-tour").click();
    await expect(again).toBeVisible();
    for (const selector of [
      ".space-overview__action[href*='tab=tickets']",
      ".tickets-panel__head button[aria-haspopup]",
      ".ticket-type-select",
      ".boards-list a",
      "#board-lanes, [data-tour-view]",
      ".query-editor__modes button:last-of-type",
      ".search-save input:not([type=checkbox])",
      "[data-testid=onboarding-replay-tour]",
    ]) {
      await again.getByRole("button", { name: "Далее" }).click();
      await expect
        .poll(async () =>
          fresh.evaluate((selector) => {
            const ring = document.querySelector(".yws-tour-ring")?.getBoundingClientRect();
            return Array.from(document.querySelectorAll(selector)).some((el) => {
              const rect = el.getBoundingClientRect();
              return (
                !!ring &&
                rect.width > 0 &&
                Math.abs(rect.left - ring.left - 5) < 2 &&
                Math.abs(rect.top - ring.top - 5) < 2
              );
            });
          }, selector),
        )
        .toBe(true);
    }
    await again.getByRole("button", { name: "Завершить" }).click();
    await expect(again).toBeHidden();
  } finally {
    await fresh.close();
  }
});
