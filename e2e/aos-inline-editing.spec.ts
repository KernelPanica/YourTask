import { mkdirSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import type { Board, Me, Ticket } from "@yourtask/contracts";

async function start(page: Page) {
  // Synthetic development SSO. Preserve the user's OS clipboard throughout the test.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (s: string) => {
          document.documentElement.dataset.lastCopied = s;
        },
      },
    });
  });
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  const me = (await (await page.request.get("/api/v1/me")).json()) as Me;
  const api = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const response = await page.request.fetch("/api/v1" + path, {
      method,
      headers: { "x-yourtask-csrf": me.csrfToken },
      ...(data ? { data } : {}),
    });
    expect(response.ok(), method + " " + path + " " + response.status()).toBeTruthy();
    return response.json();
  };
  await api("PATCH", "/me", { locale: "ru" });
  return api;
}

for (const width of [1600, 390])
  test(`AOS-5230 · inline, share, cancel, people and view modes ${width}`, async ({ page }) => {
    test.setTimeout(110000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 980 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const api = await start(page);
    const ticket = await api<Ticket>("POST", "/tickets", {
      spaceId: "space-production",
      typeId: "type-story",
      title: "Проверить сборку на Android",
      description:
        "Собрать версию для внутреннего тестирования и проверить установку поверх предыдущей.\n\nПроверить авторизацию и сохранение настроек после обновления.",
    });
    const path = "/tickets/" + ticket.key;
    const current = () => api<Ticket>("GET", path);
    const board = await api<Board>("POST", "/boards", {
      spaceId: ticket.spaceId,
      name: "Сборка " + width,
      query: "key = " + ticket.key,
    });
    const boardUrl = "/boards/" + board.id;
    const share = page.getByRole("button", { name: "Поделиться · " + ticket.key, exact: true });
    const mode = (label: string) => page.getByRole("button", { name: "Открыть " + label, exact: true });
    const shot = async (name: string) => {
      const dir = process.env.AOS_REVIEW_DIR;
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (dir) {
        mkdirSync(dir, { recursive: true });
        await page.screenshot({ path: dir + "/inline-" + name + "-" + width + ".png", animations: "disabled" });
      }
    };
    await page.goto(boardUrl);
    const card = page.locator(".board-card").filter({ hasText: ticket.title }).first();
    await expect(card).toBeVisible();
    await share.first().click();
    await expect(page.locator("html")).toHaveAttribute("data-last-copied", new URL(path, page.url()).href);
    await expect(page).toHaveURL(new URL(boardUrl, page.url()).href);
    await card.getByRole("button", { name: "Быстро изменить · " + ticket.key }).click();
    const quick = page.getByRole("dialog", { name: "Быстро изменить · " + ticket.key });
    await expect(quick.getByRole("button", { name: "обычный", exact: true })).toBeFocused();
    await shot("facade");
    await quick.getByRole("button", { name: "высокий", exact: true }).click();
    await expect(quick).toHaveCount(0);
    await expect.poll(async () => (await current()).priority).toBe("high");
    await card.locator(".board-card__title").click();
    const props = page.locator(".ticket-properties");
    const priority = props.locator(".ticket-property").filter({ hasText: "Приоритет" });
    await expect(priority.locator("summary")).toContainText("высокий");
    await expect(mode("сбоку")).toHaveAttribute("aria-pressed", "true");
    await shot("side");
    const icons = page.locator(".ticket-modes svg");
    await expect(icons).toHaveCount(3);
    const sizes = await icons.evaluateAll((list) => list.map((el) => el.getBoundingClientRect().width));
    console.log("mode icon widths", sizes);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
    await mode("по центру").click();
    await expect(page.locator(".task-ticket-shade[data-centered=true]")).toBeVisible();
    await shot("center");
    const assignees = props.locator('[data-transition-editor="assignees"]');
    await assignees.locator("summary").click();
    await expect(assignees.getByRole("searchbox")).toBeFocused();
    await assignees.getByRole("searchbox").fill("ben");
    await assignees.getByRole("searchbox").press("Enter");
    await expect(assignees.locator(".ticket-person-chip")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(assignees.locator("form")).toHaveCount(0);
    await expect(page.locator(".task-ticket-drawer")).toBeVisible();
    expect((await current()).people.assignees).toHaveLength(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(".task-ticket-drawer")).toHaveCount(0);
    await card.locator(".board-card__title").click();
    await expect(page.locator(".task-ticket-shade[data-centered=true]")).toBeVisible();
    await mode("на всю страницу").click();
    await expect(page.locator(".task-ticket-drawer")).toHaveCount(0);
    await expect(mode("на всю страницу")).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Поделиться", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-last-copied", new URL(path, page.url()).href);
    await priority.locator("summary").click();
    await priority.getByRole("button", { name: "низкий", exact: true }).click();
    await expect(priority.locator("summary")).toContainText("низкий");
    await expect.poll(async () => (await current()).priority).toBe("low");
    await assignees.locator("summary").click();
    for (const name of ["Анна", "Ben"]) {
      await assignees.getByRole("searchbox").fill(name);
      await assignees.getByRole("option", { name: new RegExp(name) }).click();
    }
    await expect(assignees.locator(".ticket-person-chip")).toHaveCount(2);
    await shot("people");
    await assignees.getByRole("searchbox").press("Enter");
    await expect(assignees.locator("summary")).toContainText("Анна");
    await expect.poll(async () => (await current()).people.assignees.length).toBe(2);
    await shot("full");
    await page.reload();
    await expect(mode("на всю страницу")).toHaveAttribute("aria-pressed", "true");
    await expect(priority.locator("summary")).toContainText("низкий");
    await mode("сбоку").click();
    await expect(page.locator(".task-ticket-drawer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new URL(boardUrl, page.url()).href);
    expect(errors).toEqual([]);
  });
