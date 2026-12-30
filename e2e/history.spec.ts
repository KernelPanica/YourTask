import { restoreLocale, useRussianLocale } from "./tree-ticket-ui";
import { expect, test, type Page } from "@playwright/test";

/**
 * YT-07, «что показать команде»: несколько правок тикета → вкладка «Действия» →
 * комментарий с упоминанием → задача из комментария.
 */
async function signIn(page: Page, login: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill(login);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await useRussianLocale(page);
  await expect(page.getByRole("heading", { name: "Начать работу" })).toBeVisible();
  await page.goto("/spaces");
  await expect(page.getByRole("heading", { name: "Пространства" })).toBeVisible();
}

test.afterEach(async ({ page }) => {
  await restoreLocale(page);
});

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
});

test("edits show up in Actions; a comment mentions a person and a ticket; a task is made from it", async ({ page }) => {
  await signIn(page, "anna");
  await page.getByRole("link", { name: /Тестовое пространство/ }).click();

  await page
    .getByRole("navigation", { name: "Разделы пространства" })
    .getByRole("link", { name: "Тикеты", exact: true })
    .click();

  // Тикет, на который сошлёмся из комментария.
  await page.getByRole("button", { name: "Создать тикет" }).click();
  await page.getByLabel("Название нового тикета").fill("Звуки прыжка");
  await page.getByRole("combobox", { name: "Тип", exact: true }).click();
  await page.getByRole("option", { name: "Задача", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Создать тикет" }).click();
  await page.getByRole("link", { name: "Открыть тикет" }).click();
  const other = (await page.locator(".ticket-header .ticket-key").textContent()) ?? "";
  await page.locator(".back-link").click();
  await page
    .getByRole("navigation", { name: "Разделы пространства" })
    .getByRole("link", { name: "Тикеты", exact: true })
    .click();
  await page.getByRole("button", { name: "Создать тикет" }).click();

  await page.getByLabel("Название нового тикета").fill("Жаба ныряет");
  await page.getByRole("combobox", { name: "Тип", exact: true }).click();
  await page.getByRole("option", { name: "Стори", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Создать тикет" }).click();
  await page.getByRole("link", { name: "Открыть тикет" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Жаба ныряет" })).toBeVisible();

  // Несколько правок через раскрываемые поля карточки.
  const property = (label: string) =>
    page
      .locator(".ticket-property")
      .filter({ has: page.locator(".ticket-property__label").getByText(label, { exact: true }) });
  const assignees = property("Исполнители");
  await assignees.locator("summary").click();
  await expect(assignees.getByRole("searchbox")).toBeFocused();
  await assignees.getByRole("searchbox").fill("Ben");
  await assignees.getByRole("option", { name: /Ben Tester/ }).click();
  await assignees.getByRole("searchbox").press("Enter");
  await expect(assignees.locator("summary")).toContainText("Ben Tester");
  await property("Приоритет").locator("summary").click();
  await property("Приоритет").getByRole("button", { name: "высокий", exact: true }).click();
  await expect(property("Приоритет").locator("summary")).toContainText("высокий");
  await property("Размер").locator("summary").click();
  await page.getByLabel("Размер", { exact: true }).selectOption({ label: "M" });
  await expect(property("Размер").locator("summary")).toContainText("M");
  await assignees.locator("summary").click();
  await assignees.getByRole("button", { name: /Удалить: Ben Tester/ }).click();
  await assignees.getByRole("searchbox").fill("Анна");
  await assignees.getByRole("option", { name: /Анна Тестова/ }).click();
  await assignees.getByRole("searchbox").press("Enter");
  await expect(assignees.locator("summary")).toContainText("Анна Тестова");

  // Вкладка «Действия»: кто, когда, было → стало.
  await page.getByRole("tab", { name: "Действия" }).click();
  const log = page.locator(".history-list");
  await expect(log).toContainText("Приоритет: обычный → высокий");
  await expect(log).toContainText("Размер: пусто → M");
  await expect(log).toContainText("Исполнители: пусто → Ben Tester");
  await expect(log).toContainText("Исполнители: Ben Tester → Анна Тестова");
  await expect(log).toContainText("Создан: Жаба ныряет");
  await expect(log.locator(".history-list__when").first()).toContainText("Анна Тестова");

  // Комментарий с упоминанием человека и тикета.
  await page.getByRole("tab", { name: /Комментарии/ }).click();
  await page.locator(".ticket-comment-compose > summary").click();
  const field = page.getByLabel("Комментарий", { exact: true });
  await field.fill(`Нужен звук, см. ${other}. `);
  await field.pressSequentially("@be");
  await page.getByRole("option", { name: /@ben/ }).click();
  await field.pressSequentially("озвучишь?");
  await page.keyboard.insertText(" **Звук** <u>прыжка</u>\n\n- Проверить громкость");
  const composer = page.locator(".comment-composer");
  await composer.getByRole("button", { name: "Режим просмотра" }).click();
  await composer.getByRole("button", { name: "Код + результат" }).click();
  await expect(field).toBeVisible();
  await expect(composer.locator(".markdown-preview strong")).toHaveText("Звук");
  await expect(composer.locator(".markdown-preview u")).toHaveText("прыжка");
  await page.getByRole("button", { name: "Отправить" }).click();
  await expect(page.getByRole("tab", { name: "Комментарии · 1" })).toBeVisible();
  const comment = page.locator(".comment").first();
  await expect(comment.getByRole("link", { name: "@Ben Tester" })).toBeVisible();
  await expect(comment.getByRole("link", { name: other })).toBeVisible();

  await page.reload();
  await expect(comment.locator("strong").filter({ hasText: "Звук" })).toBeVisible();
  await expect(comment.locator("u")).toHaveText("прыжка");

  // Отступы относятся к комментарию целиком, не к пунктам списка внутри Markdown.
  await expect(comment.locator(".markdown-preview li")).toHaveCSS("border-top-width", "0px");
  const viewport = page.viewportSize()!;
  for (const width of [320, 390, viewport.width]) {
    await page.setViewportSize({ width, height: viewport.height });
    await page.evaluate(() => document.fonts.ready);
    const layout = await comment.evaluate((el) => {
      const card = el.getBoundingClientRect();
      const body = el.querySelector(".markdown-preview")!.getBoundingClientRect();
      const actions = Array.from(el.querySelectorAll(".comment__actions button"));
      return {
        inset: Math.min(body.left - card.left, card.right - body.right),
        rows: new Set(actions.map((button) => button.getBoundingClientRect().top)).size,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });
    expect(layout.inset).toBeGreaterThanOrEqual(10);
    expect(layout.rows).toBe(1);
    expect(layout.overflow).toBe(0);
  }

  // Задача из комментария; комментарий показывает её статус.
  const makeTicket = comment.getByRole("button", { name: "Сделать тикетом" });
  const taskTitle = comment.getByLabel("Название задачи");
  await makeTicket.click();
  await taskTitle.fill("Озвучить прыжок жабы");
  await comment.getByRole("button", { name: "Изменить" }).click();
  await expect(taskTitle).toBeHidden();
  await comment.getByRole("button", { name: "Отмена" }).click();
  await expect(makeTicket).toHaveAttribute("aria-expanded", "false");
  await makeTicket.click();
  await expect(taskTitle).toHaveValue("Озвучить прыжок жабы");
  await comment.getByLabel("Исполнитель").selectOption({ label: "Ben Tester" });
  await comment.getByRole("button", { name: "Создать задачу" }).click();
  await expect(comment.getByText("Backlog")).toBeVisible();
  await comment.getByRole("link", { name: /^Задача TASK-/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Озвучить прыжок жабы" })).toBeVisible();
  await expect(page.locator(".md-preview blockquote")).toContainText("Нужен звук");
  await expect(page.getByRole("link", { name: /^TASK-\d+$/ }).first()).toBeVisible();

  // Упоминание тикета ведёт по ссылке.
  await page.goBack();
  await page.locator(".comment").first().getByRole("link", { name: other }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Звуки прыжка" })).toBeVisible();
});
