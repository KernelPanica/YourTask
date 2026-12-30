import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Ticket, TicketType, StatusScheme, Board, TicketTemplate } from "@yourtask/contracts";

const screenshots = resolve(process.env.AOS_REVIEW_DIR ?? "../engineering/output/aos-acceptance");
test.use({ reducedMotion: "reduce" });
async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const response = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBeTruthy();
  return response.status() === 204 ? (undefined as T) : ((await response.json()) as T);
}
async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 950 });
    if (name === "transition") {
      const field = await page
        .locator(".ticket-workflow")
        .getByRole("textbox", { name: "Состав работ", exact: true })
        .boundingBox();
      const submit = await page
        .locator(".ticket-workflow")
        .getByRole("button", { name: "Перевести", exact: true })
        .boundingBox();
      expect(submit!.y - (field!.y + field!.height)).toBeGreaterThanOrEqual(8);
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({ path: resolve(screenshots, `task-workflow-${name}-${width}.png`), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1366, height: 950 });
}

test("isolated workflow controls: templates, scoped rules, people, atomic transition, drag/drop and retirement", async ({
  page,
}) => {
  test.setTimeout(240_000);
  mkdirSync(screenshots, { recursive: true });
  await page.setViewportSize({ width: 1366, height: 950 });
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
  await page.reload();
  const contextField = await api<{ id: string }>(page, "POST", "/api/v1/fields", {
    name: "Контекст решения",
    key: "decision_context",
    kind: "text",
  });
  const type = await api<TicketType>(page, "POST", "/api/v1/ticket-types", {
    name: "Workflow browser acceptance",
    color: "#556677",
    icon: "flag",
    fieldIds: ["field-feature-goal", "field-work-scope", "field-specification", contextField.id],
  });
  // Deliberately opt in only the temporary type. Ordinary text fields still support prose.
  await api(page, "PATCH", `/api/v1/ticket-types/${type.id}`, {
    fieldIds: type.fieldIds,
    documentFieldIds: ["field-specification"],
  });
  const scheme = await api<StatusScheme>(page, "PUT", `/api/v1/ticket-types/${type.id}/scheme`, {
    spaceId: null,
    strictOrder: false,
    statuses: [
      {
        name: "Backlog",
        category: "queue",
        waiting: false,
        outcomes: [],
        requirements: [],
        responsibleRoles: [],
        freezeRequirements: false,
      },
      {
        name: "Review",
        category: "in_progress",
        waiting: false,
        outcomes: [],
        requirements: [{ kind: "field", fieldKey: "work_scope" }],
        responsibleRoles: [],
        freezeRequirements: false,
      },
      {
        name: "Verification",
        category: "in_progress",
        waiting: false,
        outcomes: [],
        requirements: [
          { kind: "field", fieldKey: "work_scope" },
          { kind: "comment", role: "tester" },
          { kind: "goal_or_milestone" },
        ],
        responsibleRoles: [],
        freezeRequirements: false,
      },
      {
        name: "Done",
        category: "done",
        waiting: false,
        outcomes: ["done", "cancelled"],
        requirements: [{ kind: "comment", role: "assignees" }],
        responsibleRoles: [],
        freezeRequirements: false,
      },
    ],
  });
  await page.goto(`/types/${type.id}`);
  await page.getByLabel("Название шаблона").fill("Browser proof template");
  await page.getByRole("button", { name: "Новый шаблон", exact: true }).click();
  await expect(page).toHaveURL(/\/templates\//);
  const templateId = page.url().split("/").at(-1)!;
  await page.getByRole("textbox", { name: "Теги", exact: true }).fill("browser-proof");
  await page.getByRole("textbox", { name: "Цель фичи", exact: true }).fill("Goal from a template");
  await page.getByRole("textbox", { name: "Контекст решения", exact: true }).fill("Текст из пользовательского поля");
  const sections = page.locator(".template-sections");
  await sections.locator("summary").click();
  await expect(sections.getByRole("checkbox", { name: "Ссылка на ТЗ" })).toHaveCount(0);
  await expect(sections.getByRole("checkbox", { name: "Цель фичи" })).toBeChecked();
  await sections.getByRole("checkbox", { name: "Контекст решения" }).check();
  await expect(page.locator(".ticket-preview").getByRole("heading", { name: "Контекст решения" })).toBeVisible();
  await expect(page.locator(".ticket-preview dt", { hasText: "Контекст решения" })).toHaveCount(0);
  await capture(page, "sections");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("Сохранено", { exact: true })).toBeVisible();
  const template = await api<TicketTemplate>(page, "GET", `/api/v1/ticket-templates/${templateId}`);
  expect(template.tags).toEqual(["browser-proof"]);
  expect(template.descriptionFieldIds).toEqual(["field-feature-goal", "field-work-scope", contextField.id]);
  await page.reload();
  await sections.locator("summary").click();
  await expect(sections.getByRole("checkbox", { name: "Контекст решения" })).toBeChecked();
  await api(page, "POST", `/api/v1/ticket-types/${type.id}/templates`, { name: "Plain browser template" });
  await page.goto(`/types/${type.id}`);
  const ruleCard = page
    .locator(".ui-card")
    .filter({ has: page.getByRole("heading", { name: "Условные правила переходов", exact: true }) });
  await ruleCard.getByLabel("Название", { exact: true }).fill("Browser conditional completion");
  await ruleCard.getByLabel("Все метки (через запятую)").fill("browser-proof");
  await ruleCard
    .getByRole("group", { name: /Проверять при входе/ })
    .getByLabel("Done", { exact: true })
    .check();
  await ruleCard
    .getByRole("group", { name: /Обязательные поля/ })
    .getByLabel("Ссылка на ТЗ", { exact: true })
    .check();
  await capture(page, "rules");
  await ruleCard.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(ruleCard.getByText("Browser conditional completion", { exact: true })).toBeVisible();
  const issue = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    typeId: type.id,
    spaceId: "space-production",
    templateId,
    title: "Browser atomic transition",
  });
  await page.goto(`/tickets/${issue.key}`);
  const properties = page.locator(".ticket-properties");
  await expect(page.getByRole("heading", { name: "Контекст решения", exact: true })).toBeVisible();
  await expect(properties.getByText("Контекст решения", { exact: true })).toHaveCount(0);
  expect(issue.values.decision_context).toBe("Текст из пользовательского поля");
  const directory = await api<{ items: { id: string; name: string; catalog?: { username?: string } }[] }>(
    page,
    "GET",
    "/api/v1/people",
  );
  const reviewerNames = ["anna", "ben"].map(
    (login) => directory.items.find((person) => person.catalog?.username === login)!.name,
  );
  const reviewers = properties.locator('[data-transition-editor="tester"] .ticket-property').first();
  await reviewers.locator("summary").click();
  for (const name of reviewerNames) {
    await reviewers.getByRole("searchbox").fill(name);
    await reviewers.getByRole("option", { name: new RegExp(name) }).click();
  }
  await reviewers.getByRole("searchbox").press("Enter");
  await properties.locator(".ticket-property > summary").filter({ hasText: "Подтверждение проверки" }).click();
  await properties.getByLabel("Подтверждение проверки", { exact: true }).selectOption("all");
  await expect
    .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).reviewPolicy)
    .toBe("all");
  await expect
    .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).people.reviewers?.length)
    .toBe(2);
  await capture(page, "people");
  await page.locator(".ticket-status-control > summary").click();
  await page.getByLabel("Перевести в").selectOption({ label: "Review" });
  const workflow = page.locator(".ticket-workflow");
  await workflow.getByLabel("Состав работ", { exact: true }).fill("Cancelled draft");
  await workflow.getByRole("button", { name: "Отмена", exact: true }).click();
  let current = await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`);
  expect(current.values.work_scope).toBeUndefined();
  expect(current.statusId).toBe(scheme.statuses[0]!.id);
  await workflow.getByLabel("Перевести в").selectOption({ label: "Review" });
  await workflow.getByLabel("Состав работ", { exact: true }).fill("Atomic scope\nSecond line");
  await capture(page, "transition");
  await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
  await expect
    .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).statusId)
    .toBe(scheme.statuses[1]!.id);
  current = await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`);
  expect(current.values.work_scope).toBe("Atomic scope\nSecond line");
  // A role requirement is returned by the server, not inferred from a missing local value.
  await workflow.getByLabel("Перевести в").selectOption({ label: "Verification" });
  await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
  await expect(workflow.getByRole("alert")).toContainText("каждого назначенного проверяющего");
  await expect(workflow.getByRole("button", { name: "Написать комментарий" })).toHaveCount(0);
  await workflow.getByRole("button", { name: "Открыть редактор" }).click();
  await expect(page.locator('[data-transition-editor="relations"]')).toBeFocused();
  await expect(page.locator('[data-transition-editor="relations"]')).toBeVisible();
  expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).statusId).toBe(current.statusId);
  await properties.getByRole("button", { name: "Назначить на себя" }).click();
  await expect(properties.getByRole("button", { name: "Назначить на себя" })).toHaveCount(0);
  await page.getByRole("tab", { name: "Действия", exact: true }).click();
  await workflow.getByLabel("Перевести в").selectOption({ label: "Done" });
  await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
  const write = workflow.getByRole("button", { name: "Написать комментарий" });
  await expect(write).toBeVisible();
  await expect(workflow.getByRole("combobox", { name: "Исход", exact: true })).toHaveValue("done");
  await expect(page.getByText("Сохранено", { exact: true })).toHaveCount(0, { timeout: 8000 });
  await capture(page, "comment");
  await write.click();
  const comment = page.getByLabel("Комментарий", { exact: true });
  await expect(comment).toBeFocused();
  await comment.fill("Приёмка исполнителем после проверки");
  await page.locator(".comment-composer").getByRole("button", { name: "Отправить" }).click();
  await expect(page.locator(".comment-list")).toContainText("Приёмка исполнителем после проверки");
  // The comment must not override the independent condition contributed by the template tag.
  const sourceUrl = "https://docs.example.test/specifications/flow";
  const documentUrl = workflow.getByRole("textbox", { name: "Ссылка на документ", exact: true });
  const attach = workflow.getByRole("button", { name: "Прикрепить", exact: true });
  await documentUrl.fill("пояснение вместо адреса");
  await expect(documentUrl).toHaveAttribute("aria-invalid", "true");
  await expect(attach).toBeDisabled();
  await expect(workflow.getByText(/Укажите полный адрес/)).toBeVisible();
  await documentUrl.fill(sourceUrl);
  await expect(attach).toBeEnabled();
  await attach.click();
  await expect(documentUrl).toHaveCount(0);
  await expect(page.locator(`a[href="${sourceUrl}"]`).first()).toHaveCount(1);
  await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
  await expect
    .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).statusId)
    .toBe(scheme.statuses[3]!.id);
  const after = await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`);
  expect(after.documentBindings?.specification).toBe(true);
  expect(after.values.specification).toBeUndefined();
  const board = await api<Board>(page, "POST", "/api/v1/boards", {
    name: "Browser contextual drop",
    spaceId: "space-production",
    query: "",
  });
  await api(page, "PUT", `/api/v1/boards/${board.id}/zones`, {
    zones: [
      { id: "inbox", name: "Inbox", parentId: null, statuses: ["Backlog"] },
      { id: "review", name: "Review", parentId: null, statuses: ["Review", "Verification"] },
      { id: "done", name: "Done", parentId: null, statuses: ["Done"] },
    ],
  });
  const boardView = await api<{ prefs: Record<string, unknown> }>(page, "GET", `/api/v1/boards/${board.id}`);
  await api(page, "PUT", `/api/v1/boards/${board.id}/prefs`, { ...boardView.prefs, detail: 1 });
  const dropped = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    typeId: type.id,
    spaceId: "space-production",
    templateId,
    title: "Browser drag contextual form",
  });
  await api(page, "POST", `/api/v1/tickets/${dropped.key}/assign-me`, { version: dropped.version });
  // Keep the entire HTML5 drag path visible, matching the existing board acceptance harness.
  await page.setViewportSize({ width: 1366, height: 2400 });
  await page.goto(`/boards/${board.id}`);
  const dragTarget = page.locator('.board-cell[aria-label="Review"]').first();
  const source = page.locator(`[data-board-key="${dropped.key}"]`);
  await expect(source).toHaveAttribute("draggable", "true");
  const targetBox = await dragTarget.boundingBox();
  const sourceBox = await source.boundingBox();
  const viewport = page.viewportSize()!;
  // The drop cell extends below the viewport. Its bottom/centre may scroll the
  // page after mouse-down, invalidating the native HTML5 drag gesture. Keep both
  // mouse positions visible and away from card links, matching zboards.spec.ts.
  const targetPosition = { x: 10, y: Math.min(140, targetBox!.height - 10) };
  expect(sourceBox!.y + 6).toBeLessThan(viewport.height);
  expect(targetBox!.y + targetPosition.y).toBeLessThan(viewport.height);
  const review = scheme.statuses.find((status) => status.name === "Review")!;
  await source.dragTo(dragTarget, { sourcePosition: { x: 6, y: 6 }, targetPosition });
  const chooser = page.getByRole("dialog", { name: "Какой статус в «Review»?" });
  await expect(chooser).toBeVisible();
  await expect(chooser).toContainText("Состав работ");
  await chooser.getByRole("button", { name: "Review", exact: true }).click();

  expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${dropped.key}`)).statusId).toBe(scheme.statuses[0]!.id);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Состав работ", { exact: true }).fill("Scope from board drag");
  await capture(page, "drag-dialog");
  await dialog.getByRole("button", { name: "Перевести", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const appliedDrop = await api<Ticket>(page, "GET", `/api/v1/tickets/${dropped.key}`);
  expect(appliedDrop.values.work_scope).toBe("Scope from board drag");
  expect(appliedDrop.statusId).toBe(review.id);
  await page.setViewportSize({ width: 1366, height: 2400 });
  const doneCell = page.locator('.board-cell[aria-label="Done"]').first();
  await source.dragTo(doneCell, { sourcePosition: { x: 6, y: 6 }, targetPosition });
  await expect(dialog.getByRole("alert")).toContainText("назначенных исполнителей");
  const commentLink = dialog.getByRole("link", { name: "Написать комментарий" });
  const destination = page.waitForEvent("popup");
  await commentLink.click();
  const linked = await destination;
  await expect(linked.getByLabel("Комментарий", { exact: true })).toBeFocused();
  await linked.close();
  await expect(dialog).toBeVisible();
  expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${dropped.key}`)).statusId).toBe(review.id);
  await page.goto(`/types/${type.id}`);
  const retirement = page
    .locator(".ui-card")
    .filter({ has: page.getByRole("heading", { name: "Доступность типа при создании", exact: true }) });
  await retirement.getByRole("button", { name: "Предпросмотр изменений", exact: true }).click();
  await retirement.getByRole("checkbox").check();
  await capture(page, "retirement");
  await retirement.getByRole("button", { name: "Скрыть из создания", exact: true }).click();
  await expect
    .poll(async () => (await api<TicketType>(page, "GET", `/api/v1/ticket-types/${type.id}`)).creationEnabled)
    .toBe(false);
  await retirement.getByRole("button", { name: "Предпросмотр изменений", exact: true }).click();
  await retirement.getByRole("checkbox").check();
  await retirement.getByRole("button", { name: "Вернуть в создание", exact: true }).click();
  await expect
    .poll(async () => (await api<TicketType>(page, "GET", `/api/v1/ticket-types/${type.id}`)).creationEnabled)
    .toBe(true);
});
