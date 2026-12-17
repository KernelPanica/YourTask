import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
test.use({ reducedMotion: "reduce" });
test("board design comparable evidence", async ({ page }) => {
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
      data: { name: "Релиз продукта", query: "", spaceId: null },
    })
  ).json();
  await page.goto("/boards/" + board.id);
  await page
    .getByRole("button", { name: /^(Создать|Создать в «Discovery»)$/, exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Пространство", exact: true }).click();
  await dialog.getByRole("option").filter({ hasText: "Производство" }).click();
  await dialog.getByLabel("Название", { exact: true }).fill("Проверить сборку перед релизом");
  await dialog.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(dialog).toBeHidden();
  const phase = process.env.BOARD_PHASE || "before";
  mkdirSync("/tmp/yw-redesign/task/" + phase, { recursive: true });
  for (const width of [360, 768, 1440])
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: `/tmp/yw-redesign/task/${phase}/board-${width}-${theme}.png`,
        fullPage: true,
        animations: "disabled",
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page
        .getByRole("button", { name: /^(Создать|Создать в «Discovery»)$/, exact: true })
        .first()
        .click();
      await dialog.getByLabel("Название", { exact: true }).fill("Подготовить заметки к выпуску");
      await page.screenshot({
        path: `/tmp/yw-redesign/task/${phase}/create-${width}-${theme}.png`,
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
    }
});
