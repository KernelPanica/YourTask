import { test, expect, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dashboard = pathToFileURL(resolve(process.env.ACCEPTANCE_YOURDASH_DIR ?? "../YourDash", "index.html")).href;

async function openMode(page: Page, mode: string) {
  await page.locator(`button[data-mode="${mode}"]`).click();
  await expect(page.locator("body")).toHaveAttribute("data-mode", mode);
}

async function chooseView(page: Page, name: RegExp) {
  await page.locator("#view-picker-label").click();
  await page.locator("#views").getByRole("button", { name }).click();
}

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:/i, (route) => route.abort());
  await page.goto(dashboard);
  await expect(page.locator("#gantt .bar[data-key]").first()).toBeVisible();
});

test("YD-01 · роадмап маркетинга и та же выборка на доске", async ({ page }) => {
  await expect(page.getByText("Ролик", { exact: true }).first()).toBeVisible();
  await expect(page.locator('.bar[data-key="MRK-158"]')).toBeVisible();
  await expect(page.locator(".selection-summary")).toContainText(/(?:17|21) тикетов/);
  const query = await page.locator("#statusline code").textContent();
  expect(query).toBeTruthy();
  await openMode(page, "board");
  await expect(page.locator("#statusline code")).toHaveText(query ?? "");
  await expect(page.locator('.board-card[data-key="MRK-158"]')).toContainText("Создание ролика");
});

test("YD-02 · сдвиг полосы, подтверждение зависимых и единый откат", async ({ page }) => {
  await chooseView(page, /Билд 0.3/);
  const bar = page.locator('.bar[data-key="AOS-501"]');
  await expect(bar).toBeVisible();
  const initial = await bar.getAttribute("aria-label");
  await bar.press("Shift+ArrowRight");
  await page.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(bar).not.toHaveAttribute("aria-label", initial ?? "");
  await page.locator("#undo-package").click();
  await expect(bar).toHaveAttribute("aria-label", initial ?? "");
});

test("YD-03 · сохранённый снимок плана и переключатель критического пути", async ({ page }) => {
  await page.locator("#zoom-tools").click();
  await page.locator("#take-snapshot").click();
  await page.locator("#snapshot-name").fill("План проверки");
  await page.locator("#snapshot-save").click();
  const selector = page.locator("#baseline-source");
  await expect(selector.getByRole("option", { name: "План проверки", exact: false })).toHaveCount(1);
  await page.locator("#toggle-critical").check();
  await expect(page.locator("#toggle-critical")).toBeChecked();
});

test("YD-04 · отпуск и риск в выборке командного билда", async ({ page }) => {
  await chooseView(page, /Билд 0.3/);
  await expect.poll(() => page.locator("#risk-count").textContent()).not.toBe("0");
  await page.locator("#toggle-risks").click();
  await expect(page.locator("#risks-panel")).toBeVisible();
  await expect(page.locator("#risks-list")).toContainText("AOS-469");
  await expect(page.locator("#risks-list")).toContainText("Арт-2");
});

test("YD-05 · метрики потока на квартальной истории", async ({ page }) => {
  await openMode(page, "dashboard");
  const metrics = page.getByRole("region", { name: "Метрики потока" });
  for (const label of ["DLT", "PCT", "DCT", "CBR"]) await expect(metrics).toContainText(label);
  await expect(metrics).toContainText(/перцент|P85|p85/);
});

test("YD-06 · четыре виджета обзора ПМа", async ({ page }) => {
  await openMode(page, "dashboard");
  for (const heading of [
    "Количество задач по статусам",
    "Задачи по ответственным",
    "Просрочено",
    "Загрузка на две недели",
  ])
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
});

test("YD-07 · снимок таблицы открывается рядом с переходом к Ганту", async ({ page }) => {
  await openMode(page, "transition");
  await expect(page.getByRole("heading", { name: /Локальный снимок таблицы/ })).toBeVisible();
  await expect(page.getByText(/ещё не подтверждена как доступная только для чтения/)).toBeVisible();
  await page.locator("#trans-goto-gantt").click();
  await expect(page.locator("body")).toHaveAttribute("data-mode", "gantt");
  await expect(page.locator("#statusline")).toContainText(/таблиц/);
});

test("YD-08 · подсказки на Ганте выключаются и возвращаются через профиль", async ({ page }) => {
  await expect(page.locator("#hint-next")).toBeVisible();
  await page.locator("#hint-off").click();
  await expect(page.locator("#hint-next")).toBeHidden();
  await page.locator("#profile-btn").click();
  await page.locator("#profile-hints").check();
  await page.locator("#profile-reset-hints").click();
  await expect(page.locator("#hint-next")).toBeVisible();
});

test("YD-09 · тепловая карта команды, день и фильтр по колодцу", async ({ page }) => {
  await openMode(page, "heatmap");
  await page.locator("#hm-team").selectOption({ label: "Жабы" });
  await expect(page.locator(".hm-row").first()).toBeVisible();
  await page.locator("button.hm-cell").first().click();
  await expect(page.locator("#side-panel")).toContainText("Клетка:");
  const values = await page
    .locator("#hm-well option")
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  const well = values.find((value) => value !== "all");
  expect(well).toBeDefined();
  await page.locator("#hm-well").selectOption(well!);
  await expect(page.locator(".hm-row").first()).toBeVisible();
});

test("YD-10 · поиск и экспорт справочника", async ({ page }) => {
  await openMode(page, "directory");
  const rows = page.locator(".dir-table tbody tr");
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();
  await page.locator("#dir-search").fill("ПМ-1");
  await expect(rows.first()).toContainText("ПМ-1");
  expect(await rows.count()).toBeLessThan(count);
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#dir-export").click()]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  await expect(page.locator("#dir-log")).toContainText(/экспорт/i);
});
