import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Board, Ticket, TicketType, StatusScheme } from "@yourtask/contracts";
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
  return r.status() === 204 ? (undefined as T) : ((await r.json()) as T);
}
async function readBoard(page: Page, id: string): Promise<Board> {
  return (await api<{ board: Board }>(page, "GET", `/api/v1/boards/${id}`)).board;
}
async function login(page: Page, who: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill(who);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (who === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
  await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
}
async function openWorkflow(page: Page) {
  const control = page.locator(".ticket-status-control");
  await expect(control.locator(":scope > summary")).toBeVisible();
  if ((await control.getAttribute("open")) === null) await control.locator(":scope > summary").click();
  await expect(page.getByLabel("Перевести в", { exact: true })).toBeVisible();
}
async function capture(page: Page, name: string, width: number) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({
    path: resolve(output, `task-st10-${name}-${width}.png`),
    fullPage: !["draft-preview", "l3-order"].includes(name),
  });
}
for (const width of [1366, 390])
  test(`ST10 lead process, L3, copy and safe settings return ${width}`, async ({ page, context, browser }) => {
    test.setTimeout(180000);
    mkdirSync(output, { recursive: true });
    await page.setViewportSize({ width, height: 950 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await context.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    await login(page, "ben");
    const me = await api<{ user: { id: string; role: string }; canEditTicketTypes: boolean }>(
      page,
      "GET",
      "/api/v1/me",
    );
    expect(me.user.role).not.toBe("superadmin");
    expect(me.canEditTicketTypes).toBe(true);
    const spaces = await api<{ items: { id: string; slug: string; rights: string[] }[] }>(
      page,
      "GET",
      "/api/v1/spaces",
    );
    const space = spaces.items.find((s) => s.slug === "production")!;
    if (width === 1366) expect(space.rights).not.toContain("configure");
    const setup = await browser.newContext({ baseURL: new URL(page.url()).origin });
    await setup.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    const adminPage = await setup.newPage();
    await login(adminPage, "admin");
    const profiles = await api<{ items: { id: string; name: string; key: string }[] }>(
      adminPage,
      "GET",
      "/api/v1/access/profiles",
    );
    const lead = profiles.items.find((p) => p.name === "Лид")!;
    expect(lead).toBeTruthy();
    const grants = await api<{ items: { profileId: string; subject: { id: string }; place: { spaceId: string } }[] }>(
      adminPage,
      "GET",
      `/api/v1/access/grants?spaceId=${space.id}`,
    );
    if (!grants.items.some((g) => g.profileId === lead.id && g.subject.id === me.user.id))
      await api(adminPage, "POST", "/api/v1/access/grants", {
        subject: { kind: "person", id: me.user.id },
        place: { spaceId: space.id, branchKey: null, fieldKey: null, fieldValue: null },
        profileId: lead.id,
      });
    await setup.close();
    const withLead = await api<{ items: typeof spaces.items }>(page, "GET", "/api/v1/spaces");
    expect(withLead.items.find((s) => s.id === space.id)!.rights).toEqual(
      expect.arrayContaining(["configure", "boards_space"]),
    );
    const rightsBefore = await api(page, "GET", "/api/v1/spaces");
    await page.goto("/fields");
    await expect(page.getByRole("heading", { name: "Поля", exact: true })).toBeVisible();
    await expect(page.locator(".data-table").getByText("due_date", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Создать", exact: true })).toHaveCount(0);
    const csrf = (await (await page.request.get("/api/v1/me")).json()).csrfToken;
    const fieldDenied = await page.request.post("/api/v1/fields", {
      headers: { "x-yourtask-csrf": csrf },
      data: { name: `ST10 denied ${width}`, kind: "text" },
    });
    expect(fieldDenied.status()).toBe(403);
    await capture(page, "lead-fields-readonly", width);
    await page.goto("/types");
    await page.getByRole("button", { name: "Новый тип", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Название", { exact: true }).fill(`ST10 process ${width}`);
    await page.getByRole("dialog").getByRole("button", { name: "Создать", exact: true }).click();
    await expect(page.getByRole("heading", { name: `ST10 process ${width}`, exact: true })).toBeVisible();
    const typeId = new URL(page.url()).pathname.split("/").at(-1)!;
    await page
      .getByRole("group", { name: /Поля типа/ })
      .getByRole("checkbox", { name: /^Срок due_date/ })
      .check();
    await page.getByRole("button", { name: "Сохранить", exact: true }).first().click();
    await expect(page.getByText("Сохранено", { exact: true })).toBeVisible();
    const type = await api<TicketType>(page, "GET", `/api/v1/ticket-types/${typeId}`);
    expect(type.fieldIds).toContain("field-due-date");
    await capture(page, "lead-type", width);
    await page.goto(`/types/${typeId}/scheme?space=${space.id}`);
    await page.getByRole("button", { name: "Завести свою схему", exact: true }).click();
    await expect(page.getByRole("button", { name: "Добавить статус", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Добавить статус", exact: true }).click();
    await page.getByLabel("Статус", { exact: true }).fill("Creation Done");
    await page.getByLabel("Категория", { exact: true }).selectOption("in_progress");
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.getByText("Сохранено", { exact: true })).toBeVisible();
    const scheme = await api<StatusScheme>(page, "GET", `/api/v1/ticket-types/${typeId}/scheme?spaceId=${space.id}`);
    expect(scheme.statuses.some((s) => s.name === "Creation Done")).toBe(true);
    await capture(page, "lead-workflow", width);
    const issue = await api<Ticket>(page, "POST", "/api/v1/tickets", {
      spaceId: space.id,
      typeId,
      title: `ST10 preserved ${width}`,
    });
    await api(page, "PATCH", `/api/v1/tickets/${issue.key}`, {
      version: issue.version,
      values: { due_date: "2027-01-20" },
    });
    expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).values.due_date).toBe("2027-01-20");
    await page.goto(`/tickets/${issue.key}`);
    await openWorkflow(page);
    await page.getByLabel("Перевести в", { exact: true }).selectOption({ label: "Creation Done" });
    await page.locator(".ticket-workflow").getByRole("button", { name: "Перевести", exact: true }).click();
    await expect
      .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).statusId)
      .toBe(scheme.statuses.find((s) => s.name === "Creation Done")!.id);
    await capture(page, "custom-status-ticket", width);
    await openWorkflow(page);
    await page.getByLabel("Перевести в", { exact: true }).selectOption({ label: "Backlog" });
    await page.locator(".ticket-workflow").getByRole("button", { name: "Перевести", exact: true }).click();
    await expect
      .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`)).statusId)
      .toBe(scheme.statuses.find((s) => s.name === "Backlog")!.id);
    const implementation = await api<Ticket>(page, "POST", "/api/v1/tickets", {
      spaceId: space.id,
      typeId,
      title: `ST10 implementation ${width}`,
    });
    await api(page, "POST", `/api/v1/tickets/${implementation.key}/transition`, {
      version: implementation.version,
      statusId: scheme.statuses.find((s) => s.name === "In Progress")!.id,
    });
    await page.goto(`/boards?mode=spaces&space=${space.id}#create-board`);
    const form = page.locator("#create-board");
    await form.getByLabel("Название доски", { exact: true }).fill(`ST10 board ${width}`);
    await form.getByLabel("Владелец", { exact: true }).selectOption(space.id);
    await form.getByLabel("Фильтр TQL", { exact: true }).fill(`type = "${type.name}"`);
    await form.getByRole("button", { name: "Создать доску", exact: true }).click();
    await expect(page).toHaveURL(/\/boards\/[^?]+$/);
    const boardId = new URL(page.url()).pathname.split("/").at(-1)!;
    await api(page, "PUT", `/api/v1/boards/${boardId}/zones`, {
      zones: [
        { id: "root", name: "Process", parentId: null, statuses: [] },
        { id: "execution", name: "Execution", parentId: "root", statuses: [] },
        { id: "implementation", name: "Implementation", parentId: "execution", statuses: ["In Progress"] },
        { id: "creation-done", name: "Creation Done", parentId: "execution", statuses: ["Creation Done"] },
      ],
    });
    await page.goto(`/boards/${boardId}?detail=3`);
    await expect(page.locator(".board-card").filter({ hasText: issue.key }).first()).toBeVisible();
    await expect(page.getByText("Не сопоставлено", { exact: true }).first()).toBeVisible();
    await capture(page, "unmapped", width);
    await page.getByRole("button", { name: "Настроить", exact: true }).first().click();
    await page.getByRole("tab", { name: "Зоны", exact: true }).click();
    await expect(page.getByText("Статусы без колонки", { exact: true })).toBeVisible();
    await page.locator(".board-zone-preview > summary").click();
    await expect(page.locator(".board-zone-preview")).toContainText("0 из 2 загруженных карточек");
    await page.getByRole("button", { name: "Выше: Creation Done", exact: true }).click();
    await expect(page.locator(".board-zone-preview")).toContainText("1 из 2 загруженных карточек");
    await expect(page.locator(".board-zone-preview")).toContainText("Это не оценка всей доски");
    await expect(page.locator(".board-zone-preview li").last()).toContainText("Не сопоставлено · 1");
    expect((await readBoard(page, boardId)).zones.map((z) => z.name)).toEqual([
      "Process",
      "Execution",
      "Implementation",
      "Creation Done",
    ]);
    await capture(page, "draft-preview", width);

    await expect(page.locator(".board-settings__zone-summary strong")).toHaveText([
      "Process",
      "Execution",
      "Creation Done",
      "Implementation",
    ]);
    await page.getByRole("button", { name: "Сохранить зоны", exact: true }).click();
    await expect
      .poll(async () => (await readBoard(page, boardId)).zones.map((z) => z.name))
      .toEqual(["Process", "Execution", "Creation Done", "Implementation"]);
    await capture(page, "l3-order", width);
    // An unsaved edit must be explicitly discarded and must never mutate stored settings or tickets.
    await page.getByRole("tab", { name: "Основное", exact: true }).click();
    await page.getByLabel("Название доски", { exact: true }).fill(`Discard me ${width}`);
    await page.getByRole("button", { name: "Закрыть", exact: true }).last().click();
    await page.getByRole("button", { name: "Отказаться от изменений", exact: true }).click();
    expect((await readBoard(page, boardId)).name).toBe(`ST10 board ${width}`);
    await page.getByRole("button", { name: "Настроить", exact: true }).first().click();
    await page.getByRole("tab", { name: "Шаблон", exact: true }).click();
    await page.getByLabel("Название шаблона", { exact: true }).fill(`ST10 snapshot ${width}`);
    await page.getByRole("button", { name: "Сохранить доску как шаблон", exact: true }).click();
    await expect(page.getByText("Шаблон сохранён.", { exact: true })).toBeVisible();
    const original = await readBoard(page, boardId);
    const ticketBefore = await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`);
    const ticketsBefore = await api<{ items: { key: string }[] }>(page, "GET", `/api/v1/tickets?spaceId=${space.id}`);
    await page.goto("/boards");
    const copy = page.locator(".board-template-create");
    await copy.getByLabel("Шаблоны пространства", { exact: true }).selectOption(space.id);
    await copy.getByLabel("Шаблон", { exact: true }).selectOption({ label: `ST10 snapshot ${width} · v1` });
    await copy.getByLabel("Название", { exact: true }).fill(`ST10 copy ${width}`);
    await copy.getByRole("button", { name: "Создать доску", exact: true }).click();
    await expect(page).toHaveURL(/\/boards\/[^?]+$/);
    const copyId = new URL(page.url()).pathname.split("/").at(-1)!;
    expect(copyId).not.toBe(boardId);
    const copied = await readBoard(page, copyId);
    expect(copied.query).toBe(original.query);
    expect(copied.zones.map((z) => ({ name: z.name, statuses: z.statuses }))).toEqual(
      original.zones.map((z) => ({ name: z.name, statuses: z.statuses })),
    );
    expect(await readBoard(page, boardId)).toEqual(original);
    expect(await api(page, "GET", `/api/v1/tickets/${issue.key}`)).toEqual(ticketBefore);
    expect(ticketsBefore.items.map((t) => t.key)).toEqual(expect.arrayContaining([issue.key, implementation.key]));
    const ticketsAfter = await api<{ items: { key: string }[] }>(page, "GET", `/api/v1/tickets?spaceId=${space.id}`);
    expect(ticketsAfter.items.map((t) => t.key).sort()).toEqual(ticketsBefore.items.map((t) => t.key).sort());
    expect(await api(page, "GET", "/api/v1/spaces")).toEqual(rightsBefore);
    await expect(page.locator(".board-card").filter({ hasText: issue.key }).first()).toBeVisible();
    await capture(page, "copied", width);
    // Returning saved settings is an explicit manual edit; there is no version-history rollback control.
    await page.goto(`/boards/${boardId}`);
    await page.getByRole("button", { name: "Настроить", exact: true }).first().click();
    await page.getByRole("tab", { name: "Основное", exact: true }).click();
    await page.getByLabel("Название доски", { exact: true }).fill(`Temporary saved ${width}`);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect.poll(async () => (await readBoard(page, boardId)).name).toBe(`Temporary saved ${width}`);
    await page.getByLabel("Название доски", { exact: true }).fill(original.name);
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect.poll(async () => (await readBoard(page, boardId)).name).toBe(original.name);
    expect(await api(page, "GET", `/api/v1/tickets/${issue.key}`)).toEqual(ticketBefore);
    expect(await api(page, "GET", "/api/v1/spaces")).toEqual(rightsBefore);
    await page.goto(`/types/${typeId}/scheme?space=${space.id}`);
    await page.getByRole("button", { name: "Вернуть схему по умолчанию", exact: true }).click();
    await expect(page.getByRole("button", { name: "Завести свою схему", exact: true })).toBeVisible();
    const resetTicket = await api<Ticket>(page, "GET", `/api/v1/tickets/${issue.key}`);
    expect(resetTicket.key).toBe(ticketBefore.key);
    expect(resetTicket.title).toBe(ticketBefore.title);
    expect(resetTicket.values).toEqual(ticketBefore.values);
    const resetScheme = await api<StatusScheme>(
      page,
      "GET",
      `/api/v1/ticket-types/${typeId}/scheme?spaceId=${space.id}`,
    );
    expect(resetScheme.inherited).toBe(true);
    expect(resetTicket.statusId).toBe(resetScheme.statuses.find((s) => s.name === "Backlog")!.id);
    await capture(page, "workflow-default-return", width);
    expect(errors).toEqual([]);
    mkdirSync(resolve("evidence"), { recursive: true });
    writeFileSync(
      resolve("evidence", `aos-st10-${width}.json`),
      JSON.stringify(
        {
          width,
          lead: me.user,
          fieldCreation: fieldDenied.status(),
          typeId,
          schemeScope: scheme.spaceId,
          boardId,
          copyId,
          ticket: issue.key,
          rightsUnchanged: true,
          ticketUnchanged: true,
          errors,
        },
        null,
        2,
      ),
    );
  });

test("ST10 administrator creates a new catalog field; lead boundary is separate", async ({ page, context }) => {
  await context.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
  );
  await login(page, "admin");
  await page.goto("/fields");
  await page.getByLabel("Название", { exact: true }).fill("ST10 platform");
  await page.getByLabel("Вид", { exact: true }).selectOption("list");
  await page.getByLabel("Значения списка", { exact: true }).fill("Linux\nMobile");
  await page.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(page.getByRole("heading", { name: "ST10 platform", exact: true })).toBeVisible();
  const fields = await api<{ items: { name: string; kind: string; options: { label: string }[] }[] }>(
    page,
    "GET",
    "/api/v1/fields",
  );
  expect(fields.items.find((f) => f.name === "ST10 platform")).toMatchObject({
    kind: "list",
    options: [{ label: "Linux" }, { label: "Mobile" }],
  });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 950 });
    await capture(page, "admin-new-field", width);
  }
});
