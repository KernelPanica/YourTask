import { openTicketRelations } from "../../tree-ticket-ui";
import { expect, test, type Page } from "@playwright/test";

async function signIn(page: Page, login: string, otp?: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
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
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
      return response.json();
    },
    { method, path, body },
  );
}

test("YT-09 · 8, 9 и 10. Core и Дирекция, видимость и время появления связи", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  await signIn(page, "admin", "123456");
  const onboarding = await api<{ key: string }>(page, "POST", "/api/v1/tickets", {
    spaceId: "space-core",
    typeId: "type-task",
    title: "Онбординг Веры",
  });
  await page.goto(`/tickets/${onboarding.key}`);
  await openTicketRelations(page);
  await expect(page.getByRole("heading", { name: "Онбординг Веры" })).toBeVisible();
  const originalURL = page.url();
  await test.step("Создание ребёнка в Дирекции", async () => {
    await page.getByRole("button", { name: "+ ребёнок" }).click();
    const dialog = page.getByRole("dialog", { name: /^Дочерняя карточка для .+/ });
    await expect(dialog).toBeVisible(); // Current implementation uses a dialog, so acceptance criterion 8 is not fully met.
    await dialog.getByRole("combobox", { name: "Пространство", exact: true }).click();
    await dialog.getByRole("option", { name: "Дирекция", exact: true }).click();
    await dialog.getByRole("textbox", { name: "Название", exact: true }).fill("Договор");
    await testInfo.attach("8. Создание открывает модальное окно", {
      body: await dialog.screenshot(),
      contentType: "image/png",
    });
    const started = performance.now();
    const createdResponse = page.waitForResponse(
      (response) => response.url().endsWith("/api/v1/tickets") && response.request().method() === "POST",
    );
    await dialog.getByRole("textbox", { name: "Название", exact: true }).press("Enter");
    const response = await createdResponse;
    const apiTime = Math.round(performance.now() - started);
    expect(response.status()).toBe(201);
    const contract = (await response.json()) as { key: string; id: string; spaceId: string };
    expect(contract.spaceId).toBe("space-direction");
    await expect(page.locator(".relation-list").getByText("Договор", { exact: true })).toBeVisible();
    const cardTime = Math.round(performance.now() - started);
    expect(page.url()).toBe(originalURL);
    await testInfo.attach("8. Договор появился в исходной карточке", {
      body: await page.screenshot({ path: testInfo.outputPath("child-created.png"), fullPage: true }),
      contentType: "image/png",
    });
    const treeStart = performance.now();
    await page.goto(`/spaces/core/tree?root=${onboarding.key}`);
    await expect(
      page.getByRole("list", { name: "Дерево тикетов" }).getByText("Договор", { exact: true }),
    ).toBeVisible();
    const treeTime = Math.round(performance.now() - treeStart);
    await testInfo.attach("10. Замеры API, карточки и дерева", {
      body: JSON.stringify({
        createApiMs: apiTime,
        cardAppearanceMs: cardTime,
        treeNavigationAndAppearanceMs: treeTime,
        modalObserved: true,
      }),
      contentType: "application/json",
    });
    console.log(
      `YT-09 timings: create API ${apiTime} ms; card ${cardTime} ms; tree navigation+render ${treeTime} ms; dialog observed`,
    );
    const viewer = await browser.newContext({ baseURL, locale: "ru-RU" });
    const ben = await viewer.newPage();
    try {
      await signIn(ben, "ben");
      await api(ben, "PATCH", "/api/v1/me", { locale: "ru" });
      await ben.goto(`/tickets/${onboarding.key}`);
      await expect(ben.getByText("Связанный тикет недоступен", { exact: true })).toBeVisible();
      await expect(ben.getByText("Договор", { exact: true })).toHaveCount(0);
      await expect(ben.getByText(contract.key, { exact: true })).toHaveCount(0);
      const body = await ben.locator("body").innerText();
      expect(body).not.toContain(contract.id);
      await testInfo.attach("9. Участник Core видит только заглушку в карточке", {
        body: await ben.screenshot({ path: testInfo.outputPath("child-hidden.png"), fullPage: true }),
        contentType: "image/png",
      });
      const [card, tree, direct] = await Promise.all([
        ben.request.get(`/api/v1/tickets/${onboarding.key}`),
        ben.request.get(`/api/v1/tree?rootKey=${onboarding.key}`),
        ben.request.get(`/api/v1/tickets/${contract.key}`),
      ]);
      expect(card.status()).toBe(200);
      expect(tree.status()).toBe(200);
      expect(direct.status()).toBe(404);
      for (const raw of [await card.text(), await tree.text()]) {
        expect(raw).not.toContain(contract.key);
        expect(raw).not.toContain(contract.id);
        expect(raw).not.toContain("Договор");
      }
      await ben.goto(`/spaces/core/tree?root=${onboarding.key}`);
      await expect(ben.getByText("Связанный тикет недоступен", { exact: true })).toBeVisible();
      const treeBody = await ben.locator("body").innerText();
      expect(treeBody).not.toContain(contract.key);
      expect(treeBody).not.toContain("Договор");
      expect(treeBody).not.toContain(contract.id);
      await testInfo.attach("9. Дерево скрывает сведения о ребёнке", {
        body: await ben.screenshot({ path: testInfo.outputPath("tree-hidden.png"), fullPage: true }),
        contentType: "image/png",
      });
    } finally {
      await api(ben, "PATCH", "/api/v1/me", { locale: "en" });
      await viewer.close();
    }
  });
});
