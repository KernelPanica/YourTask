import { restoreLocale, useLocale } from "./tree-ticket-ui";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import type { Board, Ticket, TicketType, StatusScheme, TicketField } from "@yourtask/contracts";
async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const response = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBeTruthy();
  return response.status() === 204 ? (undefined as T) : await response.json();
}
async function position(page: Page) {
  return page.evaluate(() => {
    const area = document.querySelector<HTMLElement>(".board-scroll")!;
    const active = document.activeElement as HTMLElement;
    return {
      left: area.scrollLeft,
      top: area.scrollTop,
      page: document.scrollingElement!.scrollTop,
      focus: active.closest("[data-board-key]")?.getAttribute("data-board-key"),
      part: active.dataset.boardTicketLink,
    };
  });
}
async function loginAdmin(page: Page) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
}
test.afterEach(async ({ page }) => restoreLocale(page));
for (const width of [1366, 390])
  test(`ticket return preserves filter, both axes and focus; English keyboard modes at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width, height: 900 });
    await loginAdmin(page);
    await useLocale(page, "en");
    const field = await api<TicketField>(page, "POST", "/api/v1/fields", {
      name: `Return evidence ${width}`,
      kind: "text",
    });
    const type = await api<TicketType>(page, "POST", "/api/v1/ticket-types", {
      name: `Return navigation ${width}`,
      color: "#556677",
      icon: "flag",
      fieldIds: [field.id],
    });
    const names = [...Array.from({ length: 10 }, (_, i) => `Queue ${i}`), "Review", "Done"];
    const scheme = await api<StatusScheme>(page, "PUT", `/api/v1/ticket-types/${type.id}/scheme`, {
      spaceId: null,
      strictOrder: false,
      statuses: names.map((name, index) => ({
        name,
        category: index === 11 ? "done" : index === 0 ? "queue" : "in_progress",
        waiting: false,
        outcomes: index === 11 ? ["done", "cancelled"] : [],
        requirements: index === 10 ? [{ kind: "field", fieldKey: field.key }] : [],
        responsibleRoles: [],
        freezeRequirements: false,
      })),
    });
    const issues: Ticket[] = [];
    for (let i = 0; i < 18; i++) {
      let item = await api<Ticket>(page, "POST", "/api/v1/tickets", {
        typeId: type.id,
        spaceId: "space-production",
        title: `Return proof ${width} ${i}`,
      });
      item = await api<Ticket>(page, "POST", `/api/v1/tickets/${item.key}/transition`, {
        version: item.version,
        statusId: scheme.statuses[8]!.id,
      });
      issues.push(item);
    }
    const target = issues[12]!;
    const board = await api<Board>(page, "POST", "/api/v1/boards", {
      name: `Return board ${width}`,
      spaceId: "space-production",
      query: `type = "${type.name}"`,
    });
    await api(page, "PUT", `/api/v1/boards/${board.id}/zones`, {
      zones: names.map((name, index) => ({ id: `zone-${index}`, name, parentId: null, statuses: [name] })),
    });
    const boardUrl = `/boards/${board.id}?q=${encodeURIComponent("priority = normal")}&density=compact&detail=1`;
    await page.goto(boardUrl);
    const card = page.locator(`[data-board-key="${target.key}"]`);
    const title = card.locator('[data-board-ticket-link="title"]');
    await title.scrollIntoViewIfNeeded();
    await title.focus();
    let before = await position(page);
    let focusTarget = title;
    expect(before.left).toBeGreaterThan(100);
    // Both axes now belong to the board. The document should stay put behind the pinned header.
    expect(before.top).toBeGreaterThan(100);
    expect(before.page).toBe(0);
    const expectedUrl = page.url();
    const assertRestored = async () => {
      await expect(page).toHaveURL(expectedUrl);
      await expect(page.locator(".board-scroll")).toBeVisible();
      await expect
        .poll(async () => {
          const p = await position(page);
          return Math.abs(p.left - before.left) + Math.abs(p.top - before.top) + Math.abs(p.page - before.page);
        })
        .toBeLessThan(3);
      await expect(focusTarget).toBeFocused();
    };
    // Compact drawer: keyboard open/close preserves the still-mounted board.
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Ticket", exact: true });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Open full page", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await assertRestored();
    // Expanded full page: explicit Back and browser Back both preserve the snapshot.
    await page.keyboard.press("Enter");
    const layout = page.getByRole("group", { name: "Ticket layout" });
    const fullPage = layout.getByRole("button", { name: "Open full page", exact: true });
    const assertFullPage = async () => {
      await expect(fullPage).toHaveAttribute("aria-pressed", "true");
      await expect(drawer).toHaveCount(0);
    };
    await fullPage.click();
    await assertFullPage();
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await assertRestored();
    // The layout is remembered for both the title and the key link.
    await page.keyboard.press("Enter");
    await assertFullPage();
    await page.goBack();
    await assertRestored();
    // Key-link origin survives a real full-page reload as well.
    const keyLink = card.locator('[data-board-ticket-link="key"]');
    await keyLink.focus();
    before = await position(page);
    focusTarget = keyLink;
    await page.keyboard.press("Enter");
    await assertFullPage();
    await page.reload();
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await assertRestored();
    const proofDirectory = resolve("../engineering/output/aos-acceptance");
    mkdirSync(proofDirectory, { recursive: true });
    await page.screenshot({ path: resolve(proofDirectory, `task-return-en-${width}.png`) });
    // Related transition: fill missing multiline evidence and submit using keyboard only.
    await page.keyboard.press("Enter");
    await layout.getByRole("button", { name: "Open on the side" }).click();
    await expect(drawer).toBeVisible();
    const summary = drawer.locator(".ticket-status-control > summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    const select = drawer.getByLabel("Move to", { exact: true });
    await select.focus();
    await page.keyboard.press("r");
    await expect(select).toHaveValue(scheme.statuses[10]!.id);
    await page.keyboard.press("Tab");
    const evidence = drawer.getByRole("textbox", { name: field.name, exact: true });
    await expect(evidence).toBeFocused();
    await page.keyboard.type("Keyboard evidence");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Second line");
    await page.keyboard.press("Tab");
    const move = drawer.getByRole("button", { name: "Move", exact: true });
    await expect(move).toBeFocused();
    const responses: number[] = [];
    page.on("response", (response) => {
      if (response.url().endsWith(`/api/v1/tickets/${target.key}/transition`)) responses.push(response.status());
    });
    const original = await api<Ticket>(page, "GET", `/api/v1/tickets/${target.key}`);
    await api(page, "PATCH", `/api/v1/tickets/${target.key}`, {
      version: original.version,
      tags: ["concurrent-navigation-proof"],
    });
    await page.keyboard.press("Enter");
    await expect(drawer.getByText(/^While you were editing/)).toBeVisible();
    await expect(evidence).toHaveValue("Keyboard evidence\nSecond line");
    expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${target.key}`)).statusId).toBe(original.statusId);
    await drawer.getByRole("button", { name: "Use current version", exact: true }).focus();
    await page.keyboard.press("Enter");
    // Let the drawer close before the board receives the new column for this card.
    let resumeBoard!: () => void;
    const release = new Promise<void>((resolve) => (resumeBoard = resolve));
    await page.route(`**/api/v1/boards/${board.id}?*`, async (route) => {
      await release;
      await route.continue();
    });
    await move.focus();
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${target.key}`)).statusId)
      .toBe(scheme.statuses[10]!.id);
    expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${target.key}`)).values[field.key]).toBe(
      "Keyboard evidence\nSecond line",
    );
    // The API read can observe the committed row before Chromium receives the transition's HTTP response.
    await expect.poll(() => [...responses]).toEqual([409, 200]);
    try {
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await assertRestored();
    } finally {
      resumeBoard();
    }
    await expect(page.locator('.board-cell[aria-label="Review"]').locator(card)).toHaveCount(1);
    await assertRestored();
    expect(responses).toEqual([409, 200]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const proofPath = test.info().outputPath("restored-board-position.json");
    writeFileSync(
      proofPath,
      JSON.stringify(
        { width, url: expectedUrl, before, after: await position(page), transitionResponses: responses },
        null,
        2,
      ),
    );
    await test.info().attach("restored-board-position", { path: proofPath, contentType: "application/json" });
  });

