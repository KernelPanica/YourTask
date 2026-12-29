import { expect, test, type Page } from "@playwright/test";
import type { Space, StatusScheme, Ticket, TicketField, TicketType } from "@yourtask/contracts";
import { mkdirSync } from "node:fs";

async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const r = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
  return r.status() === 204 ? (undefined as T) : await r.json();
}
interface Layout {
  groups: { id: string; name: string; fieldKeys: string[]; collapsed: boolean }[];
  inherited: boolean;
  version: number;
}

for (const width of [1366, 390])
  test(`6.2–6.5/6.16 card layout groups/counts/order/space/date/list/folded requirement at${width}`, async ({
    page,
  }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width, height: 950 });
    await page.goto("/login");
    await page.getByRole("link", { name: "Войти через YourSpace" }).click();
    await page.getByLabel("Логин / Login").fill("admin");
    await page.getByLabel("Пароль / Password").fill("yourspace");
    await page.getByRole("button", { name: "Войти / Sign in" }).click();
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
    await expect(page.locator(".app-shell")).toBeVisible();
    await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
    const spaces: Space[] = [];
    for (const name of ["Layout override", "Layout inherited"])
      spaces.push(await api(page, "POST", "/api/v1/spaces", { name: `${name} ${width}` }));
    const fields: TicketField[] = [];
    for (const field of [
      { name: "Layout text", key: `layout_text_${width}`, kind: "text" },
      { name: "Layout date", key: `layout_date_${width}`, kind: "date" },
      { name: "Layout list", key: `layout_list_${width}`, kind: "list", options: ["First choice", "Second choice"] },
      { name: "Folded required text", key: `layout_required_${width}`, kind: "text" },
    ])
      fields.push(await api(page, "POST", "/api/v1/fields", field));
    const type = await api<TicketType>(page, "POST", "/api/v1/ticket-types", {
      name: `Layout proof ${width}`,
      color: "#556677",
      icon: "flag",
      fieldIds: fields.map((f) => f.id),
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
          requirements: [{ kind: "field", fieldKey: fields[3]!.key }],
          responsibleRoles: [],
          freezeRequirements: false,
        },
        {
          name: "Done",
          category: "done",
          waiting: false,
          outcomes: ["done", "cancelled"],
          requirements: [{ kind: "checklist_done" }],
          responsibleRoles: [],
          freezeRequirements: false,
        },
      ],
    });
    const path = `/api/v1/ticket-types/${type.id}/card-layout`;
    const base = [{ id: "base", name: "Base fields", fieldKeys: [fields[0]!.key, fields[1]!.key], collapsed: true }];
    await api(page, "PUT", path, { version: 0, groups: base });
    const cards: Ticket[] = [];
    for (const space of spaces) {
      let t = await api<Ticket>(page, "POST", "/api/v1/tickets", {
        spaceId: space.id,
        typeId: type.id,
        title: `Layout card ${space.name}`,
      });
      t = await api(page, "PATCH", `/api/v1/tickets/${t.key}`, {
        version: t.version,
        values: { [fields[0]!.key]: "Already populated" },
        priority: "high",
      });
      cards.push(t);
    }
    await page.goto(`/tickets/${cards[0]!.key}`);
    await expect(page.getByRole("heading", { name: cards[0]!.title, exact: true })).toBeVisible();
    const props = page.locator(".ticket-properties");
    await expect(props.locator(".ticket-workflow-step")).toHaveText("Далее по схеме — Review");
    await expect(page.locator(".ticket-outcome-pending")).toBeVisible();
    const more = props.locator(".ticket-more-properties");
    await expect(more.locator(":scope > summary")).toHaveText("Дополнительно · Поля типа: 4 · не заполнено: 3");
    const priority = props
      .locator(".ticket-property")
      .filter({ has: page.locator(".ticket-property__label", { hasText: /^Приоритет$/ }) });
    await expect(priority.locator("summary")).toContainText("высокий");
    await expect(priority.locator("summary")).toBeVisible();
    const editor = props
      .locator("details")
      .filter({ has: page.locator(":scope > summary", { hasText: /^Группы и порядок полей$/ }) })
      .first();
    await editor.locator(":scope > summary").click();
    await editor.getByRole("button", { name: "Добавить группу", exact: true }).click();
    const group = editor.locator("fieldset.plain-fieldset").nth(1);
    await group.getByLabel("Группа", { exact: true }).fill("Review fields");
    await group.getByRole("checkbox", { name: "Layout list", exact: true }).check();
    await group.getByRole("checkbox", { name: "Folded required text", exact: true }).check();
    await group.getByRole("button", { name: `Выше: ${fields[3]!.key}`, exact: true }).click();
    await group.getByRole("checkbox", { name: "Сворачивать по умолчанию", exact: true }).check();
    await group.getByRole("button", { name: "↑", exact: true }).click();
    await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect
      .poll(async () => (await api<Layout>(page, "GET", `${path}?spaceId=${spaces[0]!.id}`)).groups[0]?.name)
      .toBe("Review fields");
    const saved = await api<Layout>(page, "GET", `${path}?spaceId=${spaces[0]!.id}`);
    expect(saved).toMatchObject({
      inherited: false,
      groups: [{ name: "Review fields", fieldKeys: [fields[3]!.key, fields[2]!.key], collapsed: true }, base[0]],
    });
    expect(await api(page, "GET", `${path}?spaceId=${spaces[1]!.id}`)).toMatchObject({ inherited: true, groups: base });
    await editor.locator(":scope > summary").click();
    await more.locator(":scope > summary").click();
    const groups = more.locator(".ticket-type-fields > details");
    await expect(groups.locator(":scope > summary")).toHaveText([
      "Review fields · 2 · не заполнено: 2",
      "Base fields · 2 · не заполнено: 1",
    ]);
    const review = groups.nth(0),
      main = groups.nth(1);
    await expect(review).not.toHaveAttribute("open", "");
    await main.locator(":scope > summary").click();
    const date = main.locator(".ticket-property").filter({ hasText: "Layout date" });
    await date.locator("summary").click();
    await expect(date.getByLabel("Layout date", { exact: true })).toHaveAttribute("type", "date");
    await date.getByLabel("Layout date", { exact: true }).fill("2027-01-03");
    await review.locator(":scope > summary").click();
    const list = review.locator(".ticket-property").filter({ hasText: "Layout list" });
    await list.locator("summary").click();
    await list.getByRole("combobox", { name: "Layout list", exact: true }).selectOption({ label: "Second choice" });
    await props.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect
      .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${cards[0]!.key}`)).values[fields[1]!.key])
      .toBe("2027-01-03");
    expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${cards[0]!.key}`)).values[fields[2]!.key]).toBe(
      fields[2]!.options[1]!.id,
    );
    await page.reload();
    await expect(more.locator(":scope > summary")).toHaveText("Дополнительно · Поля типа: 4 · не заполнено: 1");
    await more.locator(":scope > summary").click();
    await expect(groups.locator(":scope > summary")).toHaveText([
      "Review fields · 2 · не заполнено: 1",
      "Base fields · 2 · не заполнено: 0",
    ]);
    await expect(review).not.toHaveAttribute("open", "");
    const groupOutput = process.env.AOS_REVIEW_DIR ?? "/tmp/aos-card-layout-review";
    mkdirSync(groupOutput, { recursive: true });
    await page.screenshot({ path: `${groupOutput}/task-card-group-counts-${width}.png`, fullPage: true });
    await more.locator(":scope > summary").click();
    await page.locator(".ticket-status-control > summary").click();
    const workflow = page.locator(".ticket-workflow");
    await workflow.getByLabel("Перевести в").selectOption({ label: "Review" });
    await expect(workflow.getByLabel("Folded required text", { exact: true })).toBeVisible();
    await expect(more.getByLabel("Folded required text", { exact: true })).toHaveCount(0);
    await workflow.getByLabel("Folded required text", { exact: true }).fill("Required from folded group\nSecond line");
    const output = process.env.AOS_REVIEW_DIR ?? "/tmp/aos-card-layout-review";
    mkdirSync(output, { recursive: true });
    await page.screenshot({ path: `${output}/task-card-folded-transition-${width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
    await expect
      .poll(async () => (await api<Ticket>(page, "GET", `/api/v1/tickets/${cards[0]!.key}`)).statusId)
      .toBe(scheme.statuses[1]!.id);
    expect((await api<Ticket>(page, "GET", `/api/v1/tickets/${cards[0]!.key}`)).values[fields[3]!.key]).toBe(
      "Required from folded group\nSecond line",
    );
    // A linked checklist item is resolved by completing its child, never by editing a checkbox.
    const parentPath = `/api/v1/tickets/${cards[0]!.key}`;
    const child = await api<Ticket>(page, "POST", "/api/v1/tickets", {
      typeId: type.id,
      spaceId: spaces[0]!.id,
      parentKey: cards[0]!.key,
      title: "Проверить сборку",
    });
    const parent = await api<Ticket>(page, "GET", parentPath);
    await api(page, "PATCH", parentPath, {
      version: parent.version,
      checklist: [{ text: "Проверить сборку", done: false, childKey: child.key }],
    });
    await page.reload();
    await expect(props.locator(".ticket-workflow-step")).toHaveText("Далее по схеме — Done");
    const tryDone = async () => {
      await page.locator(".ticket-status-control > summary").click();
      await workflow.getByLabel("Перевести в").selectOption({ label: "Done" });
    };
    await tryDone();
    await expect(workflow.getByRole("link", { name: "Открыть " + child.key })).toHaveAttribute(
      "href",
      "/tickets/" + child.key,
    );
    await expect(workflow.getByRole("checkbox", { name: "Проверить сборку" })).toHaveCount(0);
    const refusal = page.waitForResponse(
      (response) => response.url().endsWith(parentPath + "/transition") && response.request().method() === "POST",
    );
    await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
    expect((await refusal).status()).toBe(422);
    await expect(workflow.getByRole("alert")).toContainText("Завершите дочерние карточки");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await workflow.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${output}/task-card-child-${width}.png` });
    await api(page, "POST", `/api/v1/tickets/${child.key}/transition`, {
      version: child.version,
      statusId: scheme.statuses[2]!.id,
      outcome: "done",
    });
    await page.reload();
    await tryDone();
    await expect(workflow.getByText(/Завершите дочерние карточки/)).toHaveCount(0);
    await workflow.getByRole("button", { name: "Перевести", exact: true }).click();
    await expect(props.locator(".ticket-workflow-step")).toHaveText("Работа завершена");
    await expect(page.locator(".ticket-header__meta")).toContainText("Исход:");
    await expect(page.locator(".ticket-outcome-pending")).toHaveCount(0);
    await page.goto(`/tickets/${cards[1]!.key}`);
    await more.locator(":scope > summary").click();
    await expect(groups.locator(":scope > summary")).toHaveText([
      "Base fields · 2 · не заполнено: 1",
      "Другие поля · 2 · не заполнено: 2",
    ]);
    const story = await api<Ticket>(page, "POST", "/api/v1/tickets", {
      spaceId: spaces[0]!.id,
      typeId: "type-story",
      title: `Visible QA ${width}`,
    });
    await page.goto(`/tickets/${story.key}`);
    await expect(
      page.locator(".rework-panel").getByRole("heading", { name: "Баги из теста", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".rework-panel")).toContainText("Багов из теста пока нет.");
    await expect(
      page.locator(".ticket-properties-grid > form summary").filter({ hasText: "Владелец фичи" }),
    ).toBeVisible();
    await expect(page.locator(".rework-panel")).not.toContainText("Владелец фичи");
    await expect(priority.locator("summary")).toBeVisible();
    await page.screenshot({ path: `${output}/task-card-priority-qa-${width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
