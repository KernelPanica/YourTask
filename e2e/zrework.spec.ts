import { expect, test, type Page } from "@playwright/test";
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

async function signIn(page: Page, login: "admin" | "anna" | "ben") {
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
  if (login === "ben") {
    await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
    await page.reload();
  }
}

test("YT-23: QA reports, owner decides in the bell, coder fixes twice and story reaches Done", async ({
  page,
  browser,
  baseURL,
}) => {
  await signIn(page, "admin");
  const people = (await api<{ items: { id: string; catalog?: { username: string } }[] }>(page, "GET", "/api/v1/people"))
    .items;
  const person = (username: string) => people.find((item) => item.catalog?.username === username)!.id;
  const team = await api<{ id: string }>(page, "POST", "/api/v1/feature-teams", {
    name: "Жабы YT-23",
    key: "FrogsRework",
    memberIds: [person("anna"), person("ben")],
  });
  const story = await api<Ticket>(page, "POST", "/api/v1/tickets", {
    title: "Смена героя в прыжке",
    typeId: "type-story",
    spaceId: "space-production",
  });
  const storyPath = `/tickets/${story.key}`;
  const active = await api<Ticket>(page, "PATCH", `/api/v1${storyPath}`, {
    version: story.version,
    values: { team: team.id, due_date: "2030-12-18" },
    people: { assigneeIds: [person("ben")], testerId: person("anna"), customerId: person("admin") },
  });
  await api(page, "POST", `/api/v1${storyPath}/transition`, { version: active.version, statusId: "status-story-test" });

  const qaContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  const coderContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  try {
    const qa = await qaContext.newPage();
    const coder = await coderContext.newPage();
    await signIn(qa, "anna");
    await signIn(coder, "ben");
    await qa.goto(storyPath);
    await qa.getByRole("button", { name: "Нашёл проблему" }).click();
    await qa.getByLabel("Кратко о проблеме").fill("Камера дёргается");
    await qa.getByLabel("Что произошло").fill("Заметный рывок в верхней точке прыжка.");
    await qa.getByRole("checkbox", { name: "Критичный", exact: true }).check();
    await qa.getByRole("button", { name: "Создать баг", exact: true }).click();
    await expect(qa.getByText("Приёмку блокируют баги")).toBeVisible();
    const view = await api<ReworkView>(qa, "GET", `/api/v1${storyPath}/rework`);
    const bugPath = `/tickets/${view.bugs[0]!.ticket.key}`;

    await page.getByRole("button", { name: /Уведомления, новых:/ }).click();
    const bell = page.getByRole("region", { name: "Уведомления" });
    await expect(bell.getByRole("button", { name: "Позже", exact: true })).toBeVisible();
    await expect(bell.getByRole("button", { name: "Не исправляем", exact: true })).toBeVisible();
    await bell.getByRole("button", { name: /^До приёмки/ }).click();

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
    await qa.reload();
    await qa.getByRole("button", { name: "Подтвердить исправление", exact: true }).click();
    await qa.getByLabel("Что проверено").fill("Проверила смену героя в нескольких прыжках.");
    await qa.getByRole("button", { name: "Закрыть баг", exact: true }).click();
    await expect(qa.getByRole("button", { name: "Подтвердить исправление", exact: true })).toHaveCount(0);
    await api(qa, "POST", `/api/v1${storyPath}/comments`, { body: "Стори принята после повторной проверки." });
    await page.goto(storyPath);
    if (!(await page.locator(".ticket-status-control[open]").count())) {
      await page.locator(".ticket-status-control > summary").click();
    }
    await page.getByLabel("Перевести в").selectOption({ label: "Done" });
    await page.getByRole("button", { name: "Перевести", exact: true }).click();
    await expect
      .poll(async () => (await api<Ticket>(page, "GET", `/api/v1${storyPath}`)).statusId)
      .toBe("status-story-done");
  } finally {
    await qaContext.close();
    const coder = coderContext.pages()[0];
    if (coder) await api(coder, "PATCH", "/api/v1/me", { locale: "en" });
    await coderContext.close();
  }
});
