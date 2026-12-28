import { openTicketRelations } from "../../tree-ticket-ui";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { HistoryEntry, Ticket, TicketTree } from "@yourtask/contracts";

const spaceId = "space-production";
const treePath = "/spaces/production/tree";
const titles = (page: Page) => page.getByRole("list", { name: "Дерево тикетов" }).locator(".tree-row__title");

async function enter(page: Page) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.getByRole("heading", { name: "Начать работу", exact: true })).toBeVisible();
  const me = await page.request.get("/api/v1/me");
  expect(me.ok()).toBe(true);
  const { csrfToken } = (await me.json()) as { csrfToken: string };
  return async function api<T>(method: "GET" | "POST", path: string, data?: object): Promise<T> {
    const response = await page.request.fetch(path, {
      method,
      ...(data ? { data, headers: { "x-yourtask-csrf": csrfToken } } : {}),
    });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
    return response.json();
  };
}

function fixture(api: Awaited<ReturnType<typeof enter>>) {
  return (title: string, type = "task", parentKey?: string) =>
    api<Ticket>("POST", "/api/v1/tickets", { spaceId, typeId: `type-${type}`, title, parentKey });
}

function mutation(page: Page, path: string, method = "POST") {
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === path && response.request().method() === method,
  );
}

async function screenshot(page: Page, info: TestInfo, file: string) {
  const path = info.outputPath(`${file}.png`);
  await page.screenshot({ path, fullPage: true, animations: "disabled" });
  await info.attach(file, { path, contentType: "image/png" });
}

test("YT-09 · 1 и 3. Шесть уровней дерева и запрет цикла", async ({ page }, info) => {
  const create = fixture(await enter(page));
  const chain: Ticket[] = [];

  await test.step("1. Создать шесть уровней и раскрыть ветку", async () => {
    for (let depth = 1; depth <= 6; depth++) {
      chain.push(await create(`YT-09 · Уровень ${depth}`, "task", chain.at(-1)?.key));
    }
    await page.goto(`${treePath}?root=${chain[0]!.key}`);
    await expect(titles(page)).toHaveText(chain.map(({ title }) => title));
    const placements = await page
      .locator(".tree-row[draggable=true]")
      .evaluateAll((rows) =>
        rows.map((row) => row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingInlineStart)),
      );
    expect(placements).toHaveLength(6);
    expect(placements.every((position, index) => !index || position > placements[index - 1]!)).toBe(true);
    await screenshot(page, info, "01-six-levels");
  });

  await test.step("3. Попытаться назначить последний узел родителем корня", async () => {
    const root = chain[0]!;
    await page.goto(`/tickets/${root.key}`);
    await openTicketRelations(page);
    await page.getByLabel("Ключ тикета").fill(chain[5]!.key);
    const rejected = mutation(page, `/api/v1/tickets/${root.key}/parents`);
    await page.getByRole("button", { name: "Связать", exact: true }).click();
    const response = await rejected;
    expect(response.status()).toBe(422);
    expect(await response.json()).toMatchObject({ code: "hierarchy_cycle" });
    const error = page.getByText("Так получится цикл: тикет не может стать своим же предком.");
    await expect(error).toBeVisible();
    await error.scrollIntoViewIfNeeded();
    await screenshot(page, info, "03-cycle-refused");
    await page.goto(`${treePath}?root=${root.key}`);
    await expect(titles(page)).toHaveText(chain.map(({ title }) => title));
  });
});

