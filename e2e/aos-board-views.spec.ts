import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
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
}
const shared = (page: Page) => page.getByRole("region", { name: "Shared board filters", exact: true });
const hierarchy = (page: Page) => page.getByRole("region", { name: "Board hierarchy", exact: true });
async function openHierarchy(page: Page) {
  const advanced = page.locator(".board-hierarchy-views__advanced");
  if (!(await advanced.evaluate((el) => (el as HTMLDetailsElement).open)))
    await advanced.locator(":scope > summary").click();
}
async function keys(page: Page) {
  return page
    .locator("[data-board-key]")
    .evaluateAll((nodes) => [...new Set(nodes.map((n) => n.getAttribute("data-board-key")))].sort());
}
async function shot(page: Page, name: string, width: number) {
  const directory = resolve("../engineering/output/aos-acceptance");
  mkdirSync(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve(directory, `task-views-${name}-${width}.png`), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}
for (const width of [1366, 390])
  test(`two ordinary users share filters and hierarchy without changing tickets at ${width}px`, async ({
    page: admin,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180000);
    await login(admin, "admin");
    const people = (
      await api<{ items: { id: string; catalog?: { username?: string } }[] }>(admin, "GET", "/api/v1/people")
    ).items;
    const annaId = people.find((p) => p.catalog?.username === "anna")!.id;
    await api(admin, "POST", "/api/v1/access/grants", {
      subject: { kind: "person", id: annaId },
      place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
      profileId: "profile-team-pm",
    });
    const team1 = await api<{ id: string; name: string }>(admin, "POST", "/api/v1/feature-teams", {
      name: `Views FT1 ${width}`,
      pmId: annaId,
      memberIds: [],
    });
    const team2 = await api<{ id: string; name: string }>(admin, "POST", "/api/v1/feature-teams", {
      name: `Views FT2 ${width}`,
      memberIds: [],
    });
    const cards: Ticket[] = [];
    async function create(type: string, title: string, parent?: Ticket, team?: string) {
      let ticket = await api<Ticket>(admin, "POST", "/api/v1/tickets", {
        typeId: `type-${type}`,
        spaceId: "space-production",
        title,
        ...(parent ? { parentKey: parent.key } : {}),
      });
      if (team)
        ticket = await api<Ticket>(admin, "PATCH", `/api/v1/tickets/${ticket.key}`, {
          version: ticket.version,
          values: { team },
        });
      cards.push(ticket);
      return ticket;
    }
    const goal = await create("goal", `Views ${width}: release goal`);
    const epic = await create("epic", `Views ${width}: epic`, goal);
    const story = await create("story", `Views ${width}: story`, epic);
    const task = await create("task", `Views ${width}: FT1 task`, story, team1.id);
    const sub = await create("task", `Views ${width}: nested task`, task, team1.id);
    const leaf = await create("task", `Views ${width}: sixth level`, sub, team1.id);
    const directTask = await create("task", `Views ${width}: direct task`, goal, team2.id);
    const request = await create("request", `Views ${width}: direct request`, goal, team2.id);
    await api(admin, "POST", `/api/v1/tickets/${leaf.key}/parents`, { parentKey: epic.key });
    const cycleMe = await (await admin.request.get("/api/v1/me")).json();
    const cycle = await admin.request.post(`/api/v1/tickets/${goal.key}/parents`, {
      headers: { "x-yourtask-csrf": cycleMe.csrfToken },
      data: { parentKey: leaf.key },
    });
    expect(cycle.status()).toBe(422);
    const baseQuery = `key in (${cards.map((c) => JSON.stringify(c.key)).join(", ")})`;
    const creator = await browser.newPage({ baseURL, viewport: { width, height: 900 } });
    const colleague = await browser.newPage({ baseURL, viewport: { width, height: 900 } });
    try {
      await login(creator, "anna");
      await login(colleague, "ben");
      expect((await api<{ user: { role: string } }>(creator, "GET", "/api/v1/me")).user.role).toBe("member");
      expect((await api<{ user: { role: string } }>(colleague, "GET", "/api/v1/me")).user.role).toBe("member");
      const first = await api<Board>(creator, "POST", "/api/v1/boards", {
        name: `General views ${width}`,
        spaceId: "space-production",
        query: baseQuery,
      });
      const second = await api<Board>(creator, "POST", "/api/v1/boards", {
        name: `Second views ${width}`,
        spaceId: "space-production",
        query: baseQuery,
      });
      const firstUrl = `/boards/${first.id}?density=compact&detail=1`;
      await creator.goto(firstUrl);
      await colleague.goto(firstUrl);
      await expect.poll(() => keys(colleague)).toEqual(cards.map((c) => c.key).sort());
      const original = await api<Ticket>(colleague, "GET", `/api/v1/tickets/${leaf.key}`);
      const history = await api<unknown>(colleague, "GET", `/api/v1/tickets/${leaf.key}/history`);
      await shared(creator).getByText("Manage shared filters", { exact: true }).click();
      await shared(creator).getByLabel("Shared filter name", { exact: true }).fill(`FT#1 ${width}`);
      await shared(creator).getByRole("button", { name: "Text", exact: true }).click();
      const query = shared(creator).getByLabel("TQL query", { exact: true });
      await query.fill("tea");
      await expect(shared(creator).getByRole("listbox")).toBeVisible();
      await query.press("Tab");
      await expect(query).toHaveValue(/^team/);
      await query.fill(`team = "${team1.id}"`);
      await shared(creator).getByLabel("Shared filter name", { exact: true }).focus();
      await shot(creator, "filter-editor", width);
      await shared(creator).getByRole("button", { name: "Create shared filter", exact: true }).click();
      // The second tab stays open: observe actual cross-user update, no reload/API seeding.
      await expect(shared(colleague).getByRole("button", { name: `FT#1 ${width}`, exact: true })).toBeVisible({
        timeout: 20000,
      });
      const filterButton = shared(colleague).getByRole("button", { name: `FT#1 ${width}`, exact: true });
      await filterButton.click();
      await expect(filterButton).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => keys(colleague)).toEqual([task.key, sub.key, leaf.key].sort());
      await shot(colleague, "shared-applied", width);
      await filterButton.click();
      await expect.poll(() => keys(colleague)).toEqual(cards.map((c) => c.key).sort());
      await expect(filterButton).toHaveAttribute("aria-pressed", "false");
      // Edit in the source board; a colleague sees and applies the same saved definition.
      await shared(creator).getByRole("button", { name: "Edit", exact: true }).click();
      await shared(creator).getByLabel("TQL query", { exact: true }).fill(`team = "${team2.id}"`);
      const updatedInColleague = colleague.waitForResponse(async (response) => {
        if (
          !response.url().endsWith(`/api/v1/boards/${first.id}/shared-filters`) ||
          response.request().method() !== "GET"
        )
          return false;
        return (await response.json()).items[0]?.query === `team = "${team2.id}"`;
      });
      await shared(creator).getByRole("button", { name: "Save changes", exact: true }).click();
      await updatedInColleague;
      await expect
        .poll(
          async () =>
            (await api<{ items: { query: string }[] }>(colleague, "GET", `/api/v1/boards/${first.id}/shared-filters`))
              .items[0]?.query,
        )
        .toBe(`team = "${team2.id}"`);
      await filterButton.click();
      await expect.poll(() => keys(colleague)).toEqual([directTask.key, request.key].sort());
      await filterButton.click();
      await creator.goto(`/boards/${second.id}`);
      await expect(shared(creator).getByRole("button", { name: `FT#1 ${width}`, exact: true })).toHaveCount(0);
      await shared(creator).getByText("Manage shared filters", { exact: true }).click();
      await shared(creator)
        .getByLabel("From the shared catalog", { exact: true })
        .selectOption({ label: `FT#1 ${width}` });
      await shared(creator).getByRole("button", { name: "Attach to board", exact: true }).click();
      await expect(shared(creator).getByRole("button", { name: `FT#1 ${width}`, exact: true })).toBeVisible();
      await expect(shared(creator).getByRole("button", { name: "Attach to board", exact: true })).toBeDisabled();
      await shared(creator)
        .getByRole("button", { name: `FT#1 ${width}`, exact: true })
        .click();
      await expect.poll(() => keys(creator)).toEqual([directTask.key, request.key].sort());
      await shot(creator, "manual-attachment", width);
      await creator.goto(firstUrl);
      const h = hierarchy(creator);
      await openHierarchy(creator);
      await h.getByText("Save a type set", { exact: true }).click();
      for (const preset of [
        { name: "Goals and epics", types: ["type-goal", "type-epic"], depth: "0" },
        { name: "Goal with one level", types: ["type-goal"], depth: "1" },
        { name: "Tasks and requests", types: ["type-task", "type-request"], depth: "0" },
      ]) {
        await h.getByLabel("View name", { exact: true }).fill(preset.name);
        await h.getByLabel("Root ticket types", { exact: true }).selectOption(preset.types);
        await h.getByLabel("Child depth (-1 means all)", { exact: true }).fill(preset.depth);
        await h.getByRole("button", { name: "Save", exact: true }).click();
        await expect(h.getByLabel("View name", { exact: true })).toHaveValue("");
      }
      await openHierarchy(creator);
      await h.getByText("Save a type set", { exact: true }).click();
      await h.getByLabel("Type set and depth", { exact: true }).selectOption({ label: "Goals and epics" });
      await expect.poll(() => keys(creator)).toEqual([goal.key, epic.key].sort());
      await openHierarchy(creator);
      await h.getByRole("button", { name: "Expand all children", exact: true }).click();
      await expect.poll(() => keys(creator)).toEqual(cards.map((c) => c.key).sort());
      await h.getByRole("button", { name: "Collapse all children", exact: true }).click();
      await expect.poll(() => keys(creator)).toEqual([goal.key, epic.key].sort());
      await h.getByLabel("Type set and depth", { exact: true }).selectOption({ label: "Goal with one level" });
      await expect.poll(() => keys(creator)).toEqual([goal.key, epic.key, directTask.key, request.key].sort());
      await h.getByLabel("Type set and depth", { exact: true }).selectOption({ label: "Tasks and requests" });
      const selectedKeys = [task.key, sub.key, leaf.key, directTask.key, request.key].sort();
      await expect.poll(() => keys(creator)).toEqual(selectedKeys);
      await shot(creator, "hierarchy", width);
      await shared(creator)
        .getByRole("button", { name: `FT#1 ${width}`, exact: true })
        .click();
      const filteredKeys = [directTask.key, request.key].sort();
      await expect.poll(() => keys(creator)).toEqual(filteredKeys);
      const returnUrl = creator.url();
      await creator.getByRole("button", { name: "Tree", exact: true }).click();
      await expect(creator).toHaveURL(/\/spaces\/production\/tree\?q=/);
      const tree = creator.getByRole("list", { name: "Ticket tree", exact: true });
      await expect(tree).toBeVisible();
      await expect(tree.locator(".tree-row__title")).toHaveCount(filteredKeys.length);
      await shot(creator, "tree", width);
      await creator.goBack();
      await expect(creator).toHaveURL(returnUrl);
      await expect(h.getByLabel("Type set and depth", { exact: true })).toHaveValue(/.+/);
      await expect.poll(() => keys(creator)).toEqual(filteredKeys);
      await creator.reload();
      await expect.poll(() => keys(creator)).toEqual(filteredKeys);
      await shared(creator)
        .getByRole("button", { name: `FT#1 ${width}`, exact: true })
        .click();
      await expect.poll(() => keys(creator)).toEqual(selectedKeys);
      // A depth override also survives reload, browser Back and a colleague opening the URL.
      await h.getByLabel("Type set and depth", { exact: true }).selectOption({ label: "Goal with one level" });
      await openHierarchy(creator);
      await h.getByRole("button", { name: "Expand all children", exact: true }).click();
      await expect.poll(() => keys(creator)).toEqual(cards.map((c) => c.key).sort());
      const expandedUrl = creator.url();
      expect(new URL(expandedUrl).searchParams.get("hierarchyDepth")).toBe("-1");
      await creator.getByRole("button", { name: "Tree", exact: true }).click();
      await expect(creator).toHaveURL(/\/tree\?q=/);
      await creator.goBack();
      await expect(creator).toHaveURL(expandedUrl);
      await expect.poll(() => keys(creator)).toEqual(cards.map((c) => c.key).sort());
      await colleague.goto(expandedUrl);
      await expect.poll(() => keys(colleague)).toEqual(cards.map((c) => c.key).sort());
      await openHierarchy(colleague);
      await hierarchy(colleague).getByRole("button", { name: "Collapse all children", exact: true }).click();
      await expect.poll(() => keys(colleague)).toEqual([goal.key]);
      await expect.poll(() => keys(creator)).toEqual(cards.map((c) => c.key).sort());
      await shot(creator, "expanded", width);
      await colleague.goto(`/boards/${second.id}`);
      const same = await api<Ticket>(colleague, "GET", `/api/v1/tickets/${leaf.key}`);
      expect({ key: same.key, id: same.id, statusId: same.statusId, version: same.version }).toEqual({
        key: original.key,
        id: original.id,
        statusId: original.statusId,
        version: original.version,
      });
      expect(await api(colleague, "GET", `/api/v1/tickets/${leaf.key}/history`)).toEqual(history);
      for (const id of [first.id, second.id])
        expect((await api<{ board: Board }>(colleague, "GET", `/api/v1/boards/${id}`)).board.query).toBe(baseQuery);
      writeFileSync(
        test.info().outputPath("board-views-proof.json"),
        JSON.stringify(
          {
            width,
            first: first.id,
            second: second.id,
            users: ["anna (PM)", "ben (member)"],
            selectedKeys,
            cycleStatus: cycle.status(),
            baseQuery,
            ticketIdentityPreserved: true,
          },
          null,
          2,
        ),
      );
    } finally {
      await creator.close();
      await colleague.close();
    }
  });
