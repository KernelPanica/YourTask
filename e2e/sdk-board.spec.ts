import { expect, test, type Page } from "@playwright/test";

test.use({ reducedMotion: "reduce" });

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

async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const response = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(response.ok(), method + " " + path + ": " + response.status()).toBe(true);
  return response.json();
}

for (const width of [360, 1440]) {
  test(
    "SDK real board: keyboard creation, settings, route and private access at " + width + "px",
    async ({ page, browser, baseURL }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript(() => localStorage.setItem("yourtask.theme", "dark"));
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await signIn(page, "admin", "123456");
      await expect(page.locator("html")).toHaveCSS("scrollbar-width", "none");
      const board = await api<{ id: string }>(page, "POST", "/api/v1/boards", {
        name: "SDK private board " + width,
        query: "",
        spaceId: null,
      });
      const boardURL = "/boards/" + board.id;
      await page.goto(boardURL);
      await expect(page.getByRole("heading", { name: "SDK private board " + width, exact: true })).toBeVisible();
      const boardScroll = page.locator(".board-scroll");
      await expect(boardScroll).not.toHaveCSS("scrollbar-width", "none");
      await expect(page.locator("html")).not.toHaveCSS("scrollbar-width", "none");
      if (width === 360) {
        expect(
          await boardScroll.evaluate((el) => {
            el.scrollLeft = el.clientWidth;
            const moved = el.scrollLeft > 0;
            el.scrollLeft = 0;
            return moved;
          }),
        ).toBe(true);
      }
      const skip = page.getByRole("link", { name: "Перейти к содержимому" });
      await expect(skip).not.toBeFocused();
      await expect(skip).toHaveCSS("clip-path", "inset(50%)");
      await page.keyboard.press("Tab");
      await expect(skip).toBeFocused();
      await expect(skip).toBeInViewport();
      await expect(skip).toHaveCSS("clip-path", "none");
      await expect(skip).toHaveCSS("outline-style", "solid");
      await page.screenshot({
        path: info.outputPath("sdk-board-skip-focus-" + width + ".png"),
        animations: "disabled",
      });
      await page.keyboard.press("Enter");
      await expect(page.locator("#main-content")).toBeFocused();
      await expect(skip).toHaveCSS("clip-path", "inset(50%)");
      await page.evaluate(() => history.replaceState(history.state, "", location.pathname));
      const settingsButton = page.getByRole("button", { name: "Настроить", exact: true });
      await expect(settingsButton).toHaveAttribute("aria-haspopup", "dialog");
      await settingsButton.focus();
      await page.keyboard.press("Enter");
      const settings = page.getByRole("dialog", { name: "Настроить", exact: true });
      await expect(settings.locator(".board-settings")).toHaveClass(/yws-card/);
      await settings.getByRole("tab", { name: "Основное" }).click();
      const title = settings.getByLabel("Название доски", { exact: true });
      await title.fill("SDK renamed board " + width);
      const save = settings.getByRole("button", { name: "Сохранить", exact: true });
      await save.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: "SDK renamed board " + width, exact: true })).toBeVisible();
      await settings.getByRole("button", { name: "Закрыть", exact: true }).first().click();
      await expect(settings).toBeHidden();

      const create = page.getByRole("button", { name: "Создать в «Бэклог»", exact: true }).first();
      await create.scrollIntoViewIfNeeded();
      await create.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Создать в «Бэклог»", exact: true });
      await expect(dialog).toHaveClass(/yws-dialog/);
      await expect(dialog.getByRole("button", { name: "Закрыть", exact: true })).toBeFocused();
      await dialog.getByLabel("Название", { exact: true }).focus();
      await expect(dialog.getByLabel("Название", { exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(create).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("combobox", { name: "Пространство", exact: true }).click();
      await dialog.getByRole("option").filter({ hasText: "Производство" }).click();
      await dialog.getByLabel("Название", { exact: true }).fill("Проверить сборку перед релизом");
      const hintDismiss = dialog.getByRole("button", { name: "Понятно", exact: true });
      if (await hintDismiss.isVisible()) await hintDismiss.click();
      await page.mouse.move(0, 0);
      await dialog.getByLabel("Название", { exact: true }).focus();
      for (const theme of ["dark", "light"] as const) {
        await page.evaluate((theme) => {
          document.documentElement.dataset.theme = theme;
        }, theme);
        const styleOf = (element: HTMLElement) => {
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          const chevron = element.lastElementChild!.getBoundingClientRect();
          return {
            background: style.backgroundColor,
            border: style.border,
            borderRadius: style.borderRadius,
            height: box.height,
            font: style.font,
            chevronRight: Math.round(box.right - chevron.right),
          };
        };
        const typeStyle = await dialog.getByRole("combobox", { name: "Тип", exact: true }).evaluate(styleOf);
        const spaceStyle = await dialog.getByRole("combobox", { name: "Пространство", exact: true }).evaluate(styleOf);
        expect(typeStyle).toEqual(spaceStyle);
      }
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "dark";
      });
      await page.screenshot({
        path: info.outputPath("create-record-dark-closed-" + width + ".png"),
        animations: "disabled",
      });
      const picker = dialog.getByRole("combobox", { name: "Тип", exact: true });
      await picker.focus();
      await page.keyboard.press("Enter");
      await expect(dialog.getByRole("listbox")).toBeVisible();
      await expect(dialog.getByRole("option").first().locator(".type-mark")).toBeVisible();
      await page.screenshot({
        path: info.outputPath("create-record-dark-expanded-" + width + ".png"),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("listbox")).toHaveCount(0);
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
      expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(width);
      let creationRequests = 0;
      await page.route("**/api/v1/boards/" + board.id + "/tickets", (route) => {
        creationRequests++;
        return creationRequests === 1
          ? route.fulfill({
              status: 503,
              contentType: "application/problem+json",
              body: JSON.stringify({ title: "Temporary failure", status: 503, code: "service_unavailable" }),
            })
          : route.continue();
      });
      // Dispatch in the same JavaScript turn, before React can disable the submit action.
      await dialog.locator("form").evaluate((form) => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await expect(dialog.getByRole("alert")).toBeVisible();
      expect(creationRequests).toBe(1);
      await expect(dialog.getByLabel("Название", { exact: true })).toHaveValue("Проверить сборку перед релизом");
      await expect(dialog.getByRole("combobox", { name: "Пространство", exact: true })).toContainText("Производство");
      await page.screenshot({
        path: info.outputPath("create-record-dark-retry-" + width + ".png"),
        animations: "disabled",
      });
      await dialog.getByRole("button", { name: "Создать", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
      expect(creationRequests).toBe(2);
      const ticket = page.getByRole("article", { name: new RegExp(" Проверить сборку перед релизом$") }).first();
      await expect(ticket).toBeVisible();
      await expect(page).toHaveURL(new RegExp("/boards/" + board.id + "$"));
      const typeMark = ticket.locator(".board-card__type .type-mark").first();
      await expect(typeMark).toHaveCSS("width", "16px");
      await expect(typeMark).toHaveCSS("height", "16px");
      await expect(typeMark.locator("svg")).toHaveCSS("width", "13px");
      await expect(typeMark).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(skip).toHaveCSS("clip-path", "inset(50%)");
      await page.screenshot({
        path: info.outputPath("sdk-board-" + width + ".png"),
        fullPage: true,
        animations: "disabled",
      });

      // Kanban overflow is intentionally inside its own scroll region.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const link = ticket.getByRole("link").first();
      const target = await link.getAttribute("href");
      await link.click();
      await expect(page).toHaveURL(new RegExp(target + "$"));
      await page.goBack();
      await expect(page.getByRole("heading", { name: "SDK renamed board " + width, exact: true })).toBeVisible();

      const viewer = await browser.newContext({ baseURL, locale: "ru-RU", viewport: { width, height: 1000 } });
      try {
        const other = await viewer.newPage();
        await signIn(other, "anna");
        const rejected = await other.request.get("/api/v1/boards/" + board.id);
        expect(rejected.status()).toBe(404);
        const responseBody = await rejected.text();
        expect(responseBody).not.toContain("SDK renamed board " + width);
        await other.goto(boardURL);
        await expect(other.getByRole("alert")).toBeVisible();
        await expect(other.getByRole("heading", { name: "SDK renamed board " + width, exact: true })).toHaveCount(0);
        await expect(other.getByRole("button", { name: "Настроить", exact: true })).toHaveCount(0);
        await other.screenshot({
          path: info.outputPath("sdk-board-private-denied-" + width + ".png"),
          fullPage: true,
          animations: "disabled",
        });
      } finally {
        await viewer.close();
      }
      expect(errors).toEqual([]);
    },
  );
}
