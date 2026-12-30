import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

/**
 * YT-16, «что показать команде»: рабочий поток из 16 задач Жаб — создание доски и карточек →
 * перенос по зонам с выбором статуса → отказ бага с причиной → детализация шапки → завершение.
 * Анна держит ту же доску открытой: перенос админа появляется у неё без перезагрузки, её детализация — своя.
 */
async function signIn(page: Page, login: string, otp?: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill(login);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (otp) {
    await page.getByLabel("Код / Code").fill(otp);
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
}

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const me = await (await fetch("/api/v1/me")).json();
      const response = await fetch(path, {
        method,
        headers: { "content-type": "application/json", "x-yourtask-csrf": me.csrfToken },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : null;
    },
    { method, path, body },
  );
}

async function asUser(browser: Browser, login: string, baseURL: string | undefined) {
  const context = await browser.newContext({
    baseURL: baseURL ?? "",
    locale: "ru-RU",
    viewport: { width: 2200, height: 2400 },
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
  await signIn(page, login);
  return page;
}

const cardOf = (page: Page, title: string) => page.getByRole("article", { name: new RegExp(` ${title}$`) }).first();
const cellOf = (card: Locator, column: string) =>
  card.locator("xpath=ancestor::div[contains(@class,'board-row')]").getByRole("group", { name: column, exact: true });
const headers = (page: Page) => page.getByRole("columnheader");

// Высокое окно: и карточка, и колонка видны без прокрутки — иначе прокрутка между нажатием и движением
// мыши подменяет перетаскиваемую карточку (особенность HTML5 drag-and-drop в автотесте, не доски).
test.use({ viewport: { width: 2200, height: 2400 } });
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
});

