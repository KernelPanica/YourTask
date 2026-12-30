import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import Database from "better-sqlite3";
import type { Board, Ticket } from "@yourtask/contracts";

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
async function login(page: Page, name: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill(name);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (name === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
  await api(page, "PATCH", "/api/v1/me", { locale: "en" });
}
const shared = (page: Page) => page.getByRole("region", { name: "Shared board filters", exact: true });
const editorFor = (page: Page) => page.getByRole("dialog", { name: "New shared filter" });
async function newFilter(page: Page) {
  await shared(page).getByRole("button", { name: "Shared filters", exact: true }).click();
  await shared(page).getByRole("button", { name: "New filter", exact: true }).click();
}
const keys = (page: Page) =>
  page
    .locator("[data-board-key]")
    .evaluateAll((nodes) => [...new Set(nodes.map((n) => n.getAttribute("data-board-key")))].sort());
async function condition(page: Page, field: string, operator?: string, value?: string) {
  const editor = editorFor(page);
  await editor.getByRole("button", { name: "condition", exact: true }).click();
  const form = editor.getByRole("group", { name: "Condition", exact: true });
  await form.getByLabel("Field", { exact: true }).selectOption(field);
  if (operator) await form.getByLabel("Operator", { exact: true }).selectOption(operator);
  if (value)
    await form.getByLabel(operator === "in" ? "Values, comma-separated" : "Value", { exact: true }).fill(value);
  await form.getByRole("button", { name: "Save", exact: true }).click();
}

test("ST18 combined PM/member board selection, two teams, streams, due, shared/reset, age/WIP and keyboard search", async ({
  page: admin,
  browser,
  baseURL,
}) => {
  test.setTimeout(180000);
  const defaultFixture = resolve(import.meta.dirname, "../test-results/e2e-data");
  const fixtureDirectory = process.env.YOURTASK_E2E_DATA_DIR ?? defaultFixture;
  // Direct temporal seeding is permitted only in this test's explicit disposable database.
  expect(fixtureDirectory === defaultFixture || /^\/tmp\/yourtask-st18-/.test(fixtureDirectory)).toBe(true);
  await login(admin, "admin");
  const people = (
    await api<{ items: { id: string; catalog?: { username?: string } }[] }>(admin, "GET", "/api/v1/people")
  ).items;
  const person = (name: string) => people.find((p) => p.catalog?.username === name)!.id;
  await api(admin, "POST", "/api/v1/access/grants", {
    subject: { kind: "person", id: person("anna") },
    place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
    profileId: "profile-team-pm",
  });
  const teams = [];
  for (const key of ["FILTERFTONE", "FILTERFTTWO", "FILTERFTOTHER"])
    teams.push(
      await api<{ id: string }>(admin, "POST", "/api/v1/feature-teams", {
        name: key,
        key,
        pmId: person("anna"),
        memberIds: [person("ben")],
      }),
    );
  const guilds = [];
  for (const key of ["FILTERGUILDONE", "FILTERGUILDTWO"])
    guilds.push(await api<{ id: string }>(admin, "POST", "/api/v1/guilds", { name: key, key }));
  const cards: Ticket[] = [];
  for (let i = 0; i < 6; i++) {
    let ticket = await api<Ticket>(admin, "POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId: i === 4 ? "type-task" : "type-story",
      title: `ST18 fixture ${i}`,
    });
    ticket = await api<Ticket>(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
      version: ticket.version,
      values: {
        team: teams[i === 2 ? 2 : i % 2]!.id,
        stream: guilds.map((g) => g.id),
        due_date: i === 3 ? "2030-02-01" : "2030-01-01",
      },
      people: { assigneeIds: [person("ben")] },
    });
    if (i === 5)
      ticket = await api<Ticket>(admin, "PUT", `/api/v1/tickets/${ticket.key}/visibility`, {
        version: ticket.version,
        visibility: "hidden",
        allow: [],
      });
    cards.push(ticket);
  }
  await api(admin, "PATCH", "/api/v1/spaces/space-production", { agingDays: 2, waitingAgingDays: 5 });
  const db = new Database(resolve(fixtureDirectory!, "yourtask.db"));
  try {
    db.prepare("UPDATE users SET wip_limit=1 WHERE id=?").run(person("ben"));
    for (const [index, ticket] of cards.slice(0, 2).entries())
      db.prepare("UPDATE tickets SET status_id='status-story-creation',status_changed_at=? WHERE id=?").run(
        Date.now() - (index === 0 ? 3 * 86400000 : 1000),
        ticket.id,
      );
  } finally {
    db.close();
  }
  const contexts = await Promise.all([browser.newContext({ baseURL }), browser.newContext({ baseURL })]);
  const [pm, member] = await Promise.all(contexts.map((context) => context.newPage()));
  try {
    await login(pm!, "anna");
    await login(member!, "ben");
    const baseQuery = `key in (${cards.map((card) => JSON.stringify(card.key)).join(", ")})`;
    const board = await api<Board>(pm!, "POST", "/api/v1/boards", {
      name: "ST18 combined",
      spaceId: "space-production",
      query: baseQuery,
    });
    const url = `/boards/${board.id}?density=compact&detail=1`;
    await pm!.goto(url);
    await member!.goto(url);
    await expect
      .poll(() => keys(member!))
      .toEqual(
        cards
          .slice(0, 5)
          .map((c) => c.key)
          .sort(),
      );
    await newFilter(pm!);
    await editorFor(pm!).getByLabel("Shared filter name", { exact: true }).fill("Two FTs release selection");
    await condition(pm!, "team", "in", "FILTERFTONE, FILTERFTTWO");
    await condition(pm!, "type", "=", "Story");
    await condition(pm!, "due", "<=", "2030-01-31");
    await condition(pm!, "stream", "in", "FILTERGUILDONE, FILTERGUILDTWO");
    await editorFor(pm!).getByRole("button", { name: "Text", exact: true }).click();
    const query = await editorFor(pm!).getByLabel("TQL query", { exact: true }).inputValue();
    expect(query).toContain("team in (FILTERFTONE, FILTERFTTWO)");
    expect(query).toContain("stream in (FILTERGUILDONE, FILTERGUILDTWO)");
    await editorFor(pm!).getByText("TQL reference", { exact: true }).click();
    await expect(editorFor(pm!).getByText("aged() or overloaded()", { exact: true })).toBeVisible();
    await editorFor(pm!).getByText("TQL reference", { exact: true }).click();
    await editorFor(pm!).getByRole("button", { name: "Create shared filter", exact: true }).click();
    const filter = shared(member!).getByRole("button", { name: "Two FTs release selection", exact: true });
    await expect(filter).toBeVisible({ timeout: 20000 });
    await filter.click();
    await expect
      .poll(() => keys(member!))
      .toEqual(
        cards
          .slice(0, 2)
          .map((c) => c.key)
          .sort(),
      );
    await expect(
      member!.locator(`[data-board-key='${cards[0]!.key}']`).getByText("Aged in status", { exact: true }),
    ).toBeVisible();
    await expect(
      member!.locator(`[data-board-key='${cards[1]!.key}']`).getByText("Aged in status", { exact: true }),
    ).toHaveCount(0);
    expect((await api<{ board: Board }>(member!, "GET", `/api/v1/boards/${board.id}`)).board.query).toBe(baseQuery);
    mkdirSync("output/playwright", { recursive: true });
    await member!.screenshot({ path: "output/playwright/st18-two-teams-shared.png", fullPage: true });
    await filter.click();
    await expect
      .poll(() => keys(member!))
      .toEqual(
        cards
          .slice(0, 5)
          .map((c) => c.key)
          .sort(),
      );
    await member!.getByRole("button", { name: "Filters", exact: true }).click();
    const dialog = member!.getByRole("dialog", { name: "Filters", exact: true });
    await expect(dialog.locator("code.board-query-value")).toHaveText(baseQuery);
    await dialog.getByLabel("Refine:", { exact: true }).fill(query + " and aged()");
    await dialog.getByRole("button", { name: "Save filter", exact: true }).click();
    await dialog.getByLabel("Save as", { exact: true }).fill("My ST18 aged selection");
    await dialog.getByRole("button", { name: "Save filter", exact: true }).click();
    await expect(dialog.getByRole("status")).toContainText("My ST18 aged selection");
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => keys(member!)).toEqual([cards[0]!.key]);
    const overloaded = await api<{ items: Ticket[] }>(
      member!,
      "GET",
      "/api/v1/search?q=" + encodeURIComponent(baseQuery + " and overloaded()"),
    );
    expect(overloaded.items.map((c) => c.key).sort()).toEqual(
      cards
        .slice(0, 2)
        .map((c) => c.key)
        .sort(),
    );
    await member!.getByRole("button", { name: "Filters", exact: true }).click();
    await dialog.getByRole("button", { name: "Clear refinement", exact: true }).click();
    await member!.keyboard.press("Escape");
    await expect
      .poll(() => keys(member!))
      .toEqual(
        cards
          .slice(0, 5)
          .map((c) => c.key)
          .sort(),
      );
    await member!.getByRole("button", { name: "Filters", exact: true }).click();
    await dialog.getByLabel("Saved filters", { exact: true }).selectOption({ label: "My ST18 aged selection" });
    await expect(dialog.getByLabel("Refine:", { exact: true })).toHaveValue(query + " and aged()");
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => keys(member!)).toEqual([cards[0]!.key]);
    await member!.getByRole("button", { name: "Filters", exact: true }).click();
    await dialog.getByRole("button", { name: "Clear refinement", exact: true }).click();
    await member!.keyboard.press("Escape");
    await expect
      .poll(() => keys(member!))
      .toEqual(
        cards
          .slice(0, 5)
          .map((card) => card.key)
          .sort(),
      );
    await newFilter(pm!);
    await editorFor(pm!).getByRole("button", { name: "Text", exact: true }).click();
    await editorFor(pm!).getByLabel("TQL query", { exact: true }).fill("staus = Done");
    await expect(editorFor(pm!).getByRole("alert")).toContainText("status");
    await expect(editorFor(pm!).getByRole("alert").locator("mark")).toHaveText("staus");
    await member!.keyboard.press("Control+k");
    const palette = member!.getByRole("dialog", { name: "Command line", exact: true });
    await palette.getByLabel("Search or command", { exact: true }).fill(cards[0]!.key);
    await expect(palette.getByRole("listbox").getByRole("option").first()).toContainText(cards[0]!.key);
    await palette.getByLabel("Search or command", { exact: true }).press("Enter");
    await expect(member!).toHaveURL(new RegExp(`/tickets/${cards[0]!.key}$`));
    await expect(member!.getByRole("heading", { name: cards[0]!.title, exact: true })).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
