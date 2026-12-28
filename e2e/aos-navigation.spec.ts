import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import type { Board } from "@yourtask/contracts";
async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const response = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBeTruthy();
  return response.status() === 204 ? (undefined as T) : response.json();
}
async function login(page: Page, user: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill(user);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (user === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
  await api(page, "PATCH", "/api/v1/me", { locale: "en" });
  await page.reload();
}
async function logout(page: Page) {
  await page.locator(".task-account summary").click();
  await page.locator('[data-shell-action="logout"]').click();
  await expect(page).toHaveURL(/\/login/);
}
async function shot(page: Page, name: string, width: number) {
  const directory = resolve("../engineering/output/aos-acceptance");
  mkdirSync(directory, { recursive: true });
  await page.screenshot({
    path: resolve(directory, `task-navigation-${name}-${width}.png`),
    fullPage: name !== "sidebar",
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}
const rows = (page: Page) => page.locator("[data-directory-board]");
const ids = (page: Page) =>
  rows(page).evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-directory-board")).sort());
for (const width of [1366, 390])
  test(`personal navigation, direct entry and native history at ${width}px`, async ({
    page: admin,
    browser,
    baseURL,
  }) => {
    test.setTimeout(150000);
    await login(admin, "admin");
    const people = (
      await api<{ items: { id: string; catalog?: { username?: string } }[] }>(admin, "GET", "/api/v1/people")
    ).items;
    const space = await api<{ id: string; slug: string }>(admin, "POST", "/api/v1/spaces", {
      name: `ST19 navigation ${width}`,
    });
    const grants: string[] = [];
    for (const [name, profileId] of [
      ["anna", "profile-team-pm"],
      ["ben", "profile-reader"],
    ])
      grants.push(
        (
          await api<{ id: string }>(admin, "POST", "/api/v1/access/grants", {
            subject: { kind: "person", id: people.find((p) => p.catalog?.username === name)!.id },
            place: { spaceId: space.id, branchKey: null, fieldKey: null, fieldValue: null },
            profileId,
          })
        ).id,
      );
    const first = await api<Board>(admin, "POST", "/api/v1/boards", {
      name: `ST19 first ${width}`,
      spaceId: space.id,
      query: "",
    });
    const second = await api<Board>(admin, "POST", "/api/v1/boards", {
      name: `ST19 second ${width}`,
      spaceId: space.id,
      query: "",
    });
    const page = await browser.newPage({ baseURL, viewport: { width, height: 900 } });
    try {
      await login(page, "anna");
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Start working", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Guide", exact: true }).last()).toBeVisible();
      await shot(page, "start", width);
      await page.locator(`[data-directory-board="${first.id}"] a`).click();
      await expect(page).toHaveURL(new RegExp(`/boards/${first.id}$`));
      await expect(page.getByRole("heading", { name: first.name, exact: true })).toBeVisible();
      await page.goto("/");
      await expect(page).toHaveURL(new RegExp(`/boards/${first.id}$`));
      await page.goto(`/boards?mode=flat&slice=recent&space=${space.id}`);
      await expect(rows(page)).toHaveCount(1);
      await expect(rows(page).first()).toHaveAttribute("data-directory-board", first.id);
      await page.goto(`/boards?mode=spaces&space=${space.id}`);
      await expect(rows(page)).toHaveCount(2);
      const grouped = await ids(page);
      await page.getByLabel("Catalog mode", { exact: true }).selectOption("flat");
      expect(await ids(page)).toEqual(grouped);
      await page.getByRole("button", { name: `Favorite: ${first.name}`, exact: true }).click();
      await page.getByRole("button", { name: `Favorite: ${second.name}`, exact: true }).click();
      await page.getByRole("button", { name: `Move up in sidebar: ${second.name}`, exact: true }).click();
      await expect(rows(page).first()).toHaveAttribute("data-directory-board", second.id);
      await page.reload();
      await expect(rows(page).first()).toHaveAttribute("data-directory-board", second.id);
      if (width === 390) await page.getByRole("button", { name: "Open navigation", exact: true }).click();
      const orderedSpace = page
        .locator(".app-navigation__board-space")
        .filter({ has: page.locator("summary", { hasText: `ST19 navigation ${width}` }) });
      await orderedSpace.locator("summary").click();
      await expect(orderedSpace.getByRole("link").first()).toHaveAttribute("href", `/boards/${second.id}`);
      await expect(
        page.getByRole("group", { name: "Favorite boards", exact: true }).getByRole("link").first(),
      ).toHaveAttribute("href", `/boards/${second.id}`);
      await orderedSpace.locator("summary").click();
      if (width === 390) await page.keyboard.press("Escape");
      await page.getByRole("button", { name: `Hide from sidebar: ${first.name}`, exact: true }).click();
      if (width === 390) await page.getByRole("button", { name: "Open navigation", exact: true }).click();
      await expect(page.locator(".app-navigation").getByRole("link", { name: first.name, exact: true })).toHaveCount(0);
      await expect(
        page
          .getByRole("group", { name: "Favorite boards", exact: true })
          .getByRole("link", { name: second.name, exact: true }),
      ).toBeVisible();
      const disclosure = page
        .locator(".app-navigation__board-space")
        .filter({ has: page.locator("summary", { hasText: `ST19 navigation ${width}` }) });
      await disclosure.locator("summary").click();
      await expect(disclosure).toHaveAttribute("open", "");
      await page.locator(".app-navigation").evaluate((el) => el.scrollTo(0, 0));
      await shot(page, "sidebar", width);
      if (width === 390) {
        await page.keyboard.press("Escape");
        await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toBeFocused();
      }
      for (const shortcut of ["Control+k", "Meta+k"]) {
        await page.keyboard.press(shortcut);
        await expect(page.getByRole("dialog", { name: "Command line", exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog", { name: "Command line", exact: true })).toHaveCount(0);
      }

      await page.getByLabel("Show", { exact: true }).selectOption("favorites");
      await expect(rows(page)).toHaveCount(2);
      await shot(page, "favorites", width);
      const before = page.url();
      const popupPromise = page.context().waitForEvent("page");
      await page.locator(`[data-directory-board="${second.id}"] a`).click({ modifiers: ["Control"] });
      const popup = await popupPromise;
      await expect(popup).toHaveURL(new RegExp(`/boards/${second.id}$`));
      await popup.close();
      expect(page.url()).toBe(before);
      await page.locator(`[data-directory-board="${second.id}"] a`).click();
      await expect(page).toHaveURL(new RegExp(`/boards/${second.id}$`));
      await page.goBack();
      expect(page.url()).toBe(before);
      await expect(page.getByLabel("Catalog mode", { exact: true })).toHaveValue("flat");
      await expect(page.getByLabel("Show", { exact: true })).toHaveValue("favorites");
      await page.locator(".board-directory__preferences summary").click();
      await page.getByLabel("After sign-in", { exact: true }).selectOption("mine");
      await page.goto("/");
      const mine = (await api<{ items: Board[] }>(page, "GET", "/api/v1/boards")).items.find((b) => b.kind === "mine")!;
      await expect(page).toHaveURL(new RegExp(`/boards/${mine.id}$`));
      await page.goto("/boards");
      await page.locator(".board-directory__preferences summary").click();
      await page.getByLabel("After sign-in", { exact: true }).selectOption("board");
      await page.getByLabel("Start board", { exact: true }).selectOption(second.id);
      await page.goto("/");
      await expect(page).toHaveURL(new RegExp(`/boards/${second.id}$`));
      await page.goto(`/spaces/${space.slug}`);
      await expect(page).toHaveURL(/\/boards\//);
      await page.goto(`/spaces/${space.slug}?tab=boards`);
      await expect(page).toHaveURL(new RegExp(`/boards\\?mode=spaces&space=${space.id}$`));
      await page.getByRole("link", { name: "Space settings", exact: true }).click();
      await expect(page).toHaveURL(/tab=settings/);
      await shot(page, "space-settings", width);
      await logout(page);
      await login(page, "ben");
      await expect(page.getByRole("heading", { name: "Start working", exact: true })).toBeVisible();
      await expect(page.getByLabel("Catalog mode", { exact: true })).toHaveValue("spaces");
      await page.goto(`/boards?mode=flat&slice=favorites&space=${space.id}`);
      await expect(rows(page)).toHaveCount(0);
      await expect(page.locator(".board-directory")).toContainText("No boards in this slice");
      await page.getByLabel("Show", { exact: true }).selectOption("available");
      await expect(rows(page)).toHaveCount(2);
      await expect(page.getByRole("button", { name: `Favorite: ${first.name}`, exact: true })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await shot(page, "second-account", width);
      await logout(page);
      await login(page, "anna");
      await page.goto(`/boards?mode=flat&slice=favorites&space=${space.id}`);
      await expect(rows(page)).toHaveCount(2);
      await expect(
        page
          .locator(".app-navigation__board-space")
          .filter({ has: page.locator("summary", { hasText: `ST19 navigation ${width}` }) }),
      ).toHaveAttribute("open", "");
      await api(admin, "DELETE", `/api/v1/boards/${second.id}`);
      await page.reload();
      await expect(rows(page)).toHaveCount(1);
      await expect(page.locator(".app-shell")).not.toContainText(second.name);
      await page.goto("/");
      await expect(page).toHaveURL(new RegExp(`/boards/${mine.id}$`));
      await api(page, "PATCH", "/api/v1/me", { locale: "ru" });
      await page.goto(`/boards?mode=spaces&space=${space.id}`);
      await expect(page.getByLabel("Режим каталога", { exact: true })).toBeVisible();
      await shot(page, "russian", width);
      await api(admin, "DELETE", `/api/v1/access/grants/${grants[0]}`);
      await page.reload();
      await expect(rows(page)).toHaveCount(0);
      await expect(page.locator(".app-shell")).not.toContainText(first.name);
      await expect(page.locator(".app-shell")).not.toContainText(`ST19 navigation ${width}`);
    } finally {
      await page.close();
    }
  });