test("board column titles, counts and create buttons align across mixed levels and waiting labels", async ({
  page,
}) => {
  await signIn(page, "admin", "123456");
  await api(page, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-story",
    title: "Проверка колонок",
  });
  const board = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
    name: "Доска с тремя уровнями",
    spaceId: "space-production",
    query: 'space = "production"',
  });
  await page.goto(`/boards/${board.id}?detail=3`);
  const columns = headers(page).filter({ has: page.locator(".board-column-create") });
  await expect(columns.getByText("To Do", { exact: true })).toBeVisible();
  await expect(columns.getByText("ожидание", { exact: true }).first()).toBeVisible();
  const checkAlignment = async () => {
    await page.evaluate(() => document.fonts.ready);
    for (const selector of [".board-zone__title > strong", ".board-zone__count", ".board-column-create"]) {
      const tops = await columns
        .locator(selector)
        .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top));
      expect(tops.length).toBeGreaterThan(2);
      expect(Math.max(...tops) - Math.min(...tops), selector).toBeLessThanOrEqual(1);
    }
  };
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await checkAlignment();
  }
  await columns.getByText("Implementation Done", { exact: true }).scrollIntoViewIfNeeded();
  await expect(headers(page).getByText("Производство", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(headers(page).getByText("Delivery", { exact: true })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Свернуть зону «Delivery»" }).click();
  await expect(columns.getByText("Delivery", { exact: true })).toBeVisible();
  await checkAlignment();
});

test("shared board filter controls stay aligned and usable on desktop and phone", async ({ page }) => {
  await signIn(page, "admin", "123456");
  const board = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
    name: "Подготовка релиза",
    spaceId: "space-production",
    query: 'space = "production"',
  });
  const path = `/api/v1/boards/${board.id}`;
  const other = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
    name: "Планирование",
    spaceId: "space-production",
    query: 'space = "production"',
  });
  const pinned = await api<{ id: string }>(page, "POST", path + "/shared-filters", {
    name: "Высокий приоритет",
    query: 'priority = "high"',
  });
  const otherFilters = `/api/v1/boards/${other.id}/shared-filters`;
  await api(page, "POST", otherFilters + "/" + pinned.id, {});
  await api(page, "POST", otherFilters, { name: "Ошибки", query: 'type = "bug"' });
  await api(page, "POST", path + "/hierarchy-views", {
    name: "Эпики и задачи",
    typeIds: ["type-epic", "type-task"],
    childDepth: 1,
  });
  await api(page, "POST", path + "/hierarchy-views", { name: "Дерево целей", typeIds: ["type-goal"], childDepth: -1 });
  await page.goto(`/boards/${board.id}`);
  await expect(page.getByRole("button", { name: "Высокий приоритет", exact: true })).toBeVisible();
  const catalog = page.getByRole("button", { name: "Общие фильтры", exact: true });
  const hierarchy = page.getByRole("button", { name: "Иерархия", exact: true });
  await page.evaluate(() => document.fonts.ready);
  const aligned = async (controls: Locator[]) => {
    const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
    expect(boxes.every(Boolean)).toBe(true);
    const bottoms = boxes.map((box) => box!.y + box!.height);
    expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThanOrEqual(1);
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await aligned([hierarchy, catalog]);
    const navigation = page.locator(".board-navigation");
    const startY = (await navigation.boundingBox())!.y;
    for (const trigger of [hierarchy, catalog]) {
      await trigger.click();
      const popup = page.getByRole("dialog");
      const optionName = trigger === catalog ? "Добавить на доску: Ошибки" : "Эпики и задачи";
      await expect(popup.getByRole("button", { name: optionName, exact: true })).toBeVisible();
      await expect(popup).toBeInViewport({ ratio: 1 });
      expect(await popup.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (process.env.YOURTASK_VIEW_SHOTS) {
        const name = trigger === catalog ? "filters" : "hierarchy";
        await page.screenshot({ path: `${process.env.YOURTASK_VIEW_SHOTS}/menu-${name}-${width}.png` });
      }
      expect((await navigation.boundingBox())!.y).toBe(startY);
      await page.keyboard.press("Escape");
      await expect(popup).toBeHidden();
      await expect(trigger).toBeFocused();
    }
  }
  await catalog.click();
  await page.getByRole("button", { name: "Изменить: Высокий приоритет" }).click();
  await page.getByRole("button", { name: "Удалить из справочника" }).click();
  await page.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(page.getByText("Сначала уберите фильтр с других досок.")).toBeVisible();
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(page.getByLabel("Название общего фильтра")).toHaveValue("Высокий приоритет");
  await page.keyboard.press("Escape");
  await catalog.click();
  await page.getByRole("button", { name: "Создать фильтр", exact: true }).click();
  const filters = page.getByRole("dialog", { name: "Новый общий фильтр", exact: true });
  await filters.getByRole("button", { name: "условие", exact: true }).click();
  const condition = filters.getByRole("group", { name: "Условие", exact: true });
  const field = condition.getByLabel("Поле", { exact: true });
  await field.selectOption("priority");
  const operator = condition.getByLabel("Оператор", { exact: true });
  const value = condition.getByLabel("Значение", { exact: true });
  const save = condition.getByRole("button", { name: /Сохранить/ });
  const cancel = condition.getByRole("button", { name: "Отмена", exact: true });
  await aligned([field, operator, value, save, cancel]);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const control of [filters.getByLabel("Название общего фильтра"), field, operator, value, save, cancel]) {
      await expect(control).toBeVisible();
      const bounds = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        let left = 0;
        let right = window.innerWidth;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          const overflow = getComputedStyle(parent).overflowX;
          if (overflow !== "visible") {
            const box = parent.getBoundingClientRect();
            left = Math.max(left, box.left);
            right = Math.min(right, box.right);
          }
        }
        return { left: rect.left - left, right: right - rect.right };
      });
      expect(bounds.left).toBeGreaterThanOrEqual(-1);
      expect(bounds.right).toBeGreaterThanOrEqual(-1);
    }
    await aligned([save, cancel]);
  }
});

