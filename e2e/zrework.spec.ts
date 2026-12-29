import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import type { ReworkView, Ticket } from "@yourtask/contracts";

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const { csrfToken } = await (await fetch("/api/v1/me")).json();
      const response = await fetch(path, {
        method,
        headers: { "content-type": "application/json", "x-yourtask-csrf": csrfToken },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.json();
    },
    { method, path, body },
  );
}

async function signIn(page: Page, login: "admin" | "anna" | "ben" | "olga") {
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
  if (login !== "admin") {
    await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
    await page.reload();
  }
}

test("AOS-5230: a manual owner is retained without an assignee, then follows the sole assignee", async ({ page }) => {
  await signIn(page, "admin");
  const story = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    title: "Приёмка владельца фичи",
    typeId: "type-story",
    spaceId: "space-production",
  });
  const path = `/tickets/${story.key}`;
  const people = await api<{ items: { id: string; name: string; catalog?: { username: string } }[] }>(
    page,
    "GET",
    "/api/v1/people",
  );
  const owner = people.items.find((p) => p.catalog?.username === "ben")!;
  await page.goto(path);
  const form = page.locator(".ticket-properties-grid > form");
  const row = form.locator("summary").filter({ hasText: "Владелец фичи" });
  await row.click();
  await form.getByLabel("Владелец фичи", { exact: true }).selectOption(owner.id);
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === "/api/v1" + path,
  );
  await form.getByRole("button", { name: "Сохранить", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(row).toContainText(owner.name);
  await expect(page.getByRole("button", { name: "Назначить владельца" })).toHaveCount(0);
  expect((await api<ReworkView>(page, "GET", "/api/v1" + path + "/rework")).owner?.id).toBe(owner.id);

  const assignee = people.items.find((p) => p.catalog?.username === "anna")!;
  const picker = form.locator('[data-transition-editor="assignees"]');
  await picker.locator("summary").click();
  await picker.getByRole("checkbox", { name: assignee.name, exact: false }).check();
  await picker.locator("summary").click();
  const ownerDisplay = form.locator(".ticket-property").filter({ hasText: "Владелец фичи" });
  await expect(ownerDisplay).toContainText(assignee.name);
  await expect(row).toHaveCount(0);
  const reassigned = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === "/api/v1" + path,
  );
  await form.getByRole("button", { name: "Сохранить", exact: true }).click();
  const response = await reassigned;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON().people).toEqual({ assigneeIds: [assignee.id] });
  await page.reload();
  await expect(ownerDisplay).toContainText(assignee.name);
  expect((await api<ReworkView>(page, "GET", "/api/v1" + path + "/rework")).owner?.id).toBe(assignee.id);
});

