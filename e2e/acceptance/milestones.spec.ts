import { expect, test, type Page } from "@playwright/test";
import type { FeatureTeam, Me, Ticket } from "@yourtask/contracts";

const milestones = "/api/v1/spaces/space-production/milestones";
const title = "Вертикальный срез готов к плейтесту";

async function signIn(page: Page, login: "admin" | "ben" | "anna") {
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
  const headers = { "x-yourtask-csrf": me.csrfToken };
  const locale = await page.request.patch("/api/v1/me", { headers, data: { locale: "ru" } });
  expect(locale.ok()).toBe(true);
  await page.reload();
  return { headers, user: me.user };
}

test.afterEach(async ({ page }) => {
  const me = await (await page.request.get("/api/v1/me")).json();
  const restored = await page.request.patch("/api/v1/me", {
    headers: { "x-yourtask-csrf": me.csrfToken },
    data: { locale: "en" },
  });
  expect(restored.ok()).toBe(true);
});

test("PM pins a completed ticket and the original opens from Milestones in a new session", async ({
  page,
  browser,
  baseURL,
}, info) => {
  const { user } = await signIn(page, "ben");
  const groups = await page.request.get("/api/v1/feature-teams");
  expect(groups.ok()).toBe(true);
  const { items } = (await groups.json()) as { items: FeatureTeam[] };
  const team = items.find(({ pm }) => pm?.id === user.id);
  expect(team?.name).toBe("Лисы");

  const setup = await browser.newContext({ baseURL, locale: "ru-RU" });
  let ticket: Ticket;
  try {
    const admin = await setup.newPage();
    const adminSession = await signIn(admin, "admin");
    const headers = adminSession.headers;
    const created = await admin.request.post("/api/v1/tickets", {
      headers,
      data: { title, spaceId: "space-production", typeId: "type-task" },
    });
    expect(created.status(), await created.text()).toBe(201);
    ticket = (await created.json()) as Ticket;
    const assignedTeam = await admin.request.patch(`/api/v1/tickets/${ticket.key}`, {
      headers,
      data: { version: ticket.version, values: { team: team!.id } },
    });
    expect(assignedTeam.ok(), await assignedTeam.text()).toBe(true);
  } finally {
    await setup.close();
  }

  await page.goto(`/tickets/${ticket.key}`);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByRole("button", { name: "Закрепить в вехах" })).toHaveCount(0);
  if (!(await page.locator(".ticket-status-control[open]").count())) {
    await page.locator(".ticket-status-control > summary").click();
  }
  await page.getByLabel("Перевести в").selectOption({ label: "Done" });
  await page.getByRole("button", { name: "Перевести", exact: true }).click();
  await expect(page.locator(".ticket-status-control > summary").getByText("Done", { exact: true })).toBeVisible();
  await page.getByLabel("Действия с тикетом").click();
  await page.getByRole("button", { name: "Закрепить в вехах" }).click();
  await expect(page.getByRole("button", { name: "Снять с вех" })).toBeVisible();

  const fresh = await browser.newContext({ baseURL, locale: "ru-RU" });
  try {
    const pm = await fresh.newPage();
    await signIn(pm, "ben");
    await pm.goto("/spaces/production");
    await pm.getByRole("link", { name: "Вехи", exact: true }).click();
    await expect(pm.getByText(title, { exact: true })).toHaveCount(1);
    await pm.reload();
    await expect(pm.getByText(title, { exact: true })).toBeVisible();
    await info.attach("Доска вех в новой сессии", { body: await pm.screenshot(), contentType: "image/png" });
    await pm.getByRole("link", { name: "Открыть исходный тикет" }).click();
    await expect(pm).toHaveURL(new RegExp(`/tickets/${ticket.key}$`));
    await expect(pm.getByRole("heading", { name: title })).toBeVisible();
  } finally {
    await fresh.close();
  }

  const viewer = await browser.newContext({ baseURL, locale: "ru-RU" });
  try {
    const anna = await viewer.newPage();
    const unauthorised = await signIn(anna, "anna");
    await anna.goto("/spaces/production?tab=milestones");
    await expect(anna.getByText(title, { exact: true })).toBeVisible();
    await anna.getByRole("link", { name: "Открыть исходный тикет" }).click();
    await expect(anna.getByRole("heading", { name: title })).toBeVisible();
    await anna.getByLabel("Действия с тикетом").click();
    const unpin = anna.getByRole("button", { name: "Снять с вех" });
    if (await unpin.count()) await expect(unpin).toBeDisabled();
    const denied = await anna.request.post(milestones, {
      headers: unauthorised.headers,
      data: { ticketKey: ticket.key },
    });
    expect(denied.status()).toBe(403);
  } finally {
    await viewer.close();
  }
});
