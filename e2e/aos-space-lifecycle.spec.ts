import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Board, Space, Ticket } from "@yourtask/contracts";
const output = resolve(process.env.AOS_REVIEW_DIR ?? "../engineering/output/aos-acceptance");
test.use({ reducedMotion: "reduce" });
async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const r = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
  return r.status() === 204 ? (undefined as T) : await r.json();
}
async function capture(page: Page, name: string, section?: ReturnType<Page["locator"]>) {
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 950 });
    if (section) await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(output, `task-st12-${name}-${width}.png`), fullPage: true });
    if (section) await section.screenshot({ path: resolve(output, `task-st12-${name}-focus-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const buttons = section ? section.getByRole("button") : page.getByRole("button");
    for (const button of await buttons.all()) {
      if (await button.isVisible()) {
        const box = await button.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
    }
  }
  await page.setViewportSize({ width: 1366, height: 950 });
}
test("reviewed transfer and separate empty-space deletion/recovery retain identities and dependencies at desktop and mobile widths", async ({
  page,
}) => {
  test.setTimeout(180000);
  mkdirSync(output, { recursive: true });
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
  const source = await api<Space>(page, "POST", "/api/v1/spaces", { name: "ST12 disposable source" }),
    target = await api<Space>(page, "POST", "/api/v1/spaces", { name: "ST12 disposable target" });
  const board = await api<Board>(page, "POST", "/api/v1/boards", {
    name: "Synthetic retained board",
    spaceId: source.id,
    query: "",
  });
  const first = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    spaceId: source.id,
    typeId: "type-task",
    title: "Synthetic retained content",
  });
  await api(page, "POST", `/api/v1/tickets/${first.key}/comments`, { body: "Synthetic immutable comment" });
  await page.goto(`/spaces/${source.slug}?tab=settings`);
  const lifecycle = page.getByRole("region", { name: "Удаление и восстановление пространства" });
  await lifecycle.getByRole("button", { name: "Проверить остаток и зависимости" }).click();
  await expect(lifecycle.getByText("Сначала разрешите зависимости")).toBeVisible();
  await expect(lifecycle.getByRole("button", { name: "Предпросмотр отдельного действия" })).toBeDisabled();
  const packagePanel = page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: "Проверенный пакет: перенос, дубли и восстановление" }) });
  async function transfer() {
    await packagePanel.locator("summary").first().click();
    await expect(packagePanel.getByText("В согласованный пакет включено: 1")).toBeVisible();
    await packagePanel.getByLabel("Пространство-получатель").selectOption(target.id);
    await packagePanel.getByLabel("Причина переноса").fill("Synthetic browser review");
    await packagePanel.getByRole("button", { name: "Предпросмотр пакета", exact: true }).click();
    await expect(packagePanel.getByText("Проверено карточек: 1.", { exact: false })).toBeVisible();
  }
  await transfer();
  await capture(page, "transfer-preview", packagePanel);
  await packagePanel.getByRole("button", { name: "Отменить без изменений" }).click();
  expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${first.key}`)).spaceId).toBe(source.id);
  await packagePanel.getByRole("button", { name: "Предпросмотр пакета", exact: true }).click();
  await packagePanel.getByRole("button", { name: "Подтвердить именно этот пакет" }).click();
  await expect(packagePanel.getByText("Пакет выполнен: 1")).toBeVisible();
  expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${first.key}`)).spaceId).toBe(target.id);
  await packagePanel.getByRole("button", { name: "Безопасно отменить пакет" }).click();
  await expect
    .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${first.key}`)).spaceId)
    .toBe(source.id);
  await page.reload();
  await transfer();
  await packagePanel.getByRole("button", { name: "Подтвердить именно этот пакет" }).click();
  await expect(packagePanel.getByText("Пакет выполнен: 1")).toBeVisible();
  await lifecycle.getByRole("button", { name: "Проверить остаток и зависимости" }).click();
  await expect(lifecycle.getByText("Сначала разрешите зависимости")).toHaveCount(0);
  await expect(lifecycle.getByRole("checkbox").first()).toBeVisible();
  for (const c of await lifecycle.getByRole("checkbox").all()) await c.check();
  await lifecycle.getByLabel("Причина", { exact: true }).fill("Synthetic empty space deletion");
  await lifecycle.getByRole("button", { name: "Предпросмотр отдельного действия" }).click();
  const confirm = lifecycle.getByRole("button", { name: "Подтвердить удаление пространства", exact: true });
  await expect(confirm).toBeDisabled();
  await lifecycle.getByLabel("Введите точное имя пространства").fill(source.name);
  await lifecycle.getByLabel("Введите подтверждённое количество карточек").fill("0");
  await capture(page, "deletion-confirmation", lifecycle);
  await confirm.click();
  await expect(page).toHaveURL(/\/(?:spaces)?$/);
  await expect(page.getByRole("link", { name: new RegExp(source.name) })).toHaveCount(0);
  expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${first.key}`)).id).toBe(first.id);
  expect((await page.request.get(`/api/v1/boards/${board.id}`)).status()).toBe(404);
  await page.getByRole("button", { name: "Удалённые пространства и восстановление" }).click();
  const recovery = page.getByRole("region", { name: "Удаление и восстановление пространства" });
  await recovery.getByRole("button", { name: "Проверить остаток и зависимости" }).click();
  await expect(recovery.getByRole("checkbox").first()).toBeVisible();
  for (const c of await recovery.getByRole("checkbox").all()) await c.check();
  await recovery.getByLabel("Причина", { exact: true }).fill("Synthetic exact recovery");
  await recovery.getByRole("button", { name: "Предпросмотр отдельного действия" }).click();
  await recovery.getByLabel("Введите точное имя пространства").fill(source.name);
  await recovery.getByLabel("Введите подтверждённое количество карточек").fill("0");
  await capture(page, "recovery-confirmation", recovery);
  await recovery.getByRole("button", { name: "Подтвердить восстановление", exact: true }).click();
  await expect(page.getByRole("link", { name: new RegExp(source.name) })).toBeVisible();
  expect((await api<{ board: Board }>(page, "GET", `/api/v1/boards/${board.id}`)).board.id).toBe(board.id);
  expect((await api<Space>(page, "GET", `/api/v1/spaces/${source.slug}`)).id).toBe(source.id);
});