test("YT-09 · 2, 4, 5 и 6. Общая стори, обёртка, родитель корня и охват", async ({ page }, info) => {
  const api = await enter(page);
  const create = fixture(api);
  const epic = await create("YT-09 · Боевая система", "epic");
  const stories = [];
  for (const title of ["Удар", "Блок", "Уклон"]) {
    stories.push(await create(`YT-09 · ${title}`, "story", epic.key));
  }
  const story = stories[0]!;
  const historyPath = `/api/v1/tickets/${story.key}/history`;
  const prior = (await api<{ items: HistoryEntry[] }>("GET", historyPath)).items;
  const wrapperTitle = "YT-09 · Ближний бой";
  const renamed = "YT-09 · Удар с разбега";

  await test.step("4. Одним действием обернуть три стори и сохранить их историю", async () => {
    await page.goto(`${treePath}?root=${epic.key}`);
    for (const { key } of stories) await page.getByRole("checkbox", { name: `Выбрать ${key}` }).check();
    await page.getByLabel("Обернуть в родителя").fill(wrapperTitle);
    const wrapped = mutation(page, "/api/v1/tickets/wrap");
    await page.getByRole("button", { name: "Обернуть", exact: true }).click();
    expect((await wrapped).status()).toBe(201);
    await expect(titles(page)).toHaveText([epic.title, wrapperTitle, ...stories.map(({ title }) => title)]);
    const after = (await api<{ items: HistoryEntry[] }>("GET", historyPath)).items;
    expect(after).toEqual(expect.arrayContaining(prior));
    expect(after.filter((entry) => entry.field === "parents").length).toBeGreaterThan(
      prior.filter((entry) => entry.field === "parents").length,
    );
    await screenshot(page, info, "04-three-stories-wrapped");
    await page.goto(`/tickets/${story.key}`);
    await openTicketRelations(page);
    await page.getByRole("tab", { name: "Действия" }).click();
    await expect(page.locator(".history-list").getByText(new RegExp(wrapperTitle)).first()).toBeVisible();
    await page.locator(".history-list").scrollIntoViewIfNeeded();
    await screenshot(page, info, "04-history");
  });

  await test.step("2. Показать одну стори под двумя родителями и один раз переименовать её", async () => {
    const other = await create("YT-09 · Интерфейс боя", "epic");
    await page.getByLabel("Ключ тикета").fill(other.key);
    const linked = mutation(page, `/api/v1/tickets/${story.key}/parents`);
    await page.getByRole("button", { name: "Связать", exact: true }).click();
    expect((await linked).status()).toBe(200);
    await page.goto(treePath);
    const links = page
      .getByRole("list", { name: "Дерево тикетов" })
      .getByRole("link", { name: story.key, exact: true });
    const row = (key: string) =>
      page.locator(".tree-row").filter({ has: page.getByRole("link", { name: key, exact: true }) });
    await expect(links).toHaveCount(2);
    await expect(page.getByText("тот же тикет", { exact: true }).first()).toBeVisible();
    const secondParentRow = row(other.key);
    await expect(secondParentRow.locator("..").getByRole("link", { name: story.key, exact: true })).toBeVisible();
    await links.first().click();
    await expect(page.getByRole("heading", { level: 1, name: story.title })).toBeVisible();
    await page.locator(".ticket-title").getByRole("button", { name: "Изменить" }).click();
    await page.locator(".ticket-header").getByLabel("Название", { exact: true }).fill(renamed);
    const updated = mutation(page, `/api/v1/tickets/${story.key}`, "PATCH");
    await page.locator(".ticket-header").getByRole("button", { name: "Сохранить", exact: true }).click();
    expect((await updated).status()).toBe(200);
    await page.goto(treePath);
    await expect(row(story.key).locator(".tree-row__title")).toHaveText([renamed, renamed]);
    await screenshot(page, info, "02-shared-story-renamed");
  });

  await test.step("5. Создать цель выше корневого эпика", async () => {
    await page.goto(`/tickets/${epic.key}`);
    await openTicketRelations(page);
    const firstGoal = "YT-09 · Цель «Альфа»";
    await page.getByRole("button", { name: "+ родитель", exact: true }).click();
    const form = page.getByRole("form", { name: /^Родительская карточка для .+/ });
    await form.getByRole("combobox", { name: "Тип", exact: true }).click();
    await form.getByRole("option", { name: "Цель", exact: true }).click();
    const newParent = mutation(page, "/api/v1/tickets");
    await form.getByRole("textbox", { name: "Название", exact: true }).fill(firstGoal);
    await form.getByRole("textbox", { name: "Название", exact: true }).press("Enter");
    const response = await newParent;
    expect(response.status()).toBe(201);
    const { key } = (await response.json()) as Ticket;
    await expect(page.locator(".relation-list").getByText(firstGoal, { exact: true })).toBeVisible();
    await page.goto(`${treePath}?root=${key}`);
    await expect(titles(page)).toHaveText([
      firstGoal,
      epic.title,
      wrapperTitle,
      renamed,
      ...stories.slice(1).map(({ title }) => title),
    ]);
    await screenshot(page, info, "05-root-has-parent");
  });

  await test.step("6. Добавить другую цель и проверить охват 2 у общей стори", async () => {
    const goal = await create("YT-09 · Цель «Плейтест»", "goal");
    await page.goto(`/tickets/${story.key}`);
    await openTicketRelations(page);
    await page.getByLabel("Ключ тикета").fill(goal.key);
    const linked = mutation(page, `/api/v1/tickets/${story.key}/parents`);
    await page.getByRole("button", { name: "Связать", exact: true }).click();
    expect((await linked).status()).toBe(200);
    await expect(page.getByText("охват: 2", { exact: true })).toBeVisible();
    await screenshot(page, info, "06-coverage-two-goals");
  });
});

test("YT-09 · 7. Ветка из 50 тикетов переезжает одной операцией", async ({ page }, info) => {
  const api = await enter(page);
  const create = fixture(api);
  await test.step("Подготовить одну ветку из 50 тикетов", async () => {
    const root = await create("YT-09 · Ветка из 50 тикетов");
    const branch = [root];
    for (let index = 1; index < 50; index++) {
      branch.push(await create(`YT-09 · Узел ${index + 1}`, "task", branch[Math.floor((index - 1) / 3)]!.key));
    }
    const target = await create("YT-09 · Новый родитель ветки", "epic");

    await test.step("Выбрать корень ветки и выполнить один перенос", async () => {
      await page.goto(treePath);
      await page.getByRole("checkbox", { name: `Выбрать ${root.key}` }).check();
      await page.getByLabel("Перенести под").fill(target.key);
      const posts: string[] = [];
      const movePath = "/api/v1/tickets/move";
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === movePath)
          posts.push(request.postData() ?? "");
      });
      const response = mutation(page, movePath);
      const start = performance.now();
      await page.getByRole("button", { name: "Перенести", exact: true }).click();
      expect((await response).status()).toBe(200);
      const elapsedMs = Math.round(performance.now() - start);
      const tree = await api<TicketTree>("GET", `/api/v1/tree?rootKey=${target.key}`);
      expect(tree.children[target.id]).toEqual([root.id]);
      expect(
        new Set(
          Object.values(tree.nodes)
            .filter((node) => node.available)
            .map((node) => node.key),
        ),
      ).toEqual(new Set([target.key, ...branch.map(({ key }) => key)]));
      expect(posts.map((body) => JSON.parse(body))).toEqual([
        { keys: [root.key], fromParentKey: null, toParentKey: target.key },
      ]);
      await info.attach("07-single-move", {
        body: `1 POST /api/v1/tickets/move; 50 узлов сохранены; ${elapsedMs} мс от нажатия до ответа.`,
        contentType: "text/plain",
      });
      await page.goto(`${treePath}?root=${target.key}`);
      await expect(titles(page)).toHaveCount(51);
      await screenshot(page, info, "07-moved-branch");
    });
  });
});
