import { expect, test, type Page } from "@playwright/test";
import type { Me } from "@yourtask/contracts";

async function signIn(page: Page, login: "admin" | "anna") {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill(login);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (login === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
  await page.goto("/spaces");
  await expect(page.getByRole("heading", { name: "Пространства", exact: true })).toBeVisible();
  return (await (await page.request.get("/api/v1/me")).json()) as Me;
}

for (const width of [390, 1440]) {
  test(`space creation tile at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const { csrfToken } = await signIn(page, "admin");
    const headers = { "x-yourtask-csrf": csrfToken };
    const templateName = `Шаблон демо ${width}`;
    const template = await page.request.post("/api/v1/spaces/space-production/templates", {
      headers,
      data: { name: templateName },
    });
    expect(template.status(), await template.text()).toBe(201);

    const cells = page.locator("main .space-grid > li");
    const tile = cells.last();
    const add = tile.getByRole("button", { name: "Создать пространство", exact: true });
    await expect(cells.first().getByRole("link")).toBeVisible();
    await expect(add).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Название", exact: true })).toHaveCount(0);
    await add.scrollIntoViewIfNeeded();
    const before = await tile.boundingBox();
    const first = await cells.first().boundingBox();
    expect(before).not.toBeNull();
    expect(first).not.toBeNull();
    if (width === 390) expect(before!.x).toBe(first!.x);
    else expect(before!.width).toBeCloseTo(first!.width, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: info.outputPath(`spaces-${width}-closed.png`), animations: "disabled" });

    await add.focus();
    await page.keyboard.press("Enter");
    const scratch = tile.getByRole("button", { name: "С нуля", exact: true });
    const fromTemplate = tile.getByRole("button", { name: "Из шаблона", exact: true });
    await expect(scratch).toBeFocused();
    await expect(fromTemplate).toBeVisible();
    await expect(add).toHaveCount(0);
    expect(await tile.boundingBox()).toEqual(before);
    await page.screenshot({ path: info.outputPath(`spaces-${width}-expanded.png`), animations: "disabled" });

    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    const plainForm = page.getByRole("dialog", { name: "Создать пространство" });
    const plainName = `Черновое пространство ${width}`;
    await expect(plainForm.getByRole("textbox", { name: "Название" })).toBeFocused();
    await plainForm.getByRole("textbox", { name: "Название" }).fill(plainName);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: plainName })).toBeVisible();

    await page.goto("/spaces");
    await add.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(fromTemplate).toBeFocused();
    await page.keyboard.press("Enter");
    const templateForm = page.getByRole("dialog", { name: "Новое пространство из шаблона" });
    const nameFromTemplate = `Пространство из шаблона ${width}`;
    await expect(templateForm.getByLabel("Шаблон", { exact: true })).toBeFocused();
    await templateForm.getByLabel("Шаблон", { exact: true }).selectOption({ label: `${templateName} · v1` });
    await templateForm.getByRole("textbox", { name: "Название" }).fill(nameFromTemplate);
    const instantiating = page.waitForResponse(
      (response) => response.url().endsWith("/instantiate") && response.request().method() === "POST",
    );
    await templateForm.getByRole("button", { name: "Создать пространство" }).click();
    const created = await instantiating;
    expect(created.status(), await created.text()).toBe(201);
    await expect(page.getByRole("heading", { name: nameFromTemplate })).toBeVisible();
  });
}

test("a regular member has no space creation tile", async ({ page }) => {
  const { csrfToken } = await signIn(page, "anna");
  await expect(page.locator("main .space-grid").getByRole("link").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Создать пространство" })).toHaveCount(0);
  const headers = { "x-yourtask-csrf": csrfToken };
  const blank = await page.request.post("/api/v1/spaces", { headers, data: { name: "Проверка прав" } });
  const template = await page.request.post("/api/v1/space-templates/permission-check/instantiate", {
    headers,
    data: { name: "Проверка прав", requestId: "permission-check" },
  });
  expect(blank.status()).toBe(403);
  expect(template.status()).toBe(403);
});
