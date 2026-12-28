import { expect, type Page } from "@playwright/test";

export async function openTicketRelations(page: Page) {
  await expect(page.locator(".ticket-header h1")).toBeVisible();
  const disclosure = page.locator(".ticket-empty-section > summary").filter({ hasText: /^Связи$/ });
  if ((await disclosure.isVisible()) && (await disclosure.locator("..").getAttribute("open")) === null) {
    await disclosure.click();
  }
}

const originalLocales = new WeakMap<Page, string>();

export async function useRussianLocale(page: Page) {
  await useLocale(page, "ru");
}

export async function useLocale(page: Page, locale: "ru" | "en") {
  const me = await (await page.request.get("/api/v1/me")).json();
  if (me.user.locale === locale) return;
  originalLocales.set(page, me.user.locale);
  const response = await page.request.patch("/api/v1/me", {
    headers: { "x-yourtask-csrf": me.csrfToken },
    data: { locale },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
}

export async function restoreLocale(page: Page) {
  const locale = originalLocales.get(page);
  if (!locale) return;
  const me = await (await page.request.get("/api/v1/me")).json();
  const response = await page.request.patch("/api/v1/me", {
    headers: { "x-yourtask-csrf": me.csrfToken },
    data: { locale },
  });
  expect(response.ok()).toBe(true);
  originalLocales.delete(page);
}
