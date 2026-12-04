import { resolve } from "node:path";
import Database from "better-sqlite3";
import { expect, test, type Page } from "@playwright/test";
import {
  CARD_DENSITIES,
  type Board,
  type BoardView,
  type Me,
  type Space,
  type StatusScheme,
  type Ticket,
} from "@yourtask/contracts";

const day = 86_400_000;
const production = "space-production";
const core = "space-core";

async function signIn(page: Page, login: "admin" | "anna") {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill(login);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (login === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
  const me = (await (await page.request.get("/api/v1/me")).json()) as Me;
  return async function api<T>(method: string, url: string, data?: object, status = 200) {
    const response = await page.request.fetch(url, {
      method,
      ...(data ? { data, headers: { "x-yourtask-csrf": me.csrfToken } } : {}),
    });
    expect(response.status(), await response.text()).toBe(status);
    return (await response.json()) as T;
  };
}

function seedStatusEntry(ticket: Ticket, days: number, statusId = ticket.statusId) {
  // Set the clock fixture on the freshly created synthetic ticket only. Real transitions below use the API.
  const path = resolve(process.env.YOURTASK_E2E_DATA_DIR ?? "test-results/e2e-data", "yourtask.db");
  const db = new Database(path, { fileMustExist: true, timeout: 5000 });
  try {
    const write = db
      .prepare("UPDATE tickets SET status_changed_at = ?, status_id = ? WHERE id = ? AND key = ? AND is_test = 1")
      .run(Date.now() - days * day, statusId, ticket.id, ticket.key);
    expect(write.changes).toBe(1);
  } finally {
    db.close();
  }
}

test("NX-06 applies each space threshold to the board and TQL and resets age only on a status change", async ({
  page,
  browser,
  baseURL,
}, info) => {
  const api = await signIn(page, "admin");
  await test.step("Set both thresholds for one space from its settings", async () => {
    await page.goto("/spaces/production?tab=settings");
    const settings = page.getByRole("region", { name: "Старение карточек" });
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("checkbox", { name: "Старение обычных статусов" })).not.toBeChecked();
    await expect(settings.getByRole("checkbox", { name: "Старение статусов ожидания" })).not.toBeChecked();
    await settings.getByRole("checkbox", { name: "Старение обычных статусов" }).check();
    await expect(settings.getByRole("spinbutton", { name: "Обычные статусы, дней" })).toHaveValue("");
    await settings.getByRole("spinbutton", { name: "Обычные статусы, дней" }).fill("2");
    await settings.getByRole("checkbox", { name: "Старение статусов ожидания" }).check();
    await settings.getByRole("spinbutton", { name: "Статусы ожидания, дней" }).fill("7");
    await settings.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect
      .poll(() => api<Space>("GET", "/api/v1/spaces/production"))
      .toMatchObject({
        agingDays: 2,
        waitingAgingDays: 7,
      });
    await page.reload();
    await expect(settings.getByRole("spinbutton", { name: "Обычные статусы, дней" })).toHaveValue("2");
    await expect(settings.getByRole("spinbutton", { name: "Статусы ожидания, дней" })).toHaveValue("7");
    expect(await api<Space>("GET", "/api/v1/spaces/core")).toMatchObject({
      agingDays: null,
      waitingAgingDays: null,
    });
  });
  const create = (title: string, spaceId = production, typeId = "type-task") =>
    api<Ticket>("POST", "/api/v1/tickets", { title, spaceId, typeId }, 201);
  const old = await create("NX-06 · Давняя задача");
  const recent = await create("NX-06 · Свежая задача");
  const other = await create("NX-06 · Другое пространство", core);
  const waiting = await create("NX-06 · Ожидание ниже порога", production, "type-story");
  const waitingOld = await create("NX-06 · Долгое ожидание", production, "type-story");
  const hidden = await create("NX-06 · Закрытая задача", "space-direction");
  await api("PATCH", "/api/v1/spaces/space-direction", { agingDays: 2 });
  const story = await api<StatusScheme>("GET", "/api/v1/ticket-types/type-story/scheme?spaceId=space-production");
  const buffer = story.statuses.find(({ waiting }) => waiting);
  expect(buffer).toBeDefined();
  seedStatusEntry(old, 3);
  seedStatusEntry(recent, 1);
  seedStatusEntry(other, 3);
  seedStatusEntry(hidden, 3);
  seedStatusEntry(waiting, 3, buffer?.id);
  seedStatusEntry(waitingOld, 8, buffer?.id);

  const board = await api<Board>(
    "POST",
    "/api/v1/boards",
    {
      name: "NX-06 · Старение",
      query: `key in (${[old, recent, other, waiting, waitingOld, hidden].map(({ key }) => key).join(", ")})`,
      spaceId: null,
    },
    201,
  );
  const search = (tickets: Ticket[]) => `aged() and key in (${tickets.map(({ key }) => key).join(", ")})`;
  const selected = [old, recent, other, waiting, waitingOld, hidden];
  const agedOnBoard = async () =>
    (await api<BoardView>("GET", `/api/v1/boards/${board.id}`)).cards
      .filter(({ aged }) => aged)
      .map(({ key }) => key)
      .sort();
  const foundByTql = async () =>
    (await api<{ items: { key: string }[] }>("GET", "/api/v1/search?q=" + encodeURIComponent(search(selected)))).items
      .map(({ key }) => key)
      .sort();
  await test.step("Compare board and TQL, including waiting and space isolation", async () => {
    const expected = [old.key, waitingOld.key, hidden.key].sort();
    expect(await agedOnBoard()).toEqual(expected);
    expect(await foundByTql()).toEqual(expected);
    const context = await browser.newContext({ baseURL, locale: "ru-RU" });
    try {
      const member = await context.newPage();
      const asMember = await signIn(member, "anna");
      await asMember("PATCH", `/api/v1/spaces/${production}`, { agingDays: 1 }, 403);
      await member.goto("/spaces/production?tab=settings");
      await expect(member.getByRole("region", { name: "Старение карточек" })).toHaveCount(0);
      const found = await asMember<{ items: { key: string }[] }>(
        "GET",
        "/api/v1/search?q=" + encodeURIComponent(search(selected)),
      );
      expect(found.items.map(({ key }) => key)).not.toContain(hidden.key);
    } finally {
      await context.close();
    }
  });

  await test.step("Show readable aging in every density and matching search results", async () => {
    for (const density of CARD_DENSITIES) {
      await page.goto(`/boards/${board.id}?density=${density}`);
      const card = (ticket: Ticket) => page.getByRole("article", { name: `${ticket.key} ${ticket.title}` });
      await expect(card(old).getByText("Долго в статусе", { exact: true })).toBeVisible();
      await expect(card(waitingOld).getByText("Долго в статусе", { exact: true })).toBeVisible();
      for (const ticket of [recent, other, waiting]) {
        await expect(card(ticket)).toBeVisible();
        await expect(card(ticket).getByText("Долго в статусе", { exact: true })).toHaveCount(0);
      }
    }
    await page.screenshot({ path: info.outputPath("board-aging.png"), fullPage: true });
    await page.goto("/search?q=" + encodeURIComponent(search(selected)));
    await expect(page.getByRole("link", { name: `${old.key} ${old.title}` })).toBeVisible();
    await expect(page.getByRole("link", { name: `${waitingOld.key} ${waitingOld.title}` })).toBeVisible();
    await expect(page.getByRole("link", { name: `${waiting.key} ${waiting.title}` })).toHaveCount(0);
  });

  await test.step("Keep aging on edits and comments, reset on transition, allow excluding waiting", async () => {
    const current = await api<Ticket>("GET", `/api/v1/tickets/${old.key}`);
    const changed = await api<Ticket>("PATCH", `/api/v1/tickets/${old.key}`, {
      version: current.version,
      description: "Описание изменилось",
    });
    await api("POST", `/api/v1/tickets/${old.key}/comments`, { body: "Комментарий не меняет статус" }, 201);
    expect(await agedOnBoard()).toContain(old.key);
    expect(await foundByTql()).toContain(old.key);
    const scheme = await api<StatusScheme>("GET", "/api/v1/ticket-types/type-task/scheme?spaceId=space-production");
    await api("POST", `/api/v1/tickets/${old.key}/transition`, {
      version: changed.version,
      statusId: scheme.statuses.find(({ name }) => name === "Creation")?.id,
    });
    expect(await agedOnBoard()).not.toContain(old.key);
    expect(await foundByTql()).not.toContain(old.key);

    await page.goto("/spaces/production?tab=settings");
    const settings = page.getByRole("region", { name: "Старение карточек" });
    await settings.getByRole("checkbox", { name: "Старение статусов ожидания" }).uncheck();
    await settings.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect
      .poll(() => api<Space>("GET", "/api/v1/spaces/production"))
      .toMatchObject({
        agingDays: 2,
        waitingAgingDays: null,
      });
    expect(await agedOnBoard()).toEqual([hidden.key]);
    expect(await foundByTql()).toEqual([hidden.key]);
  });
});
