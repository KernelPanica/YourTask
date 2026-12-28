import { expect, test, type Page } from "@playwright/test";
import type { AppNotification, Person, Space, Ticket } from "@yourtask/contracts";
import { mkdirSync } from "node:fs";

async function login(page: Page, name: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill(name);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (name === "admin") {
    await page.getByLabel("Код / Code").fill("123456");
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
}
async function api<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const me = await (await page.request.get("/api/v1/me")).json();
  const r = await page.request.fetch(path, {
    method,
    headers: { "x-yourtask-csrf": me.csrfToken },
    ...(data === undefined ? {} : { data }),
  });
  expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBeTruthy();
  return r.status() === 204 ? (undefined as T) : await r.json();
}

test("1.7/1.8 old URLs retain content through transfer/merge and recheck ACL; ST19 real bell groups thirty and masks lost access", async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  await login(page, "admin");
  const readerContext = await browser.newContext();
  const reader = await readerContext.newPage();
  try {
    await login(reader, "anna");
    const people = await api<{ items: Person[] }>(page, "GET", "/api/v1/people");
    const anna = people.items.find((p) => p.catalog?.username === "anna")!;
    const spaces: Space[] = [];
    const grants: { id: string }[] = [];
    for (const name of ["Preservation source", "Preservation target"]) {
      const s = await api<Space>(page, "POST", "/api/v1/spaces", { name });
      spaces.push(s);
      grants.push(
        await api(page, "POST", "/api/v1/access/grants", {
          subject: { kind: "person", id: anna.id },
          place: { spaceId: s.id, branchKey: null, fieldKey: null, fieldValue: null },
          profileId: "profile-reader",
        }),
      );
    }
    const create = (title: string, spaceId = spaces[0]!.id) =>
      api<Ticket>(page, "POST", "/api/v1/tickets", { spaceId, typeId: "type-task", title });
    const source = await create("Private retained duplicate"),
      master = await create("Private retained survivor"),
      incoming = await create("Retained incoming link");
    const comment = await api<{ id: string }>(page, "POST", `/api/v1/tickets/${source.key}/comments`, {
      body: "Synthetic retained comment",
    });
    await api(page, "POST", `/api/v1/tickets/${incoming.key}/links`, { typeId: "link-blocks", targetKey: source.key });
    const history = await api<{ items: { id: string }[] }>(page, "GET", `/api/v1/tickets/${source.key}/history`);
    const oldURL = `/tickets/${source.key}`;
    await reader.goto(oldURL);
    await expect(reader.getByRole("heading", { name: source.title, exact: true })).toBeVisible();
    const plan = await api<{ id: string }>(page, "POST", "/api/v1/consolidation/preview", {
      selection: { keys: [source.key, master.key, incoming.key], includeDescendants: false },
      action: {
        kind: "transfer",
        targetSpaceId: spaces[1]!.id,
        statusMap: {},
        reason: "Synthetic preservation acceptance",
      },
    });
    await api(page, "POST", `/api/v1/consolidation/${plan.id}/confirm`);
    expect(await api<Ticket>(reader, "GET", `/api/v1/tickets/${source.key}`)).toMatchObject({
      id: source.id,
      key: source.key,
      spaceId: spaces[1]!.id,
    });
    await reader.goto(oldURL);
    await expect(reader.getByRole("heading", { name: source.title, exact: true })).toBeVisible();
    const merge = await api<{ id: string }>(page, "POST", "/api/v1/consolidation/preview", {
      selection: { keys: [source.key, master.key], includeDescendants: false },
      action: {
        kind: "merge",
        groups: [{ masterKey: master.key, duplicateKeys: [source.key] }],
        preserveAllSourceContent: true,
      },
    });
    await api(page, "POST", `/api/v1/consolidation/${merge.id}/confirm`);
    expect(await api<Ticket>(reader, "GET", `/api/v1/tickets/${source.key}`)).toMatchObject({
      id: master.id,
      key: master.key,
    });
    const comments = await api<{ items: { id: string }[] }>(page, "GET", `/api/v1/tickets/${master.key}/comments`);
    expect(comments.items.map((c) => c.id)).toContain(comment.id);
    const retainedHistory = await api<{ items: { id: string }[] }>(
      page,
      "GET",
      `/api/v1/tickets/${master.key}/history`,
    );
    for (const h of history.items) expect(retainedHistory.items.map((row) => row.id)).toContain(h.id);
    const linked = await api<Ticket>(page, "GET", `/api/v1/tickets/${incoming.key}`);
    expect(JSON.stringify(linked.relations)).toContain(master.key);
    await reader.goto(oldURL);
    await expect(reader.getByRole("heading", { name: master.title, exact: true })).toBeVisible();
    await api(page, "DELETE", `/api/v1/access/grants/${grants[1]!.id}`);
    const denied = await reader.request.get(`/api/v1/tickets/${source.key}`);
    expect(denied.status()).toBe(404);
    expect(await denied.text()).not.toContain(master.title);
    await reader.reload();
    await expect(reader.getByRole("heading", { name: master.title, exact: true })).toHaveCount(0);
    await expect(reader.getByText(master.title, { exact: true })).toHaveCount(0);

    const tickets: Ticket[] = [];
    for (let i = 1; i <= 30; i++) tickets.push(await create(`Notification fixture ${i}`));
    await api(page, "POST", "/api/v1/tickets/bulk", {
      keys: tickets.map((t) => t.key),
      assigneeIds: [anna.id],
      status: "To Do",
    });
    const bell = () => api<{ items: AppNotification[] }>(reader, "GET", "/api/v1/notifications");
    await expect
      .poll(async () => (await bell()).items.filter((n) => n.batch && n.tickets.length === 30).length)
      .toBe(1);
    await reader.goto("/spaces");
    await reader.getByRole("button", { name: /^Уведомления/ }).click();
    const panel = reader.getByRole("region", { name: "Уведомления" });
    const batch = panel.getByRole("listitem").filter({ hasText: "30" });
    await expect(batch).toHaveCount(1);
    await expect(batch).toContainText("одно сообщение на пакет");
    const current = await api<Ticket>(page, "GET", `/api/v1/tickets/${tickets[0]!.key}`);
    await api(page, "PUT", `/api/v1/tickets/${current.key}/visibility`, {
      version: current.version,
      visibility: "hidden",
      allow: [],
    });
    const projected = (await bell()).items.find((n) => n.batch && n.tickets.length === 30)!;
    expect(projected.tickets.find((t) => t.id === current.id)).toEqual({
      id: current.id,
      key: null,
      title: null,
      available: false,
    });
    await reader.reload();
    await reader.getByRole("button", { name: /^Уведомления/ }).click();
    await expect(panel).toContainText("Связанный тикет недоступен");
    await expect(panel).not.toContainText(current.title);
    await expect(panel).not.toContainText(current.key);
    expect((await reader.request.get(`/api/v1/tickets/${current.key}`)).status()).toBe(404);
    const dir = process.env.AOS_REVIEW_DIR ?? "/tmp/aos-preservation-notifications";
    mkdirSync(dir, { recursive: true });
    for (const width of [1366, 390]) {
      await reader.setViewportSize({ width, height: 950 });
      await expect(panel.getByRole("listitem").filter({ hasText: "30" })).toHaveCount(1);
      await reader.screenshot({ path: `${dir}/task-st19-notification-private-${width}.png`, fullPage: true });
      expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  } finally {
    await readerContext.close();
  }
});
