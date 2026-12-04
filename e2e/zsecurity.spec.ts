import { expect, test, type Page } from "@playwright/test";
import type { Me, Ticket } from "@yourtask/contracts";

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
}

test("security journal shows the grant and export, and logout invalidates two devices", async ({ page, browser }) => {
  const otherDevice = await browser.newContext();
  const memberContext = await browser.newContext();
  try {
    const second = await otherDevice.newPage();
    const member = await memberContext.newPage();
    await signIn(page, "admin");
    await signIn(second, "admin");
    await signIn(member, "anna");
    const { csrfToken } = (await (await page.request.get("/api/v1/me")).json()) as Me;
    const headers = { "x-yourtask-csrf": csrfToken };

    const grant = await page.request.post("/api/v1/access/grants", {
      headers,
      data: {
        subject: { kind: "everyone", id: null },
        place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
        profileId: "profile-observer",
      },
    });
    expect(grant.status()).toBe(201);
    const creation = await page.request.post("/api/v1/tickets", {
      headers,
      data: { title: "Проверка журнала безопасности", typeId: "type-task", spaceId: "space-production" },
    });
    expect(creation.status()).toBe(201);
    const { key } = (await creation.json()) as Ticket;
    const exported = await page.request.get(`/api/v1/tickets/${key}/status-history?format=csv`);
    expect(exported.ok()).toBe(true);
    expect(exported.headers()["content-type"]).toContain("text/csv");

    await page.goto("/access");
    await page.getByRole("tab", { name: "Журнал безопасности" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Выданы права" }).first()).toBeVisible();
    await expect(
      page.getByRole("listitem").filter({ hasText: "Выгрузка последовательности статусов" }).first(),
    ).toBeVisible();
    expect((await member.request.get("/api/v1/access/log")).status()).toBe(403);

    expect((await second.request.get("/api/v1/me")).status()).toBe(200);
    await page.goto("/settings/sessions");
    await page.getByRole("button", { name: "Выйти на всех устройствах", exact: true }).click();
    await expect(page).toHaveURL(/\/login(?:\?|$)/);
    expect((await page.request.get("/api/v1/me")).status()).toBe(401);
    expect((await second.request.get("/api/v1/me")).status()).toBe(401);
    expect((await member.request.get("/api/v1/me")).status()).toBe(200);
  } finally {
    await Promise.all([otherDevice.close(), memberContext.close()]);
  }
});
