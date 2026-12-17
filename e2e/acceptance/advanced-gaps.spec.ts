import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { BotTicketCredential, BotTicketPreview, Ticket } from "@yourtask/contracts";

async function signIn(page: Page, start = "/login") {
  await page.goto(start);
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
}

test("YS-AI ticket confirmation deep link returns to the same plan after YourSpace sign-in", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  await signIn(page);
  const suffix = randomUUID().slice(0, 8);
  const original = `Проверка ссылки ${suffix}`;
  const changed = `Обновлённая карточка ${suffix}`;
  const ticket = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: original,
  });
  const credential = await api<BotTicketCredential>(page, "POST", "/api/v1/me/bot-ticket-credentials");
  const headers = { Authorization: `Bearer ${credential.token}` };
  const context = await request.get(`/api/v1/integrations/bot/tickets/${ticket.key}`, { headers });
  expect(context.status()).toBe(200);
  const { ticketKey, version } = (await context.json()) as { ticketKey: string; version: number };
  const preview = await request.post("/api/v1/integrations/bot/ticket-plans", {
    headers,
    data: { ticketKey, expectedVersion: version, changes: { title: changed } },
  });
  expect(preview.status()).toBe(201);
  const { plan, confirmationPath, executionToken } = (await preview.json()) as BotTicketPreview;

  const unsigned = await browser.newContext({ baseURL, locale: "ru-RU" });
  try {
    const review = await unsigned.newPage();
    await signIn(review, confirmationPath);
    await expect(review).toHaveURL(new URL(confirmationPath, baseURL).href);
    await expect(review.getByText(original, { exact: true })).toBeVisible();
    await expect(review.getByText(changed, { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Подтвердить изменения" }).click();
    await expect(review.getByRole("status")).toHaveText("Подтверждено. Бот может применить этот план.");
    expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${ticket.key}`)).title).toBe(original);
    const applied = await request.post(`/api/v1/integrations/bot/ticket-plans/${plan.id}/apply`, {
      headers: { Authorization: `Bearer ${executionToken}`, "Idempotency-Key": `e2e-${suffix}` },
    });
    expect(applied.status()).toBe(200);
    expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${ticket.key}`)).title).toBe(changed);
  } finally {
    await unsigned.close();
  }
});

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const { csrfToken } = await (await fetch("/api/v1/me")).json();
      const response = await fetch(path, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          "x-yourtask-csrf": csrfToken,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.json();
    },
    { method, path, body },
  );
}

test("YT-21: a team board is instantiated from a parameterized template", async ({ page }) => {
  await signIn(page);
  const suffix = randomUUID().slice(0, 8);
  const team = await api<{ id: string }>(page, "POST", "/api/v1/feature-teams", {
    name: `Team ${suffix}`,
    key: `T${suffix}`,
  });
  const source = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
    name: `Source ${suffix}`,
    query: "team = Frogs",
    spaceId: "space-production",
  });
  const template = await api<{ id: string }>(page, "POST", `/api/v1/boards/${source.id}/templates`, {
    name: `Template ${suffix}`,
    parameterKind: "team",
  });
  const board = await api<{ id: string; query: string }>(
    page,
    "POST",
    `/api/v1/board-templates/${template.id}/instantiate`,
    { name: `Board ${suffix}`, spaceId: "space-production", parameterId: team.id, requestId: randomUUID() },
  );
  expect(board.query).toMatch(/team = .+ or involvedTeams = /i);
  expect(board.id).not.toBe(source.id);
});

test("YT-25: an absence can be created with dates through the ticket form", async ({ page }) => {
  await signIn(page);
  await page.goto("/spaces/production?tab=tickets");
  await page.getByRole("button", { name: "Создать тикет", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Создать тикет" });
  await dialog.getByRole("combobox", { name: "Тип", exact: true }).click();
  await dialog.getByRole("option", { name: "Отсутствие", exact: true }).click();
  await dialog.getByLabel("Первый день отсутствия").fill("2027-04-01");
  await dialog.getByLabel("Последний день отсутствия").fill("2027-04-03");
  await dialog.getByRole("button", { name: "Создать тикет", exact: true }).click();
  await expect(page.getByRole("link", { name: "Открыть тикет", exact: true })).toBeVisible();
});

test("YT-20: a story is cloned from its ticket", async ({ page }) => {
  await signIn(page);
  const types = (await api<{ items: { id: string; key: string }[] }>(page, "GET", "/api/v1/ticket-types")).items;
  const story = types.find((type) => type.key === "story")!;
  const original = await api<{ key: string; title: string }>(page, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: story.id,
    title: `Clone ${randomUUID().slice(0, 8)}`,
  });
  await page.goto(`/tickets/${original.key}`);
  await page.getByLabel("Действия с тикетом", { exact: true }).click();
  await page.getByRole("button", { name: "Клонировать тикет" }).click();
  await page.getByRole("button", { name: "Создать клон" }).click();
  await expect(page).not.toHaveURL(new RegExp(`/tickets/${original.key}$`));
  await expect(page.getByRole("heading", { name: new RegExp(original.title) })).toBeVisible();
});

test("NX-01: saved filter subscription persists and can be disabled", async ({ page }) => {
  await signIn(page);
  const filter = await api<{ id: string }>(page, "POST", "/api/v1/filters", {
    name: `Subscription ${randomUUID().slice(0, 8)}`,
    query: "type = story",
    shared: false,
  });
  const path = `/api/v1/filters/${filter.id}/subscription`;
  expect(await api(page, "PUT", path)).toEqual({ enabled: true });
  await page.reload();
  expect(await api(page, "GET", path)).toEqual({ enabled: true });
  expect(await api(page, "DELETE", path)).toEqual({ enabled: false });
  expect(await api(page, "GET", path)).toEqual({ enabled: false });
});

test("AI-06: select a suggested parent or create while suggestions are pending", async ({ page }) => {
  await signIn(page);
  const title = `Дрожание камеры при прыжке ${randomUUID().slice(0, 8)}`;
  const parent = await api<{ key: string }>(page, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-epic",
    title,
  });
  await page.goto("/spaces/production?tab=tickets");

  const open = page.getByRole("button", { name: "Создать тикет", exact: true });
  const dialog = page.getByRole("dialog", { name: "Создать тикет" });
  const titleField = dialog.getByLabel("Название нового тикета");
  const submit = dialog.getByRole("button", { name: "Создать тикет", exact: true });
  const createdTicket = () =>
    page.waitForResponse(
      (response) => response.url().endsWith("/api/v1/tickets") && response.request().method() === "POST",
    );
  await open.click();
  await dialog.getByRole("combobox", { name: "Тип", exact: true }).click();
  await dialog.getByRole("option", { name: "Стори", exact: true }).click();
  await titleField.fill(`${title} исправление`);
  await dialog.getByRole("button", { name: new RegExp(parent.key) }).click();
  const linked = createdTicket();
  await submit.click();
  const response = await linked;
  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ relations: { parents: [{ key: parent.key }] } });
  await expect(dialog).toBeHidden();

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/tickets/parent-suggestions", async (route) => {
    await held;
    await route.fulfill({ json: { items: [] } }).catch(() => {});
  });
  try {
    await open.click();
    const requested = page.waitForRequest("**/api/v1/tickets/parent-suggestions");
    await titleField.fill("Камера прыжок отдельно");
    await requested;
    const standalone = createdTicket();
    await submit.click();
    const created = await standalone;
    expect(created.status()).toBe(201);
    expect(await created.json()).toMatchObject({ relations: { parents: [] } });
    await expect(dialog).toBeHidden();
  } finally {
    release();
  }
});
