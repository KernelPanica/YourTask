import { test, expect } from "@playwright/test";

test.use({ reducedMotion: "reduce", colorScheme: "dark", viewport: { width: 390, height: 844 } });

test("compact board, settings, ticket and inherited workflow fit handheld and desktop views", async ({
  page,
}, info) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  const me = await (await page.request.get("/api/v1/me")).json();
  const post = async (path: string, data: object) => {
    const response = await page.request.post("/api/v1/" + path, { headers: { "x-yourtask-csrf": me.csrfToken }, data });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const spaceId = "space-production";
  const board = await post("boards", { spaceId, name: "Игровой мир", query: 'space = "production"' });
  const ticket = await post("tickets", { spaceId, typeId: "type-task", title: "Настроить освещение в порту" });
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
  };
  await page.goto("/boards/" + board.id);
  const card = page.locator("main article").first();
  await expect(card).toBeInViewport({ ratio: 0.75 });
  await shot("board-mobile");
  await page.getByRole("button", { name: "Вид доски" }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  const open = page.getByRole("button", { name: "Настроить", exact: true });
  await open.click();
  await expect(drawer.getByRole("tab", { name: "Основное" })).toBeVisible();
  await shot("settings-mobile");
  await drawer.getByRole("tab", { name: "Зоны" }).click();
  await expect(drawer.getByRole("tab", { name: "Зоны" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await page.setViewportSize({ width: 1366, height: 850 });
  await open.click();
  await expect(drawer).toBeVisible();
  await shot("settings");
  await page.keyboard.press("Escape");
  await page.goto("/tickets/" + ticket.key);
  await expect(page.getByRole("heading", { name: ticket.title })).toBeVisible();
  await expect(page.locator(".ticket-properties")).toBeVisible();
  await shot("ticket");
  await page.locator(".ticket-property > summary").filter({ hasText: "Исполнители" }).click();
  await expect(page.locator(".ticket-people-options").first()).toBeVisible();
  await page.goto("/types/type-task/scheme?space=space-production");
  const steps = page.locator(".scheme-step");
  await steps.nth(1).click();
  await expect(steps.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".scheme-readonly")).toHaveCount(1);
  await expect(page.locator("main input[type=checkbox]")).toHaveCount(0);
  await shot("workflow");
  await page.setViewportSize({ width: 360, height: 800 });
  await shot("workflow-small");
});