test("YT-23: QA reports, owner decides in the bell, two reviewers reject two rounds and story reaches Done", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(180000);
  await signIn(page, "admin");
  const people = (await api<{ items: { id: string; catalog?: { username: string } }[] }>(page, "GET", "/api/v1/people"))
    .items;
  const person = (username: string) => people.find((item) => item.catalog?.username === username)!.id;
  const team = await api<{ id: string }>(page, "POST", "/api/v1/feature-teams", {
    name: "Жабы YT-23",
    key: "FrogsRework",
    memberIds: [person("anna"), person("ben"), person("olga")],
  });
  const story = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    title: "Смена героя в прыжке",
    typeId: "type-story",
    spaceId: "space-production",
  });
  const storyPath = `/tickets/${story.key}`;
  const active = await api<Ticket>(page, "PATCH", `/api/v1${storyPath}`, {
    version: story.version,
    reviewPolicy: "all",
    values: { team: team.id, due_date: "2030-12-18" },
    people: {
      assigneeIds: [person("ben")],
      reviewerIds: [person("anna"), person("olga")],
      customerId: person("admin"),
    },
  });
  await api(page, "POST", `/api/v1${storyPath}/transition`, { version: active.version, statusId: "status-story-test" });

  const qaContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  const coderContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  const secondContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  try {
    const qa = await qaContext.newPage();
    const coder = await coderContext.newPage();
    const second = await secondContext.newPage();
    await signIn(qa, "anna");
    await signIn(coder, "ben");
    await signIn(second, "olga");
    await qa.goto(storyPath);
    await qa.getByRole("button", { name: "Нашёл проблему" }).click();
    await qa.getByLabel("Кратко о проблеме").fill("Камера дёргается");
    await qa.getByLabel("Что произошло").fill("Заметный рывок в верхней точке прыжка.");
    await qa.getByRole("combobox", { name: "Критичность" }).selectOption({ label: "Критичный" });
    await qa.getByRole("button", { name: "Создать баг", exact: true }).click();
    await expect(qa.getByText("Приёмку блокируют баги")).toBeVisible();
    const view = await api<ReworkView>(qa, "GET", `/api/v1${storyPath}/rework`);
    const bugPath = `/tickets/${view.bugs[0]!.ticket.key}`;

    expect(view.owner?.id).toBe(person("ben"));
    await coder.getByRole("button", { name: /Уведомления, новых:/ }).click();
    const bell = coder.getByRole("region", { name: "Уведомления" });
    await expect(bell.getByRole("button", { name: "Позже", exact: true })).toBeVisible();
    await expect(bell.getByRole("button", { name: "Не исправляем", exact: true })).toBeVisible();
    await bell.getByRole("button", { name: /^До приёмки/ }).click();
    await expect
      .poll(async () => (await api<Ticket>(coder, "GET", `/api/v1${bugPath}`)).statusId)
      .toBe("status-bug-to-do");

    await coder.goto("/boards");
    await coder.getByRole("link", { name: "Мои задачи", exact: true }).first().click();
    await expect(coder.getByRole("heading", { name: "Доработка по моим фичам" })).toBeVisible();
    await coder.getByRole("button", { name: "Исправлено", exact: true }).click();
    await qa.goto(bugPath);
    await qa.getByRole("button", { name: "Не прошло", exact: true }).click();
    const reject = qa
      .locator("form")
      .filter({ has: qa.getByLabel("Что не прошло проверку") })
      .getByRole("button", { name: "Не прошло", exact: true });
    await expect(reject).toBeDisabled();
    await qa.getByLabel("Что не прошло проверку").fill("Рывок сохранился при прыжке.");
    await reject.click();
    await expect(qa.getByText(/Ждёт исправления.*Круг 1/)).toBeVisible();
    expect((await api<Ticket>(qa, "GET", `/api/v1${bugPath}`)).statusId).toBe("status-bug-test");

    await coder.goto(bugPath);
    await coder.getByRole("button", { name: "Исправлено", exact: true }).click();
    await second.goto(bugPath);
    await second.getByRole("button", { name: "Не прошло", exact: true }).click();
    await second.getByLabel("Что не прошло проверку").fill("Вторая проверяющая: повторяется на другом герое.");
    await second
      .locator("form")
      .filter({ has: second.getByLabel("Что не прошло проверку") })
      .getByRole("button", { name: "Не прошло", exact: true })
      .click();
    await expect(second.getByText(/Ждёт исправления.*Круг 2/)).toBeVisible();
    await expect(second.getByText("Ожидает действия: Исполнители", { exact: true })).toBeVisible();
    mkdirSync("output/playwright", { recursive: true });
    await second.screenshot({ path: "output/playwright/rework-two-reviewers-round2.png", fullPage: true });
    await coder.reload();
    await coder.getByRole("button", { name: "Исправлено", exact: true }).click();
    for (const reviewer of [qa, second]) {
      const notices = await api<{ items: { kind: string; tickets: { key: string }[] }[] }>(
        reviewer,
        "GET",
        "/api/v1/notifications",
      );
      expect(
        notices.items.some(
          (note) => note.kind === "rework_ready" && note.tickets.some((t) => t.key === view.bugs[0]!.ticket.key),
        ),
      ).toBe(true);
    }
    await api(second, "POST", `/api/v1${bugPath}/comments`, {
      body: "Вторая проверяющая принимает последнюю попытку.",
    });
    await qa.reload();
    await qa.getByRole("button", { name: "Подтвердить исправление", exact: true }).click();
    await qa.getByLabel("Что проверено").fill("Проверила смену героя в нескольких прыжках.");
    await qa.getByRole("button", { name: "Закрыть баг", exact: true }).click();
    await expect(qa.getByRole("button", { name: "Подтвердить исправление", exact: true })).toHaveCount(0);
    await api(qa, "POST", `/api/v1${storyPath}/comments`, { body: "Стори принята после повторной проверки." });
    await api(second, "POST", `/api/v1${storyPath}/comments`, { body: "Вторая проверяющая подтверждает фичу." });
    await page.goto(storyPath);
    if (!(await page.locator(".ticket-status-control[open]").count())) {
      await page.locator(".ticket-status-control > summary").click();
    }
    await page.getByLabel("Перевести в").selectOption({ label: "Done" });
    await page.getByRole("button", { name: "Перевести", exact: true }).click();
    await expect
      .poll(async () => (await api<Ticket>(page, "GET", `/api/v1${storyPath}`)).statusId)
      .toBe("status-story-done");
    await page.reload();
    await page.screenshot({ path: "output/playwright/rework-two-reviewers-done.png", fullPage: true });
  } finally {
    await qaContext.close();
    await secondContext.close();
    const coder = coderContext.pages()[0];
    if (coder) await api(coder, "PATCH", "/api/v1/me", { locale: "en" });
    await coderContext.close();
  }
});