test("revealing empty columns keeps the dragged card under the pointer up to its right edge", async ({ page }) => {
  await signIn(page, "admin", "123456");
  const ticket = await api<{ key: string }>(page, "POST", "/api/v1/tickets", {
    spaceId: "space-production",
    typeId: "type-task",
    title: "Захват карточки за правый край",
  });
  const board = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
    name: "Пустые колонки при переносе",
    spaceId: "space-production",
    query: 'space = "production"',
  });
  const query = new URLSearchParams({ detail: "3", hideEmpty: "1", q: `key = ${ticket.key}` });
  await page.goto(`/boards/${board.id}?${query}`);
  const cells = page.locator(".board-cell");
  const card = cardOf(page, "Захват карточки за правый край");
  await expect(cells).toHaveCount(1);
  await expect(card).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const before = (await card.boundingBox())!;
  const x = before.x + before.width - 40;
  await page.mouse.move(x, before.y + 16);
  await page.mouse.down();
  await page.mouse.move(x, before.y + 30, { steps: 6 });
  await expect(cells.nth(1)).toBeAttached();
  const during = (await card.boundingBox())!;
  expect(Math.abs(during.x - before.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(during.width - before.width)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(cells).toHaveCount(1);
  await expect(card).toBeVisible();
});

test("board filter presets fill the draft and select the intended tickets after save", async ({ page }) => {
  await signIn(page, "admin", "123456");
  const { items: people } = await api<{ items: { id: string; catalog?: { username?: string } }[] }>(
    page,
    "GET",
    "/api/v1/people",
  );
  const watcher = people.find((person) => person.catalog?.username === "anna")!;
  const team = await api<{ id: string }>(page, "POST", "/api/v1/feature-teams", {
    name: "Команда проверки шаблонов",
    key: "PresetTeam",
    pmId: watcher.id,
  });
  const make = async (title: string, spaceId: string, options: { team?: boolean; watched?: boolean } = {}) => {
    const ticket = await api<{ key: string; version: number }>(page, "POST", "/api/v1/tickets", {
      spaceId,
      typeId: "type-task",
      title,
    });
    if (options.team || options.watched) {
      await api(page, "PATCH", `/api/v1/tickets/${ticket.key}`, {
        version: ticket.version,
        ...(options.team ? { values: { team: team.id } } : {}),
        ...(options.watched ? { people: { watcherIds: [watcher.id] } } : {}),
      });
    }
  };
  await make("Часть фичекоманды в Производстве", "space-production", { team: true });
  await make("Тикет без команды в Производстве", "space-production", { watched: true });
  await make("Часть фичекоманды в Core", "space-core", { team: true, watched: true });

  await page.goto("/boards");
  const query = page.getByLabel("Фильтр TQL", { exact: true });
  const createForm = page.locator("form").filter({ has: query });
  await createForm.getByLabel("Название доски").fill("Проверка TQL-шаблонов");
  await createForm.getByLabel("Владелец").selectOption("space-production");
  await createForm.getByLabel("Шаблон фильтра").selectOption({ label: "Тикеты фичекоманд в пространстве" });
  await expect(query).toHaveValue('space = "production"');
  await createForm.getByRole("button", { name: "Подставить в фильтр" }).click();
  await expect(query).toHaveValue(/space\s*=\s*"?production"? and team is not empty/);
  await createForm.getByRole("button", { name: "Создать доску", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Проверка TQL-шаблонов", exact: true })).toBeVisible();
  await expect(cardOf(page, "Часть фичекоманды в Производстве")).toBeVisible();
  await expect(cardOf(page, "Часть фичекоманды в Core")).toHaveCount(0);
  await expect(cardOf(page, "Тикет без команды в Производстве")).toHaveCount(0);

  await page.getByRole("button", { name: "Настроить", exact: true }).click();
  const settings = page.getByRole("region", { name: "Настроить" });
  await settings.getByText("Фильтр карточек", { exact: true }).click();
  await settings.getByLabel("Шаблон фильтра").selectOption({ label: "Тикеты пространства" });
  await settings.getByRole("button", { name: "Подставить в фильтр" }).click();
  await expect(query).toHaveValue(/^space\s*=\s*"?production"?$/);
  await expect(settings.getByLabel("Пространство фильтра")).toHaveCount(0);
  await settings.getByLabel("Шаблон фильтра").selectOption({ label: "Тикеты одной фичекоманды" });
  await settings.getByLabel("Фичекоманда").selectOption(team.id);
  await settings.getByRole("button", { name: "Подставить в фильтр" }).click();
  await expect(query).toHaveValue(`space = "production" and team = ${JSON.stringify(team.id)}`);
  await settings.getByLabel("Шаблон фильтра").selectOption({ label: "Мои незавершённые тикеты" });
  await settings.getByRole("button", { name: "Подставить в фильтр" }).click();
  await expect(query).toHaveValue("assignee = me() and statusCategory != done");
  await settings.getByLabel("Шаблон фильтра").selectOption({ label: "Тикеты с выбранным наблюдателем" });
  await settings.getByLabel("Наблюдатель").selectOption(watcher.id);
  await settings.getByRole("button", { name: "Подставить в фильтр" }).click();
  await expect(query).toHaveValue(`space = "production" and watcher = ${JSON.stringify(watcher.id)}`);

  for (const [label, filter] of [
    ["Тикеты пространства без фичекоманды", "team is empty"],
    ["Незавершённые без исполнителя", "assignee is empty and statusCategory != done"],
    ["Просроченные незавершённые", "due < today() and statusCategory != done"],
  ]) {
    await settings.getByLabel("Шаблон фильтра").selectOption({ label });
    await settings.getByRole("button", { name: "Подставить в фильтр" }).click();
    await expect(query).toHaveValue(`space = "production" and ${filter}`);
  }
  await settings.getByLabel("Шаблон фильтра").selectOption({ label: "Тикеты команды, включая общие" });
  await settings.getByLabel("Фичекоманда").selectOption(team.id);
  await settings.getByRole("button", { name: "Подставить в фильтр" }).click();
  const teamValue = JSON.stringify(team.id);
  await expect(query).toHaveValue(`space = "production" and (team = ${teamValue} or involvedTeams = ${teamValue})`);

  await settings.getByLabel("Шаблон фильтра").selectOption({ label: "Тикеты под наблюдением ПМа" });
  const apply = settings.getByRole("button", { name: "Подставить в фильтр" });
  await expect(apply).toBeDisabled();
  await settings.getByLabel("ПМ фичекоманды").selectOption(watcher.id);
  await apply.click();
  await expect(query).toHaveValue(`space = "production" and watcher = ${JSON.stringify(watcher.id)}`);
  await expect(cardOf(page, "Часть фичекоманды в Производстве")).toBeVisible();
  await settings.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(cardOf(page, "Тикет без команды в Производстве")).toBeVisible();
  await expect(cardOf(page, "Часть фичекоманды в Производстве")).toHaveCount(0);
  await expect(cardOf(page, "Часть фичекоманды в Core")).toHaveCount(0);
});

test("a working flow of 16 Frogs tasks: create → move through zones → header detail → finish; another person sees it live", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await signIn(page, "admin", "123456");

  // Подготовка: Жабы (Анна — участница), колодец ГД; эпики-родители для дорожек и 14 задач в работе.
  type Item = { id: string; key?: string | null; name: string; catalog?: { username?: string } };
  const people = (await api<{ items: Item[] }>(page, "GET", "/api/v1/people")).items;
  const anna = people.find((person) => person.catalog?.username === "anna") as Item;
  const teams = (await api<{ items: Item[] }>(page, "GET", "/api/v1/feature-teams")).items;
  const found = teams.find((item) => item.key === "Frogs" || item.name === "Жабы");
  const frogs = found
    ? await api<Item>(page, "PATCH", `/api/v1/feature-teams/${found.id}`, { key: "Frogs", memberIds: [anna.id] })
    : await api<Item>(page, "POST", "/api/v1/feature-teams", { name: "Жабы", key: "Frogs", memberIds: [anna.id] });
  type Type = { id: string; key: string };
  const types = (await api<{ items: Type[] }>(page, "GET", "/api/v1/ticket-types")).items;
  const type = (key: string) => (types.find((item) => item.key === key) as Type).id;
  type Ticket = { key: string; version: number };
  const due = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const make = async (title: string, kind: string, parentKey?: string) => {
    const created = await api<Ticket>(page, "POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId: type(kind),
      title,
      ...(parentKey ? { parentKey } : {}),
    });
    return api<Ticket>(page, "PATCH", `/api/v1/tickets/${created.key}`, {
      version: created.version,
      values: { team: frogs.id, ...(kind === "story" || kind === "task" ? { due_date: due } : {}) },
      people: { assigneeIds: [anna.id], testerId: anna.id },
    });
  };
  const combat = await make("Боевая система e2e", "epic");
  const hud = await make("Интерфейс боя e2e", "epic");
  const titles = [
    "Комбо при переключении",
    "Баланс урона партии",
    "Агро врагов при смене героя",
    "Базовая атака ближнего боя",
    "Скрипт смены камеры",
    "Подсказки управления партией",
    "Индикатор активного героя",
    "HUD: портреты партии",
    "Иконки состояний героев",
    "Финализация HUD",
    "Звук смены героя",
    "Анимация уклонения",
  ];
  for (const [index, title] of titles.entries())
    await make(title, index % 4 === 3 ? "task" : "story", index < 6 ? combat.key : hud.key);
  await make("Камера дёргается при переключении", "bug", combat.key);

  // 1. Создание доски — фильтр TQL и дорожки по родителю; это фильтр, а не копия тикетов.
  await page.goto("/boards");
  const createForm = page.locator("form").filter({ has: page.getByLabel("Фильтр TQL", { exact: true }) });
  await createForm.getByLabel("Название доски").fill("Жабы — поток");
  await createForm.getByLabel("Фильтр TQL").fill("team = Frogs or involvedTeams = Frogs");
  await createForm.getByLabel("Владелец").selectOption({ label: "Производство" });
  await createForm.getByLabel("Дорожки:").selectOption("parent");
  await createForm.getByRole("button", { name: "Создать доску", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Жабы — поток", level: 1 })).toBeVisible();
  // This scenario drops into an entire zone, deliberately selecting the second detail level.
  const boardUrl = new URL(page.url());
  boardUrl.searchParams.set("detail", "2");
  await page.goto(boardUrl.href);

  // 2. Создание карточки прямо с доски: команда берётся из фильтра, карточка сразу на доске (всего 16 задач).
  const lane = page.getByRole("region", { name: /Боевая система e2e/ });
  await lane.getByRole("button", { name: /^Создать в «Бэклог · .*Боевая система e2e»$/ }).click();
  const createDialog = page.getByRole("dialog", { name: /Создать в «Бэклог/ });
  await createDialog.getByRole("combobox", { name: "Тип", exact: true }).click();
  await createDialog.getByRole("option", { name: "Стори", exact: true }).click();
  await createDialog.getByLabel("Название", { exact: true }).fill("Переключение персонажа в бою");
  await createDialog.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "создан на этой доске" })).toBeVisible();
  await expect(cardOf(page, "Переключение персонажа в бою")).toBeVisible();

  // Анна открывает ту же доску у себя.
  const annaPage = await asUser(browser, "anna", baseURL);
  await annaPage.goto(boardUrl.href);
  await expect(cardOf(annaPage, "Скрипт смены камеры")).toBeVisible();

  // 3. Перенос стори в «Производство»: выбор Creation или Implementation на месте броска.
  const camera = cardOf(page, "Скрипт смены камеры");
  await camera.dragTo(cellOf(camera, "Производство"));
  const chooser = page.getByRole("dialog", { name: "Какой статус в «Производство»?" });
  await expect(chooser.getByRole("button", { name: "Creation", exact: true })).toBeVisible();
  await expect(chooser.getByRole("button", { name: "Implementation", exact: true })).toBeVisible();
  await chooser.getByRole("button", { name: "Creation", exact: true }).click();
  await expect(cellOf(cardOf(page, "Скрипт смены камеры"), "Производство")).toContainText("Скрипт смены камеры");
  // …и у Анны без перезагрузки.
  await expect(cellOf(cardOf(annaPage, "Скрипт смены камеры"), "Производство")).toContainText("Скрипт смены камеры");

  // 4. Баг нельзя бросить в «Проработку»: причина объяснена, карточка на месте.
  const bug = cardOf(page, "Камера дёргается при переключении");
  await bug.dragTo(cellOf(bug, "Проработка"));
  await expect(page.getByRole("alert")).toContainText("«Баг» нельзя перенести в «Проработка»");
  await expect(cellOf(cardOf(page, "Камера дёргается при переключении"), "Бэклог")).toContainText("Камера дёргается");

  // 5. Детализация шапки: 3 — статусы; свернуть «Delivery» и развернуть обратно; 1 — только Discovery / Delivery / Done.
  await page.getByRole("button", { name: "Вид доски", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "3", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(headers(page).filter({ hasText: "Creation Done" })).toBeVisible();
  await page.getByRole("button", { name: "Свернуть зону «Delivery»" }).click();
  await expect(headers(page).filter({ hasText: "Производство" })).toHaveCount(0);
  await page.getByRole("button", { name: "Развернуть зону «Delivery»" }).click();
  await expect(headers(page).filter({ hasText: "Производство" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Вид доски", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "1", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(headers(page)).toHaveCount(3);
  // У Анны сохранилась детализация 2 из ссылки.
  await annaPage.reload();
  await expect(headers(annaPage).filter({ hasText: "Производство" })).toBeVisible();
  await page.getByRole("button", { name: "Вид доски", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "2", exact: true }).click();
  await page.keyboard.press("Escape");

  // 6. Дальше по потоку: Тест → Готово (завершение, единственный исход «выполнено» — без вопросов).
  const moving = cardOf(page, "Скрипт смены камеры");
  await moving.dragTo(cellOf(moving, "Тест"));
  await expect(cellOf(cardOf(page, "Скрипт смены камеры"), "Тест")).toContainText("Скрипт смены камеры");
  const testing = cardOf(page, "Скрипт смены камеры");
  const cameraKey = await testing.getByRole("link", { name: /^TASK-\d+$/ }).innerText();
  await api(annaPage, "POST", `/api/v1/tickets/${cameraKey}/comments`, { body: "Проверено тестировщиком." });
  await testing.dragTo(cellOf(testing, "Готово"));
  await expect(cellOf(cardOf(page, "Скрипт смены камеры"), "Готово")).toContainText("Выполнено");
  await expect(cellOf(cardOf(annaPage, "Скрипт смены камеры"), "Готово")).toContainText("Скрипт смены камеры");

  // 7. Новый пользователь — Анна — сразу видит «Мои задачи»: её тикеты в работе и в очереди, без завершённых.
  await annaPage.goto("/boards");
  await annaPage.getByRole("link", { name: "Мои задачи" }).first().click();
  await expect(annaPage.getByRole("heading", { name: "Мои задачи", level: 1 })).toBeVisible();
  await expect(cardOf(annaPage, "Баланс урона партии")).toBeVisible();
  await expect(cardOf(annaPage, "Скрипт смены камеры")).toHaveCount(0);
  await annaPage.context().close();
});
