import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect } from "@playwright/test";

test("catalog matching report remains readable and operable at desktop and phone widths", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace", exact: true }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await page.goto("/people/catalog-report");
  await expect(page.getByRole("heading", { name: "Сопоставление с каталогом", exact: true })).toBeVisible();
  const row = page.getByRole("row", { name: /Пётр Старожил/ });
  await expect(row.getByLabel("Связать с", { exact: true })).toHaveValue("ys-test-petr");
  const before = process.env.YOURTASK_CATALOG_PHASE === "before";
  const folder = resolve("../engineering/output/aos-acceptance", before ? "before" : "");
  mkdirSync(folder, { recursive: true });
  const observations = [];
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.getByRole("button", { name: "Синхронизировать сейчас", exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: "Связать", exact: true })).toBeEnabled();
    await page.screenshot({ path: resolve(folder, `task-catalog-${width}.png`), fullPage: true });
    const geometry = await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
      rows: document.querySelectorAll(".data-table tbody tr").length,
    }));
    observations.push(geometry);
    expect(geometry.document).toBeLessThanOrEqual(width);
  }
  writeFileSync(resolve(folder, "task-catalog-observations.json"), JSON.stringify(observations, null, 2));
});
