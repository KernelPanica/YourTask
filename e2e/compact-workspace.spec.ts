import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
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
  const phase =
    process.env.YOURTASK_COMPACT_PHASE === "before"
      ? "before"
      : process.env.YOURTASK_COMPACT_PHASE === "toolbar"
        ? "toolbar"
        : "after";
  const artifacts = resolve(process.env.AOS_REVIEW_DIR ?? "../engineering/output/aos-acceptance");
  mkdirSync(artifacts, { recursive: true });
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
    await page.screenshot({ path: resolve(artifacts, `task-compact-${phase}-${name}.png`), animations: "disabled" });
  };
  await page.goto("/boards/" + board.id);
  const card = page.locator("main article").first();
  await expect(card).toBeVisible();
  await shot("board-mobile");
  const geometry = await card.evaluate(
    (el) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          const box = el.getBoundingClientRect();
          resolve({
            ratio: entry!.intersectionRatio,
            card: { top: box.top, height: box.height, width: box.width },
            viewport: { width: innerWidth, height: innerHeight },
            sections: [...document.querySelectorAll(".board-page > *")].map((n) => ({
              class: n.className,
              height: n.getBoundingClientRect().height,
            })),
          });
        });
        observer.observe(el);
      }),
  );
  writeFileSync(resolve(artifacts, `task-compact-${phase}-geometry.json`), JSON.stringify(geometry, null, 2));
  console.log(JSON.stringify({ phase, geometry }));
  await expect(card).toBeInViewport({ ratio: 0.75 });
  expect(await card.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(500);
  const note = page.locator(".board-unmapped-note");
  if (await note.count()) {
    await expect(note.locator("summary")).toContainText(/Статусы без зоны · [1-9]/);
    await note.locator("summary").click();
    await expect(note.locator("p")).toContainText("Не сопоставлено");
    await note.locator("summary").click();
  }
  const selection = page.locator(".board-package-selection");
  await expect(selection).not.toHaveAttribute("open", "");
  await expect(selection.locator(":scope > summary")).toContainText("Выбор карточек");
  await expect(selection.locator(":scope > summary")).toContainText("0");
  await selection.locator(":scope > summary").click();
  await expect(selection.getByRole("button", { name: "Добавить текущую страницу", exact: true })).toBeVisible();
  await expect(
    selection.getByRole("button", { name: "Все результаты фильтра (после проверки предела)", exact: true }),
  ).toBeVisible();
  await selection.locator(":scope > summary").press("Space");
  await expect(selection).not.toHaveAttribute("open", "");
  await page.getByLabel(`Выбрать ${ticket.key}`, { exact: true }).check();
  await expect(selection).toHaveAttribute("open", "");
  await expect(selection.locator(":scope > summary")).toContainText("1");
  await expect(selection.locator("details.consolidation-actions > summary")).toBeVisible();
  await selection.scrollIntoViewIfNeeded();
  await shot("selection-mobile");
  await selection.locator(":scope > summary").click();
  await expect(page.getByLabel(`Выбрать ${ticket.key}`, { exact: true })).toBeChecked();
  await selection.locator(":scope > summary").press("Enter");
  await expect(selection).toHaveAttribute("open", "");
  await selection.getByRole("button", { name: "Очистить выбор", exact: true }).first().click();
  await expect(selection.locator(":scope > summary")).toContainText("0");
  await selection.locator(":scope > summary").click();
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
  await expect(card).toBeInViewport({ ratio: 0.75 });
  await shot("board-desktop");
  await open.click();
  await expect(drawer).toBeVisible();
  await shot("settings");
  await page.keyboard.press("Escape");
  await page.goto("/tickets/" + ticket.key);
  await expect(page.getByRole("heading", { name: ticket.title })).toBeVisible();
  await expect(page.locator(".ticket-properties")).toBeVisible();
  await shot("ticket");
  const assignees = page.locator('[data-transition-editor="assignees"]');
  await assignees.locator(".ticket-property > summary").click();
  await expect(assignees.getByRole("searchbox")).toBeFocused();
  await expect(assignees.getByRole("listbox", { name: "Исполнители", exact: true })).toBeVisible();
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