// The standard story has a description already. The five other Discovery Done
// checks must be actionable together from the board, including on a phone.
for (const width of [1366, 390])
  test(`ST-17 five Discovery requirements in two choices, one save and one return at ${width}px`, async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/login");
    await page.getByRole("link", { name: "Войти через YourSpace" }).click();
    await page.getByLabel("Логин / Login").fill("anna");
    await page.getByLabel("Пароль / Password").fill("yourspace");
    await page.getByRole("button", { name: "Войти / Sign in" }).click();
    await expect(page.locator(".app-shell")).toBeVisible();
    await useLocale(page, "ru");
    const me = await api<{ user: { id: string } }>(page, "GET", "/api/v1/me");
    const admin = await browser.newPage();
    await loginAdmin(admin);
    const { id: spaceId } = await api<{ id: string }>(admin, "POST", "/api/v1/spaces", {
      name: "Проверка Discovery " + width,
    });
    await api(admin, "POST", "/api/v1/access/grants", {
      subject: { kind: "person", id: me.user.id },
      place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
      profileId: "profile-team-pm",
    });
    const team = await api<{ id: string }>(admin, "POST", "/api/v1/feature-teams", {
      name: "Контроль " + width,
      key: "DISC" + width,
      pmId: me.user.id,
      memberIds: [me.user.id],
    });
    const goal = await api<Ticket>(admin, "POST", "/api/v1/tickets", {
      typeId: "type-goal",
      spaceId,
      title: `Доступность · ${width}`,
    });
    const story = await api<Ticket>(admin, "POST", "/api/v1/tickets", {
      typeId: "type-story",
      parentKey: goal.key,
      spaceId,
      title: `Проверка прототипа · ${width}`,
      description: "Сделать управление доступным с клавиатуры.",
    });
    const path = `/api/v1/tickets/${story.key}`;
    const prepared = await api<Ticket>(admin, "PATCH", path, {
      version: story.version,
      people: { assigneeIds: [me.user.id] },
      values: { team: team.id, due_date: "2030-07-01" },
    });
    const current = await api<Ticket>(admin, "POST", path + "/transition", {
      statusId: "status-story-discovery",
      version: prepared.version,
    });
    const board = await api<Board>(admin, "POST", "/api/v1/boards", {
      name: `Проверка готовности · ${width}`,
      spaceId,
      query: `key = ${story.key}`,
    });
    await api(admin, "PUT", `/api/v1/boards/${board.id}/zones`, {
      zones: ["Backlog", "Discovery", "Discovery Done"].map((name, i) => ({
        id: "zone-" + i,
        name,
        parentId: null,
        statuses: [name],
      })),
    });
    await admin.close();
    await page.goto(`/boards/${board.id}?q=${encodeURIComponent("priority = normal")}&density=compact&detail=1`);
    const url = page.url();
    const card = page.locator(`[data-board-key="${story.key}"]`);
    const title = card.locator('[data-board-ticket-link="title"]');
    await title.focus();
    const before = await position(page);
    const writes: string[] = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.pathname.startsWith(path) && r.method() !== "GET") writes.push(r.method() + " " + url.pathname);
    });
    await title.press("Enter");
    const drawer = page.getByRole("dialog").filter({ has: page.locator(".ticket-header") });
    await drawer.locator(".ticket-status-control > summary").click();
    await drawer.getByLabel("Перевести в", { exact: true }).selectOption({ label: "Discovery Done" });
    const workflow = drawer.locator(".ticket-workflow");
    const values = {
      feature_goal: "Доступное управление\nБез мыши",
      specification: "https://example.test/ux",
      technical_specification: "https://example.test/keys",
      work_scope: "Экран и сочетания клавиш",
    };
    const criterion = "Запуск с клавиатуры";
    const inputs = [
      ["Цель фичи", values.feature_goal],
      ["Ссылка на ТЗ", values.specification],
      ["Ссылка на ТДД", values.technical_specification],
      ["Состав работ", values.work_scope],
      ["Критерий готовности", criterion],
    ] as const;
    for (const [label] of inputs) await expect(workflow.getByLabel(label, { exact: true })).toBeVisible();
    await expect(workflow.getByRole("textbox")).toHaveCount(5);
    await expect(workflow).toContainText("ПМ");
    const dir = resolve(process.env.AOS_REVIEW_DIR ?? "../engineering/output/aos-acceptance");
    mkdirSync(dir, { recursive: true });
    await expect(workflow).toContainText("0 из 5");
    await expect(workflow.locator(".ticket-requirement")).toHaveCount(0);
    await workflow.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    expect(await workflow.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: resolve(dir, `task-discovery-${width}.png`), animations: "disabled" });
    for (const [label, value] of inputs) await workflow.getByLabel(label, { exact: true }).fill(value);
    await expect(workflow).toContainText("5 из 5");
    expect(writes).toEqual([]);
    const done = page.waitForResponse((r) => r.url().endsWith(path + "/transition") && r.request().method() === "POST");
    await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
    expect((await done).status()).toBe(200);
    await expect(drawer.locator(".ticket-status-control > summary")).toContainText("Discovery Done");
    const saved = await api<Ticket>(page, "GET", path);
    expect(saved).toMatchObject({
      key: story.key,
      statusId: "status-story-discovery-done",
      values,
      checklist: [{ text: criterion }],
    });
    expect(saved.version).toBeGreaterThan(current.version);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(page).toHaveURL(url);
    await expect(card).toHaveCount(1);
    await expect(title).toBeFocused();
    expect(writes).toEqual(["POST " + path + "/transition"]);
    const after = await position(page);
    expect(after.top).toBe(before.top);
    expect(after.page).toBe(before.page);
    await test.info().attach("discovery-interactions", {
      body: JSON.stringify({ width, choices: 2, inputs: inputs.length, writes, before, after }),
      contentType: "application/json",
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
