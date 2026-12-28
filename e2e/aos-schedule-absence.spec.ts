import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
const proof = resolve("../engineering/output/aos-acceptance");
async function read(page: Page, path: string) {
  const response = await page.request.get(path);
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  const me = await read(page, "/api/v1/me");
  const response = await page.request.patch("/api/v1/me", {
    headers: { "x-yourtask-csrf": me.csrfToken },
    data: { locale: "en" },
  });
  expect(response.ok()).toBeTruthy();
}
for (const width of [1366, 390])
  test(`schedule and three absence lifecycle at ${width}px`, async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width, height: 900 });
    await signIn(page);
    const spaces = await read(page, "/api/v1/spaces");
    const space = spaces.items.find((item: { id: string }) => item.id === "space-production");
    expect(space).toBeTruthy();
    const base = "/api/v1/spaces/space-production/scheduled-automations";
    const cards = async () => (await read(page, "/api/v1/tickets?spaceId=space-production")).items;
    const name = `Acceptance schedule ${width}`;
    await page.goto(`/spaces/${space.slug}?tab=settings`);
    const schedules = page
      .locator(".ui-card")
      .filter({ has: page.getByRole("heading", { name: "Scheduled and date rules" }) });
    await expect(schedules).toBeVisible();
    let controls = schedules.locator(":scope > div").filter({ has: page.getByText(name, { exact: true }) });
    await schedules.getByRole("button", { name: "Add schedule", exact: true }).click();
    await schedules.getByLabel("Rule name", { exact: true }).fill(name);
    await schedules.getByLabel("Trigger", { exact: true }).selectOption("weekly");
    await schedules.getByLabel("Weekday", { exact: true }).selectOption("5");
    await schedules.getByLabel("Hour", { exact: true }).fill("0");
    await schedules.getByLabel("Minute", { exact: true }).fill("0");
    await schedules.getByLabel("Ticket type", { exact: true }).selectOption("type-task");
    await schedules.getByLabel("New ticket title", { exact: true }).fill(`Acceptance generated ${width}`);
    await expect(
      schedules.getByLabel("Template", { exact: true }).locator('option[value="template-task"]'),
    ).toHaveCount(1);
    await schedules.getByLabel("Template", { exact: true }).selectOption("template-task");
    mkdirSync(proof, { recursive: true });
    await schedules.screenshot({
      style: ".appbar, .app-header { visibility: hidden !important; }",
      path: resolve(proof, `task-schedule-editor-${width}.png`),
    });
    await schedules.getByRole("button", { name: "Save disabled", exact: true }).click();
    await expect(schedules.getByText(name, { exact: true })).toBeVisible();
    let rule = (await read(page, base)).items.find((item: { name: string }) => item.name === name);
    expect(rule).toMatchObject({ enabled: false, schedule: { kind: "weekly", weekday: 5 } });
    // Keep the Friday contract above, then choose today's weekday so an actual due run is exercised.
    await controls.getByRole("button", { name: "Edit", exact: true }).click();
    await schedules.getByLabel("Weekday", { exact: true }).selectOption(String(new Date().getUTCDay() || 7));
    await schedules.getByRole("button", { name: "Save disabled", exact: true }).click();
    const countBefore = (await cards()).length;
    await controls.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(schedules.getByText(/Preview finished without saving/)).toBeVisible();
    expect((await cards()).length).toBe(countBefore);
    rule = (await read(page, base)).items.find((item: { name: string }) => item.name === name);
    expect((await read(page, `${base}/${rule.id}/runs`)).items).toHaveLength(0);
    await controls.getByRole("button", { name: "Enable reviewed version", exact: true }).click();
    await expect(controls.getByRole("button", { name: "Run if due", exact: true })).toBeEnabled();
    await controls.getByRole("button", { name: "Run if due", exact: true }).click();
    await expect(schedules.getByText(/Actions applied: 1/)).toBeVisible();
    await controls.getByRole("button", { name: "Run if due", exact: true }).click();
    await expect(schedules.getByText(/Actions applied: 0/)).toBeVisible();
    expect(
      (await cards()).filter((item: { title: string }) => item.title === `Acceptance generated ${width}`),
    ).toHaveLength(1);
    await controls.getByRole("button", { name: "Run log", exact: true }).click();
    await expect(schedules.getByRole("list", { name: "Run history" })).toContainText("Applied");
    await schedules.screenshot({
      style: ".appbar, .app-header { visibility: hidden !important; }",
      path: resolve(proof, `task-schedule-result-${width}.png`),
    });
    const logs = (await read(page, `${base}/${rule.id}/runs`)).items;
    expect(logs).toHaveLength(1);
    await controls.getByRole("button", { name: "Disable", exact: true }).click();
    await page.goto(`/spaces/${space.slug}?tab=tickets`);
    await page.getByText("Batch absences and dates", { exact: true }).click();
    const batch = page.locator(".ui-card").filter({ has: page.getByText("Batch absences and dates", { exact: true }) });
    const people = (await read(page, "/api/v1/absence/people")).items.slice(0, 3);
    expect(people).toHaveLength(3);
    await batch.getByLabel("First day for new rows", { exact: true }).fill("2027-01-04");
    await batch.getByLabel("Last day for new rows", { exact: true }).fill("2027-01-06");
    for (const person of people) {
      await batch.getByLabel("Add person", { exact: true }).selectOption(person.id);
      await batch.getByRole("button", { name: "Add row", exact: true }).click();
    }
    await expect(batch.locator("fieldset")).toHaveCount(3);
    await batch.locator("fieldset").nth(1).getByLabel("First day", { exact: true }).fill("2027-01-05");
    await batch.locator("fieldset").nth(1).getByLabel("Last day", { exact: true }).fill("2027-01-08");
    await batch.locator("fieldset").nth(2).getByLabel("First day", { exact: true }).fill("2027-01-07");
    await batch.locator("fieldset").nth(2).getByLabel("Last day", { exact: true }).fill("2027-01-09");
    await expect(batch.getByRole("button", { name: "Apply reviewed batch", exact: true })).toBeDisabled();
    await batch.getByRole("button", { name: "Preview the whole batch", exact: true }).click();
    await expect(batch.getByText(/Rows validated: 3/)).toBeVisible();
    const batchBefore = (await cards()).length;
    await batch.screenshot({
      style: ".appbar, .app-header { visibility: hidden !important; }",
      path: resolve(proof, `task-absence-preview-${width}.png`),
    });
    await batch.getByRole("button", { name: "Apply reviewed batch", exact: true }).click();
    await expect(batch.getByText(/Batch applied: 3/)).toBeVisible();
    const keys = await batch.locator('div[role="status"] a').allTextContents();
    expect(keys).toHaveLength(3);
    const created = await Promise.all(keys.map((key) => read(page, "/api/v1/tickets/" + key.trim())));
    expect((await cards()).length).toBe(batchBefore + 3);
    expect(created.map((item) => [item.startDate, item.endDate])).toEqual([
      ["2027-01-04", "2027-01-06"],
      ["2027-01-05", "2027-01-08"],
      ["2027-01-07", "2027-01-09"],
    ]);
    await batch.getByRole("button", { name: "Apply reviewed batch", exact: true }).click();
    expect((await cards()).length).toBe(batchBefore + 3);
    await batch.getByLabel("First day for new rows", { exact: true }).fill("2027-01-01");
    await batch.getByLabel("Last day for new rows", { exact: true }).fill("2027-01-31");
    await batch.getByText("Save an absence period filter", { exact: true }).click();
    await batch.getByLabel("Filter name", { exact: true }).fill(`Vacations 2027 ${width}`);
    await batch.getByRole("button", { name: "Save filter", exact: true }).click();
    await expect
      .poll(async () =>
        (await read(page, "/api/v1/filters")).items.some(
          (item: { name: string }) => item.name === `Vacations 2027 ${width}`,
        ),
      )
      .toBe(true);
    await batch.getByLabel("Operation", { exact: true }).selectOption("dates");
    await batch.getByRole("button", { name: "Text", exact: true }).click();
    await batch
      .getByRole("textbox", { name: "TQL query", exact: true })
      .fill(keys.map((key) => `key = ${key.trim()}`).join(" or "));
    await batch.getByRole("button", { name: "Load absences by filter", exact: true }).click();
    await expect(batch.locator("fieldset")).toHaveCount(created.length);
    await batch.getByLabel("First day for new rows", { exact: true }).fill("2027-01-07");
    await batch.getByLabel("Last day for new rows", { exact: true }).fill("2027-01-10");
    await batch.getByRole("button", { name: "Set dates on all rows", exact: true }).click();
    await batch.getByRole("button", { name: "Preview the whole batch", exact: true }).click();
    await expect(batch.getByText(/Rows validated: 3/)).toBeVisible();
    await batch.getByRole("button", { name: "Apply reviewed batch", exact: true }).click();
    await expect(batch.getByRole("button", { name: "Undo date changes", exact: true })).toBeVisible();
    for (const item of created)
      expect(await read(page, "/api/v1/tickets/" + item.key)).toMatchObject({
        startDate: "2027-01-07",
        endDate: "2027-01-10",
      });
    await batch.screenshot({
      style: ".appbar, .app-header { visibility: hidden !important; }",
      path: resolve(proof, `task-absence-shift-${width}.png`),
    });
    await batch.getByRole("button", { name: "Undo date changes", exact: true }).click();
    await expect(batch.getByRole("button", { name: "Undo date changes", exact: true })).toBeDisabled();
    for (const item of created)
      expect(await read(page, "/api/v1/tickets/" + item.key)).toMatchObject({
        startDate: item.startDate,
        endDate: item.endDate,
      });

    // Complete the same three expired absences through a date-field rule configured entirely in UI.
    await batch.getByRole("button", { name: "Load absences by filter", exact: true }).click();
    await batch.getByLabel("First day for new rows", { exact: true }).fill("2026-12-20");
    await batch.getByLabel("Last day for new rows", { exact: true }).fill("2026-12-22");
    await batch.getByRole("button", { name: "Set dates on all rows", exact: true }).click();
    await batch.getByRole("button", { name: "Preview the whole batch", exact: true }).click();
    await expect(batch.getByText(/Rows validated: 3/)).toBeVisible();
    await batch.getByRole("button", { name: "Apply reviewed batch", exact: true }).click();
    await expect(batch.getByRole("button", { name: "Undo date changes", exact: true })).toBeEnabled();
    await page.goto(`/spaces/${space.slug}?tab=settings`);
    await schedules.getByRole("button", { name: "Add schedule", exact: true }).click();
    await schedules.getByLabel("Rule name", { exact: true }).fill(`Complete absences ${width}`);
    controls = schedules
      .locator(":scope > div")
      .filter({ has: page.getByText(`Complete absences ${width}`, { exact: true }) });
    await schedules.getByLabel("Trigger", { exact: true }).selectOption("date_field");
    await schedules.getByLabel("Hour", { exact: true }).fill("0");
    await schedules.getByLabel("Minute", { exact: true }).fill("0");
    await schedules.getByLabel("Date field", { exact: true }).selectOption("endDate");
    await schedules.getByLabel("Days after date", { exact: true }).fill("1");
    await schedules.getByLabel("Action", { exact: true }).selectOption("transition");
    await schedules.getByLabel("Ticket type", { exact: true }).selectOption("type-absence");
    await schedules.getByRole("button", { name: "Text", exact: true }).click();
    await schedules
      .getByRole("textbox", { name: "TQL query", exact: true })
      .fill(keys.map((key) => `key = ${key.trim()}`).join(" or "));
    await schedules.getByLabel("Target status", { exact: true }).selectOption("status-absence-done");
    await schedules.getByLabel("Transition outcome (if needed)", { exact: true }).fill("done");
    await schedules.getByRole("button", { name: "Save disabled", exact: true }).click();
    await controls.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(schedules.getByText(/Preview finished without saving/)).toBeVisible();
    await controls.getByRole("button", { name: "Enable reviewed version", exact: true }).click();
    await controls.getByRole("button", { name: "Run if due", exact: true }).click();
    await expect(schedules.getByText(/Actions applied: 3/)).toBeVisible();
    for (const item of created)
      expect(await read(page, "/api/v1/tickets/" + item.key)).toMatchObject({
        statusId: "status-absence-done",
        endDate: "2026-12-22",
      });
    await controls.getByRole("button", { name: "Run if due", exact: true }).click();
    await expect(schedules.getByText(/Actions applied: 0/)).toBeVisible();
    await controls.getByRole("button", { name: "Run log", exact: true }).click();
    await expect(schedules.getByRole("list", { name: "Run history" }).locator("li")).toHaveCount(3);
    await schedules.screenshot({
      style: ".appbar, .app-header { visibility: hidden !important; }",
      path: resolve(proof, `task-schedule-absence-completion-${width}.png`),
    });
    await controls.getByRole("button", { name: "Disable", exact: true }).click();
    const dashResponse = await page.request.get("/api/v1/integrations/yourdash/people");
    expect([401, 503]).toContain(dashResponse.status());
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    mkdirSync(resolve("evidence"), { recursive: true });
    writeFileSync(
      resolve("evidence", `aos-schedule-absence-${width}.json`),
      JSON.stringify(
        {
          width,
          rule,
          logs,
          absenceKeys: keys,
          people: people.map((p: { id: string }) => p.id),
          datesRestored: true,
          completedAbsences: 3,
          dashStatus: dashResponse.status(),
        },
        null,
        2,
      ),
    );
  });
