// Run from the YourTask root after building contracts and the web app.
// node --import tsx --conditions=development tools/activity-type.browser.mjs
// Screenshots are optional. Only the in-memory test installation is exercised.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { TEST_PASSWORD } from "../apps/api/src/testing/accounts.ts";
import { signIn, csrf } from "../apps/api/tests/helpers.ts";
import { createApp } from "../apps/api/src/app.ts";
import { testConfig } from "../apps/api/src/config.ts";
import { mkdir } from "node:fs/promises";
const portProbe = createServer();
await new Promise((r) => portProbe.listen(0, "127.0.0.1", r));
const port = portProbe.address().port;
await new Promise((r) => portProbe.close(r));
const base = "http://127.0.0.1:" + port;
const evidence = process.env.TASK_TYPE_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });
const app = await createApp({
  config: testConfig({ publicUrl: base, yourwiki: { mode: "off" } }),
  webRoot: resolve(import.meta.dirname, "../apps/web/dist"),
});
const widths = [320, 360, 390, 720, 768, 910, 1024, 1180, 1240, 1280, 1366, 1440, 1600];
let browser;
try {
  assert.equal(app.db.name, ":memory:");
  await app.listen({ host: "127.0.0.1", port });
  const admin = (await signIn(app, { login: "admin" })).user;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    headless: true,
  });
  async function checkLayout(page, scope) {
    for (const viewport of widths) {
      await page.setViewportSize({ width: viewport, height: 948 });
      const shape = await page.locator(".type-icon-editor").evaluate(async (el) => {
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const bounds = el.getBoundingClientRect();
        const swatches = [...el.querySelectorAll(".type-icon-editor__swatch")];
        const picks = [...el.querySelectorAll("input[type=color]")];
        const grid = el.querySelector(".type-icon-editor__grid");
        const colors = el.querySelector(".type-icon-editor__swatches").getBoundingClientRect();
        const contained = swatches.every((item) => {
          const box = item.getBoundingClientRect();
          return (
            box.left >= colors.left - 1 &&
            box.right <= colors.right + 1 &&
            box.right <= bounds.right + 1 &&
            box.left >= bounds.left - 1
          );
        });
        return {
          width: innerWidth,
          swatches: swatches.length,
          contained,
          gridOverflow: grid.scrollWidth - grid.clientWidth,
          formOverflow: el.scrollWidth - el.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
          aligned: Math.abs(picks[0].getBoundingClientRect().top - picks[1].getBoundingClientRect().top) < 1,
        };
      });
      assert.ok(
        shape.swatches > 0 &&
          shape.contained &&
          shape.aligned &&
          shape.gridOverflow <= 1 &&
          shape.formOverflow <= 1 &&
          shape.pageOverflow <= 1,
        scope + " " + JSON.stringify(shape),
      );
    }
  }
  for (const [login, profileId, width, category, newName] of [
    ["ben", "profile-team-pm", 1440, "bug", "Проверка сборки"],
    ["anna", "profile-guild-lead", 390, "excluded", "Служебное объявление"],
  ]) {
    const label = (ru, en) => (login === "ben" ? en : ru);
    const client = (await signIn(app, { login })).user;
    const personId = (await client.request("GET", "/api/v1/me")).json().user.id;
    const result = await admin.request(
      "POST",
      "/api/v1/access/grants",
      {
        subject: { kind: "person", id: personId },
        place: { spaceId: "space-core", branchKey: null, fieldKey: null, fieldValue: null },
        profileId,
      },
      await csrf(admin),
    );
    assert.equal(result.statusCode, 201, "Synthetic grant returned " + result.statusCode);
    const context = await browser.newContext({
      locale: "ru-RU",
      viewport: { width, height: 948 },
      colorScheme: "light",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(base + "/types");
      await page.locator('a[href^="/api/v1/auth/login"]').first().click();
      await page.getByLabel("Логин / Login", { exact: true }).fill(login);
      await page.getByLabel("Пароль / Password", { exact: true }).fill(TEST_PASSWORD);
      const [visit] = await Promise.all([
        page.waitForResponse((r) => r.url() === base + "/api/v1/me/onboarding/visit"),
        page.getByRole("button", { name: "Войти / Sign in", exact: true }).click(),
      ]);
      if ((await visit.json()).show) {
        await page.getByRole("button", { name: label("Пропустить тур", "Skip tour"), exact: true }).click();
        await page.goto(base + "/types");
      }
      const user = (await (await context.request.get(base + "/api/v1/me")).json()).user;
      assert.equal(user.id, personId);
      assert.equal(user.role, "member");
      await page.getByRole("button", { name: label("Новый тип", "New type"), exact: true }).click();
      const dlg = page.getByRole("dialog");
      await dlg.getByLabel(label("Название", "Name"), { exact: true }).fill(newName);
      await checkLayout(page, "create");
      await page.setViewportSize({ width, height: 948 });
      const [created] = await Promise.all([
        page.waitForResponse((r) => r.url() === base + "/api/v1/ticket-types" && r.request().method() === "POST"),
        dlg.getByRole("button", { name: label("Создать", "Create"), exact: true }).click(),
      ]);
      assert.equal(created.status(), 201);
      const type = await created.json();
      assert.equal(type.activityCategory, "task");
      const picker = page.getByLabel(
        label("Как учитывать в отчёте активности YourDash", "YourDash activity report category"),
      );
      await picker.waitFor();
      assert.equal(await picker.inputValue(), "task");
      await picker.selectOption(category);
      const [patched] = await Promise.all([
        page.waitForResponse(
          (r) => r.url() === base + "/api/v1/ticket-types/" + type.id && r.request().method() === "PATCH",
        ),
        page
          .getByRole("button", { name: label("Сохранить", "Save"), exact: true })
          .first()
          .click(),
      ]);
      assert.equal(patched.status(), 200);
      await page.reload();
      await picker.waitFor();
      assert.equal(await picker.inputValue(), category);
      const stored = await admin.request("GET", "/api/v1/ticket-types/" + type.id);
      assert.equal(stored.statusCode, 200);
      assert.equal(stored.json().activityCategory, category);
      const dimensions = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        viewport: innerWidth,
      }));
      assert.ok(dimensions.page <= dimensions.viewport + 1, JSON.stringify(dimensions));
      await checkLayout(page, "edit");
      await page.setViewportSize({ width, height: 948 });
      await picker.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      if (evidence)
        await page.screenshot({ path: resolve(evidence, "type-" + width + ".png"), animations: "disabled" });
      assert.deepEqual(errors, []);
      console.log("GEOMETRY", width, widths.length * 2);
      console.log(
        "PASS",
        JSON.stringify({ profileId, width, default: "task", saved: category, persisted: true, dimensions }),
      );
    } catch (error) {
      console.log("At", new URL(page.url()).pathname, "Errors", errors);
      if (evidence) await page.screenshot({ path: resolve(evidence, "diagnostic-" + width + ".png") }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await app.close();
}
