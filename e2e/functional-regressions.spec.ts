import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
async function login(p: Page, user = "admin") {
  await p.goto("/login");
  await p.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await p.getByLabel("Логин / Login").fill(user);
  await p.getByLabel("Пароль / Password").fill("yourspace");
  await button(p, "Войти / Sign in").click();
  if (user === "admin") {
    await p.getByLabel("Код / Code").fill("123456");
    await button(p, "Подтвердить / Verify").click();
  }
  if (user === "vera") await expect(p.getByRole("heading", { name: /Нет доступных пространств/ })).toBeVisible();
  else await expect(p.locator(".app-shell")).toBeVisible();
}
async function post(p: Page, path: string, data: object) {
  const { csrfToken } = await (await p.request.get("/api/v1/me")).json();
  const response = await p.request.post("/api/v1/" + path, { data, headers: { "x-yourtask-csrf": csrfToken } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
test("a space admin delegates and revokes an ordinary profile without becoming global admin", async ({
  page,
  browser,
}) => {
  await login(page);
  const local = await browser.newPage({ baseURL: test.info().project.use.baseURL ?? "", locale: "ru-RU" });
  try {
    await login(local, "anna");
    const space = await post(page, "spaces", { name: "Студия " + randomUUID().slice(0, 8) });
    const people = (await (await page.request.get("/api/v1/people")).json()).items;
    const person = (name: string) =>
      people.find((u: { catalog?: { username: string } }) => u.catalog?.username === name);
    const anna = person("anna"),
      ben = person("ben");
    const grant = async (p: Page, id: string, profile: string) => {
      await p.getByLabel("Кто", { exact: true }).selectOption("person");
      await p.getByLabel("Кому именно", { exact: true }).selectOption(id);
      const profileSelect = p.getByLabel("Профиль", { exact: true });
      await profileSelect.selectOption(profile);
      await expect(profileSelect.locator('option[value="profile-superadmin"]')).toHaveCount(0);
      const response = p.waitForResponse((r) => r.url().endsWith("/access/grants") && r.request().method() === "POST");
      await button(p, "Выдать").click();
      expect((await response).status()).toBe(201);
    };
    await page.goto("/access");
    await page.getByRole("tab", { name: "Дополнительные назначения" }).click();
    await button(page, "Выдать права").click();
    await page.getByLabel("Область действия", { exact: true }).selectOption(space.id);
    await grant(page, anna.id, "profile-space-admin");
    await local.goto("/spaces/" + space.slug + "?tab=settings");
    await button(local, "Выдать права").click();
    await expect(local.getByRole("dialog")).toContainText(space.name);
    await grant(local, ben.id, "profile-member");
    await local.reload();
    const row = local.getByRole("row").filter({ hasText: ben.name });
    await expect(row).toBeVisible();
    await row.getByRole("button").click();
    await expect(row).toHaveCount(0);
    await local.reload();
    await expect(button(local, "Выдать права")).toBeVisible();
    await expect(row).toHaveCount(0);
    await local.goto("/spaces");
    await expect(local.getByRole("link", { name: space.name })).toBeVisible();
    await expect(button(local, "Создать пространство")).toHaveCount(0);
    await page
      .getByRole("row")
      .filter({ hasText: space.name })
      .filter({ hasText: anna.name })
      .getByRole("button")
      .click();
    await expect(page.getByRole("row").filter({ hasText: space.name })).toHaveCount(0);
    expect((await local.request.get("/api/v1/access/grants?spaceId=" + space.id)).status()).toBe(403);
  } finally {
    await local.close();
  }
});
test("a real unassigned user has an empty workspace while an administrator keeps their own access", async ({
  page,
  browser,
  baseURL,
}) => {
  await login(page);
  const member = await browser.newPage({ baseURL, locale: "ru-RU" });
  try {
    await login(member, "vera");
    await expect(member.getByRole("heading", { name: /Нет доступных пространств/ })).toBeVisible();
    await expect(member.getByRole("link", { name: "Права", exact: true })).toHaveCount(0);
    await expect(button(member, "Создать пространство")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Права", exact: true })).toBeVisible();
    await page.goto("/access/profiles/profile-member");
    await expect(page.getByRole("heading", { name: "Участник", exact: true })).toBeVisible();
    await expect(button(page, "Смотреть как эта роль")).toHaveCount(0);
    await expect(button(page, "Сохранить")).toBeDisabled();
    await expect(button(page, "Копировать")).toBeDisabled();
    await page.goto("/access");
    await expect(page.getByRole("tab", { name: "Роли и иерархия" })).toBeVisible();
    await expect(member.getByRole("heading", { name: /Нет доступных пространств/ })).toBeVisible();
  } finally {
    await member.close();
  }
});

async function openBoard(page: Page, query = "") {
  await login(page);
  const board = await post(page, "boards", {
    name: "Аудит " + randomUUID().slice(0, 8),
    spaceId: "space-production",
    query,
  });
  await page.goto("/boards/" + board.id);
  return board.id;
}
test("absence dates survive board creation and a fresh ticket read", async ({ page }) => {
  const id = await openBoard(page);
  await button(page, "Создать в «Бэклог»").click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Название", { exact: true }).fill("Отпуск");
  await d.getByRole("combobox", { name: "Тип", exact: true }).click();
  await page.getByRole("listbox", { name: "Тип" }).getByRole("option", { name: "Отсутствие", exact: true }).click();
  await d.getByLabel("Первый день отсутствия").fill("2030-07-10");
  await d.getByLabel("Последний день отсутствия").fill("2030-07-09");
  const submit = d.getByRole("button", { name: "Создать", exact: true });
  await d.getByRole("checkbox", { name: /Создать в начальном статусе/ }).check();
  await expect(submit).toBeDisabled();
  await d.getByLabel("Последний день отсутствия").fill("2030-07-12");
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/boards/" + id + "/tickets"),
  );
  await submit.click();
  const result = await created;
  expect(result.status(), await result.text()).toBe(201);
  const { ticket } = await result.json();
  const fresh = await page.request.get("/api/v1/tickets/" + ticket.key);
  expect(await fresh.json()).toMatchObject({ startDate: "2030-07-10", endDate: "2030-07-12" });
});
test("zone confirmation and delete retry belong to separate actions", async ({ page }) => {
  const id = await openBoard(page);
  await button(page, "Настроить").click();
  await page.getByRole("tab", { name: "Зоны", exact: true }).click();
  await button(page, "Сохранить зоны").click();
  const saved = page.getByRole("dialog").getByText("Сохранено", { exact: true });
  await expect(saved).toBeVisible();
  await page.getByRole("tab", { name: "Основное" }).click();
  await expect(saved).toBeHidden();
  let fail = true;
  await page.route("**/api/v1/boards/" + id, (r) => {
    if (fail && r.request().method() === "DELETE") {
      fail = false;
      return r.fulfill({ status: 503, json: { code: "unavailable", detail: "Тестовый сбой" } });
    }
    return r.continue();
  });
  await page.getByText("Удаление доски", { exact: true }).click();
  await button(page, "Удалить доску").click();
  await button(page, "Подтвердить удаление").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(saved).toBeHidden();
  await button(page, "Повторить удаление").click();
  await expect(page).toHaveURL(/\/boards$/);
  expect((await page.request.get("/api/v1/boards/" + id)).status()).toBe(404);
});
test("scheme editor locks until server confirms and persists changes", async ({ page }) => {
  await login(page);
  await page.goto("/types/type-task/scheme");
  const field = page.getByLabel("Статус", { exact: true }).first();
  const original = await field.inputValue();
  await field.fill("Версия А");
  let resume!: () => void;
  const gate = new Promise<void>((r) => {
    resume = r;
  });
  await page.route("**/scheme*", async (r) => {
    if (r.request().method() === "PUT") await gate;
    await r.continue();
  });
  const pending = page.waitForRequest((r) => r.method() === "PUT");
  await button(page, "Сохранить").click();
  await pending;
  try {
    await expect(field).toBeDisabled();
  } finally {
    resume();
  }
  await expect(field).toBeEnabled();
  await page.reload();
  await expect(field).toHaveValue("Версия А");
  await field.fill(original);
  await button(page, "Сохранить").click();
  await expect(field).toBeEnabled();
});

test("third-level shared stages split by type and merge again after reload", async ({ page }) => {
  const id = await openBoard(page, "type = Story");
  const total = page.locator(".board-zone-columns__total");
  const stage = page.locator('[data-column-stage="Test"]');
  const columns = page.locator(".board-head .board-zone__title > strong");
  const openTest = async () => {
    await button(page, "Настроить").click();
    await page.getByRole("tab", { name: "Зоны", exact: true }).click();
    await page
      .locator(".board-settings__zone-summary")
      .filter({ has: page.getByText("Тест", { exact: true }) })
      .click();
  };
  const save = async () => {
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().endsWith("/boards/" + id + "/zones"),
    );
    await button(page, "Сохранить зоны").click();
    expect((await saved).ok()).toBeTruthy();
    await page.reload();
  };
  await expect(page.locator(".board-cell")).toHaveCount(15);
  await openTest();
  await expect(total).toContainText("15");
  await button(page, "Разделить по типам: Test").press("Enter");
  await expect(button(page, "Объединить колонки: Test")).toBeFocused();
  await expect(total).toContainText("17");
  const rows = page.locator(".board-status-order label span");
  await expect(rows).toHaveCount(3);
  const names = await rows.allTextContents();
  await button(page, "Статус ниже: " + names[0]).click();
  const expected = [names[1]!, names[0]!, names[2]!];
  await expect(rows).toHaveText(expected);
  await save();
  await expect(page.locator(".board-cell")).toHaveCount(17);
  await expect(columns.filter({ hasText: /^Test · / })).toHaveText(expected);
  await page.setViewportSize({ width: 320, height: 800 });
  await openTest();
  await expect(rows).toHaveText(expected);
  await expect(stage).toHaveCount(1);
  expect(await rows.evaluateAll((els) => els.every((el) => el.getBoundingClientRect().width > 60))).toBe(true);
  await stage.click();
  await expect(total).toContainText("15");
  await save();
  await expect(page.locator(".board-cell")).toHaveCount(15);
  await expect(columns.filter({ hasText: /^Test · / })).toHaveCount(0);
});

test("third-level columns can be reordered inside a zone and survive reload", async ({ page }) => {
  // A filtered board containing only absences must still offer the space's task statuses.
  const id = await openBoard(page, "type = Absence");
  const absence = await post(page, "tickets", {
    title: "Тестовое отсутствие",
    typeId: "type-absence",
    spaceId: "space-production",
    startDate: "2030-07-14",
    endDate: "2030-07-15",
  });
  await page.reload();
  await expect(page.locator(`[data-board-key="${absence.key}"]`)).toBeVisible();
  await expect(page.locator(".board-zone--unmapped")).toHaveCount(1);
  const catalogRequests: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (
      url.pathname.startsWith("/api/v1/ticket-types/") &&
      (url.pathname.endsWith("/scheme") || url.pathname.endsWith("/status-names"))
    )
      catalogRequests.push(url.pathname + url.search);
  });
  const openZone = async () => {
    await button(page, "Настроить").click();
    await page.getByRole("tab", { name: "Зоны", exact: true }).click();
    await page.locator(".board-settings__zone-summary").filter({ hasText: "Производство" }).click();
    await expect(page.getByText("Загрузка статусов…", { exact: true })).toHaveCount(0);
    await expect.poll(() => catalogRequests.length).toBe(1);
    expect(catalogRequests.pop()).toBe("/api/v1/ticket-types/schemes/status-names?spaceId=space-production");
  };
  await openZone();
  await expect(page.locator(".board-zone-columns__total")).toContainText("15 + «Не сопоставлено»");
  const order = page.locator(".board-status-order");
  const names = order.locator("label span");
  const before = await names.allTextContents();
  expect(before).toContain("Implementation");
  expect(before).toContain("Creation Done");
  const after = before.filter((item) => item !== "Creation Done");
  after.splice(after.indexOf("Implementation"), 0, "Creation Done");
  await button(page, "Перетащить статус: Creation Done").dragTo(
    order.locator("li").filter({ has: page.getByText("Implementation", { exact: true }) }),
  );
  await expect(names).toHaveText(after);
  await button(page, "Статус ниже: Creation Done").click();
  await button(page, "Статус выше: Creation Done").click();
  await expect(names).toHaveText(after);
  const saving = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().endsWith("/boards/" + id + "/zones"),
  );
  await button(page, "Сохранить зоны").click();
  const response = await saving;
  expect(response.ok()).toBeTruthy();
  await page.reload();
  await openZone();
  await expect(names).toHaveText(after);
  if (process.env.AOS_REVIEW_DIR) {
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await order.scrollIntoViewIfNeeded();
      expect(await order.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: process.env.AOS_REVIEW_DIR + "/task-zone-order-" + width + ".png",
        animations: "disabled",
      });
    }
  }
});
