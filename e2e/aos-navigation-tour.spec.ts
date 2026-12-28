import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
// Run separately with YOURTASK_E2E_ONBOARDING=1 so no returning-user fixture suppresses the claim.
test.skip(process.env.YOURTASK_E2E_ONBOARDING !== "1", "requires a fresh first-visit acceptance server");
async function signIn(page: Page, user: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill(user);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
}
test("first-visit tour and compact start remain independent for two ordinary RU/EN users", async ({
  browser,
  baseURL,
}) => {
  const out = resolve("../engineering/output/aos-acceptance");
  mkdirSync(out, { recursive: true });
  for (const [user, width, ru] of [
    ["anna", 390, true],
    ["ben", 1366, false],
  ] as const) {
    const page = await browser.newPage({ baseURL, viewport: { width, height: 900 } });
    try {
      await signIn(page, user);
      const tour = page.getByRole("dialog", { name: ru ? "Добро пожаловать в YourTask" : "Welcome to YourTask" });
      await expect(tour).toBeVisible();
      await expect(page).toHaveURL(/\/boards\?mode=spaces&slice=available$/);
      await page.screenshot({ path: resolve(out, `task-navigation-tour-${width}.png`) });
      if (ru) {
        const seen: string[] = [];
        for (let step = 0; step < 18; step++) {
          const current = page.locator(".first-visit-tour");
          await expect(current).toBeVisible();
          const title = await current.getByRole("heading").innerText();
          seen.push(title);
          const finish = current.getByRole("button", { name: "Завершить", exact: true });
          if (await finish.isVisible()) {
            const outcome = page.waitForResponse(
              (r) => r.url().endsWith("/api/v1/me/onboarding/outcome") && r.request().method() === "PUT",
            );
            await finish.click();
            expect((await outcome).request().postDataJSON()).toEqual({ outcome: "completed" });
            break;
          }
          await current.getByRole("button", { name: "Далее", exact: true }).click();
          await expect(current.getByRole("heading")).not.toHaveText(title);
        }
        expect(seen).toEqual([
          "Добро пожаловать в YourTask",
          "Карточки пространства",
          "Создать карточку",
          "Тип карточки",
          "Ваши доски",
          "Вид доски",
          "Мои задачи",
          "Сохранить фильтр",
          "Повторить экскурсию",
        ]);
        writeFileSync(resolve(out, "task-navigation-tour-steps.json"), JSON.stringify(seen, null, 2));
      } else await tour.getByRole("button", { name: "Skip tour", exact: true }).click();
      await expect(page).toHaveURL(`${baseURL}/`);
      await expect(
        page.getByRole("heading", { name: ru ? "Начать работу" : "Start working", exact: true }),
      ).toBeVisible();
      const board = page.locator("[data-directory-board] a").first();
      const href = await board.getAttribute("href");
      await board.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(`${baseURL}${href}`);
      await expect(page.locator(".board-page")).toBeVisible();
      await page.reload();
      await expect(page.locator(".first-visit-tour")).toHaveCount(0);
      await page.goto("/");
      // My tasks intentionally does not populate work-board recents.
      await expect(page.locator(".first-visit-tour")).toHaveCount(0);
    } finally {
      await page.close();
    }
  }
});
