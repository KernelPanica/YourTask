import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Board, StatusScheme, Ticket, TicketType } from "@yourtask/contracts";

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

test("workflow list, pre-drop reasons, chooser cancellation and repair submit use the real API", async ({ page }) => {
  test.setTimeout(120_000);
  const evidence = resolve(process.env.AOS_REVIEW_DIR ?? "/tmp/yourtask-transition-evidence");
  mkdirSync(evidence, { recursive: true });
  await page.setViewportSize({ width: 1366, height: 1100 });
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  const type = await api<TicketType>(page, "POST", "/api/v1/ticket-types", {
    name: "Readiness browser proof",
    color: "#556677",
    icon: "flag",
    fieldIds: ["field-work-scope"],
  });
  const scheme = await api<StatusScheme>(page, "PUT", `/api/v1/ticket-types/${type.id}/scheme`, {
    spaceId: null,
    strictOrder: true,
    statuses: ["Backlog", "Review", "Verify", "Done"].map((name) => ({
      name,
      category: name === "Done" ? "done" : name === "Backlog" ? "queue" : "in_progress",
      waiting: false,
      outcomes: name === "Done" ? ["done", "cancelled"] : [],
      requirements: name === "Review" ? [{ kind: "field", fieldKey: "work_scope" }] : [],
      responsibleRoles: [],
      freezeRequirements: false,
    })),
  });
  const ticket = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    typeId: type.id,
    spaceId: "space-production",
    title: "Readiness preserves this card",
  });
  await page.goto(`/tickets/${ticket.key}`);
  await page.getByText("Посмотреть workflow", { exact: true }).click();
  const graph = page.locator(".ticket-workflow-view");
  await expect(graph.locator('[aria-current="step"]')).toContainText("Backlog");
  await expect(graph).toContainText("Состав работ");
  await expect(graph).toContainText("один шаг вперёд");
  await expect(graph.getByRole("link", { name: "Настроить схему этого типа в пространстве" })).toHaveAttribute(
    "href",
    `/types/${type.id}/scheme?space=space-production`,
  );
  await page.screenshot({ path: resolve(evidence, "workflow-1366.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: resolve(evidence, "workflow-390.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1366, height: 1100 });
  // Three types deliberately have different active schemes; the viewer must not reuse a previous graph.
  for (const [index, names] of [
    ["Queue", "Active", "Closed"],
    ["Draft", "Build", "QA", "Closed"],
  ].entries()) {
    const otherType = await api<TicketType>(page, "POST", "/api/v1/ticket-types", {
      name: `Readiness distinct ${index}`,
      color: "#556677",
      icon: "flag",
      fieldIds: [],
    });
    await api(page, "PUT", `/api/v1/ticket-types/${otherType.id}/scheme`, {
      spaceId: "space-production",
      strictOrder: index === 1,
      statuses: names.map((name, at) => ({
        name,
        category: at === names.length - 1 ? "done" : at ? "in_progress" : "queue",
        waiting: false,
        outcomes: at === names.length - 1 ? ["done", "cancelled"] : [],
        requirements: [],
        responsibleRoles: [],
        freezeRequirements: false,
      })),
    });
    const other = await api<Ticket>(page, "POST", "/api/v1/tickets", {
      typeId: otherType.id,
      spaceId: "space-production",
      title: `Distinct workflow ${index}`,
    });
    await page.goto(`/tickets/${other.key}`);
    await page.getByText("Посмотреть workflow", { exact: true }).click();
    await expect(page.locator(".ticket-workflow-view__body > ol > li")).toHaveCount(names.length);
    await expect(page.locator('.ticket-workflow-view [aria-current="step"]')).toContainText(names[0]!);
    await expect(page.locator(".ticket-workflow-view")).not.toContainText("Review");
  }
  const board = await api<Board>(page, "POST", "/api/v1/boards", {
    name: "Readiness only",
    spaceId: "space-production",
    query: `key = ${ticket.key}`,
  });
  await api(page, "PUT", `/api/v1/boards/${board.id}/zones`, {
    zones: [
      { id: "inbox", name: "Inbox", parentId: null, statuses: ["Backlog"] },
      { id: "review", name: "Review zone", parentId: null, statuses: ["Review", "Verify"] },
      { id: "done", name: "Done", parentId: null, statuses: ["Done"] },
    ],
  });
  const view = await api<{ prefs: Record<string, unknown> }>(page, "GET", `/api/v1/boards/${board.id}`);
  await api(page, "PUT", `/api/v1/boards/${board.id}/prefs`, { ...view.prefs, detail: 1, lanes: "none" });
  await page.goto(`/boards/${board.id}`);
  const source = page.locator(`[data-board-key="${ticket.key}"]`);
  const target = page.locator('.board-cell[aria-label="Review zone"]').first();
  await expect(source).toBeVisible();
  let moves = 0;
  page.on("request", (request) => {
    if (request.url().endsWith(`/boards/${board.id}/move`)) moves += 1;
  });
  const original = await source.boundingBox();
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent("dragstart", { dataTransfer });
  await expect(target).toContainText("Состав работ");
  await expect(target).toContainText("Verify");
  await expect(target).toContainText("один шаг вперёд");
  const during = await source.boundingBox();
  expect(during?.y).toBe(original?.y);
  expect(moves).toBe(0);
  await page.screenshot({ path: resolve(evidence, "drag-readiness-1366.png"), fullPage: true });
  await source.dispatchEvent("dragend", { dataTransfer });
  await expect(page.locator(".board-cell__readiness")).toHaveCount(0);
  // The actual mouse drag still opens the multi-status chooser and preserves the card on cancel.
  await source.dragTo(target, { sourcePosition: { x: 6, y: 6 }, targetPosition: { x: 10, y: 30 } });
  let chooser = page.getByRole("dialog", { name: "Какой статус в «Review zone»?" });
  await expect(chooser).toBeVisible();
  await expect(chooser).toContainText("Состав работ");
  await chooser.getByRole("button", { name: "Отмена", exact: true }).click();
  expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${ticket.key}`)).statusId).toBe(ticket.statusId);
  await page.setViewportSize({ width: 390, height: 844 });
  await source.getByRole("button", { name: `Переместить ${ticket.key}` }).click();
  chooser = page.getByRole("dialog", { name: `Куда перенести ${ticket.key}?` });
  await expect(chooser.getByRole("button", { name: "Verify", exact: true })).toBeDisabled();
  await expect(chooser).toContainText("Состав работ");
  await expect(chooser.getByRole("button", { name: "Отмена", exact: true })).toBeInViewport();
  await page.screenshot({ path: resolve(evidence, "move-chooser-390.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await chooser.getByRole("button", { name: "Review", exact: true }).click();
  const repair = page.getByRole("dialog", { name: `${ticket.key} → Review` });
  await expect(repair).toBeVisible();
  await repair.getByLabel("Состав работ", { exact: true }).fill("Browser proof repaired inline");
  await repair.getByRole("button", { name: "Перевести", exact: true }).click();
  await expect(repair).toHaveCount(0);
  const applied = await api<Ticket>(page, "GET", `/api/v1/tickets/${ticket.key}`);
  expect(applied.statusId).toBe(scheme.statuses[1]!.id);
  expect(applied.values.work_scope).toBe("Browser proof repaired inline");
  expect(moves).toBe(1);
});
