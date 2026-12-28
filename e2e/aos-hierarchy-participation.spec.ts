import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import type { Board, BoardView, Me, SharedWorkView, Space, Ticket, TicketTree } from "@yourtask/contracts";
const output = resolve("../engineering/output/aos-acceptance");
async function login(page: Page) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
}
for (const width of [1366, 390])
  test(`ST07/08 hierarchy, explicit participation and board return ${width}`, async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width, height: 900 });
    await login(page);
    const api = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
      const me = (await (await page.request.get("/api/v1/me")).json()) as Me;
      const response = await page.request.fetch(path, {
        method,
        headers: { "x-yourtask-csrf": me.csrfToken },
        ...(data === undefined ? {} : { data }),
      });
      expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBeTruthy();
      return response.status() === 204 ? (undefined as T) : response.json();
    };
    await api("PATCH", "/api/v1/me", { locale: "en" });
    const spaces = await api<{ items: Space[] }>("GET", "/api/v1/spaces"),
      space = spaces.items.find((s) => s.id === "space-production")!;
    const create = async (title: string, parentKey?: string, team?: string) => {
      const ticket = await api<Ticket>("POST", "/api/v1/tickets", {
        spaceId: space.id,
        typeId: "type-task",
        title,
        ...(parentKey ? { parentKey } : {}),
      });
      return team
        ? api<Ticket>("PATCH", `/api/v1/tickets/${ticket.key}`, { version: ticket.version, values: { team } })
        : ticket;
    };
    const fresh = (key: string) => api<Ticket>("GET", `/api/v1/tickets/${key}`);
    const teams = [];
    for (const name of [`Synthetic FT1 ${width}`, `Synthetic FT2 ${width}`])
      teams.push(await api<{ id: string }>("POST", "/api/v1/feature-teams", { name }));
    const parent = await create(`Hierarchy parent ${width}`);
    const children = [];
    for (let i = 1; i <= 21; i++)
      children.push(await create(`Hierarchy child ${width} ${i}`, parent.key, i === 1 ? teams[0]!.id : undefined));
    let shared = await api<SharedWorkView>("GET", `/api/v1/tickets/${parent.key}/shared`);
    expect(shared.explicitlyShared).toBe(false);
    expect(shared.ticket.values.team).toBeUndefined();
    const chain = [await create(`Depth 1 ${width}`)];
    for (let i = 2; i <= 6; i++) chain.push(await create(`Depth ${i} ${width}`, chain.at(-1)!.key));
    await api("POST", `/api/v1/tickets/${chain.at(-1)!.key}/parents`, { parentKey: parent.key });
    const tree = await api<TicketTree>("GET", `/api/v1/tree?rootKey=${chain[0]!.key}`);
    expect(Object.keys(tree.nodes)).toHaveLength(6);
    const cycle = await page.request.post(`/api/v1/tickets/${chain[0]!.key}/parents`, {
      headers: { "x-yourtask-csrf": (await api<Me>("GET", "/api/v1/me")).csrfToken },
      data: { parentKey: chain.at(-1)!.key },
    });
    expect(cycle.status()).toBe(422);
    expect((await cycle.json()).code).toBe("hierarchy_cycle");
    await page.goto(`/tickets/${parent.key}`);
    await expect(page.getByRole("heading", { name: "Team participation", exact: true })).toBeVisible();
    expect((await fresh(parent.key)).values.team).toBeUndefined();
    const relations = page.locator(".relations");
    const childrenList = relations.getByRole("list", { name: /Children/ });
    await expect(childrenList.locator(":scope > li")).toHaveCount(5);
    const toggle = relations.getByRole("button", { name: "Show all (22)", exact: true });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await relations.getByRole("textbox", { name: /Search:.*Children/ }).fill(`Hierarchy child ${width} 21`);
    await expect(childrenList.locator(":scope > li")).toHaveCount(1);
    await expect(childrenList).toContainText(children[20]!.key);
    mkdirSync(output, { recursive: true });
    await relations.screenshot({
      path: resolve(output, `task-hierarchy-search-${width}.png`),
      style: ".appbar,.app-header {visibility:hidden!important}",
    });
    await page.getByRole("button", { name: "Teams and coordinator", exact: true }).click();
    // The explicit teams are configured with the UI's native checkbox picker.
    const form = page.getByRole("form", { name: "Teams and coordinator" });
    for (const team of teams) {
      const name = team.id === teams[0]!.id ? `Synthetic FT1 ${width}` : `Synthetic FT2 ${width}`;
      await form.getByLabel(name, { exact: true }).check();
    }
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Shared task", exact: true })).toBeVisible();
    shared = await api<SharedWorkView>("GET", `/api/v1/tickets/${parent.key}/shared`);
    expect(shared.explicitlyShared).toBe(true);
    expect(shared.manualTeamIds).toHaveLength(2);
    const owned = await create(`Owned FT1 ${width}`, undefined, teams[0]!.id);
    const ownChild = await create(`Owned child ${width}`, owned.key, teams[0]!.id);
    const childBefore = await fresh(ownChild.key);
    const fields = await api<{ items: { key: string; name: string }[] }>("GET", "/api/v1/fields");
    const teamField = fields.items.find((field) => field.key === "team")!;
    await page.goto(`/tickets/${owned.key}`);
    const properties = page.locator(".ticket-properties");
    await expect(properties.getByLabel(teamField.name, { exact: true })).toBeVisible();
    await expect(
      properties.locator(".ticket-property__editor > .ticket-property__label").filter({ hasText: teamField.name }),
    ).toBeVisible();
    await properties.getByLabel(teamField.name, { exact: true }).selectOption(teams[1]!.id);
    await properties.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await fresh(owned.key)).values.team).toBe(teams[1]!.id);
    const moved = await fresh(owned.key);
    await properties.screenshot({
      path: resolve(output, `task-team-transfer-${width}.png`),
      style: ".appbar,.app-header {visibility:hidden!important}",
    });
    expect(moved.id).toBe(owned.id);
    expect(await fresh(ownChild.key)).toEqual(childBefore);
    const board = await api<Board>("POST", "/api/v1/boards", {
      name: `Hierarchy context ${width}`,
      spaceId: space.id,
      query: `key = ${parent.key} or key = ${children[0]!.key}`,
    });
    const boardUrl = `/boards/${board.id}?density=compact&detail=1`;
    await page.goto(boardUrl);
    const parentCard = page.locator(`[data-board-key="${parent.key}"]`);
    const summary = parentCard.locator(".board-shared-summary");
    await expect(summary.getByRole("list", { name: "Team parts", exact: true }).locator(":scope > li")).toHaveCount(5);
    await summary.getByRole("button", { name: "Show all (22)", exact: true }).click();
    await summary.getByRole("textbox", { name: "Search: Team parts", exact: true }).fill(`Hierarchy child ${width} 21`);
    await expect(summary.getByRole("list", { name: "Team parts", exact: true }).locator(":scope > li")).toHaveCount(1);
    await parentCard.getByRole("button", { name: "Children: 22", exact: true }).click();
    const popover = parentCard.locator(".board-relation-list");
    await expect(popover.getByRole("list", { name: "Children", exact: true }).locator(":scope > li")).toHaveCount(5);
    await popover.getByRole("button", { name: "Show all (22)", exact: true }).click();
    await popover.getByRole("textbox", { name: "Search: Children", exact: true }).fill(`Hierarchy child ${width} 21`);
    await expect(popover.getByRole("list", { name: "Children", exact: true }).locator(":scope > li")).toHaveCount(1);
    await parentCard.screenshot({
      path: resolve(output, `task-hierarchy-board-search-${width}.png`),
      style: ".appbar,.app-header {visibility:hidden!important}",
    });
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    const card = page.locator(`[data-board-key="${children[0]!.key}"]`);
    await card.locator('[data-board-ticket-link="title"]').click();
    const drawer = page.getByRole("dialog", { name: "Ticket", exact: true });
    await drawer.getByRole("button", { name: "Open full page", exact: true }).click();
    await page.locator(".relations").getByRole("link", { name: parent.key, exact: true }).click();
    await expect(page.locator(".ticket-header h1")).toHaveText(parent.title);
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(new URL(boardUrl, page.url()).href);
    await expect(card).toBeVisible();
    await page.screenshot({ path: resolve(output, `task-hierarchy-board-return-${width}.png`) });
    const branch = [await create(`Move branch ${width}`)];
    for (let i = 1; i < 50; i++)
      branch.push(await create(`Move node ${width} ${i}`, branch[Math.floor((i - 1) / 3)]!.key));
    const target = await create(`Move destination ${width}`);
    await page.goto(`/spaces/${space.slug}/tree`);
    await page.getByRole("checkbox", { name: `Select ${branch[0]!.key}`, exact: true }).check();
    await page.getByLabel("Move under", { exact: true }).fill(target.key);
    const response = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/tickets/move",
    );
    await page.getByRole("button", { name: "Move", exact: true }).click();
    expect((await response).ok()).toBeTruthy();
    const movedTree = await api<TicketTree>("GET", `/api/v1/tree?rootKey=${target.key}`);
    expect(new Set(Object.values(movedTree.nodes).map((n) => n.key))).toEqual(
      new Set([target.key, ...branch.map((t) => t.key)]),
    );
    const deleted = await api<{ batchId: string }>("POST", "/api/v1/tickets/trash", {
      keys: [target.key],
      children: "keep",
    });
    await api("POST", "/api/v1/trash/restore", { batchId: deleted.batchId });
    expect((await fresh(target.key)).relations.children).toMatchObject([{ key: branch[0]!.key }]);
    await page.goto(`/spaces/${space.slug}/tree?root=${target.key}`);
    await page.screenshot({ path: resolve(output, `task-hierarchy-move-restored-${width}.png`) });
    const boardState = await api<BoardView>("GET", `/api/v1/boards/${board.id}`);
    expect(boardState.cards.filter((c) => c.id === parent.id)).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    mkdirSync(resolve("evidence"), { recursive: true });
    writeFileSync(
      resolve("evidence", `aos-hierarchy-participation-${width}.json`),
      JSON.stringify(
        {
          width,
          depth: 6,
          parents: (await fresh(chain.at(-1)!.key)).relations.parents,
          childCount: 22,
          movedUnique: 51,
          ownerUnchanged: true,
          boardContext: true,
          restored: true,
        },
        null,
        2,
      ),
    );
  });
