import { expect, test, type Page } from "@playwright/test";
import type { Board, Ticket, TicketComment } from "@yourtask/contracts";

test.use({ reducedMotion: "reduce" });
const spaceId = "space-production";

async function setup(page: Page) {
  await page.goto("/login");
  await page.getByRole("link", { name: /Войти через YourSpace|Sign in with YourSpace/ }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  const { csrfToken } = await (await page.request.get("/api/v1/me")).json();
  const api = async <T>(method: string, url: string, data?: unknown): Promise<T> => {
    const response = await page.request.fetch("/api/v1/" + url, {
      method,
      headers: { "x-yourtask-csrf": csrfToken },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const create = (title: string) =>
    api<Ticket>("POST", "tickets", {
      typeId: "type-task",
      spaceId,
      title,
      description: "Критерии проверки и согласованный план",
    });
  return { api, create };
}

test("comment permalinks open the selected comment; only properties occupy the right column", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1680, height: 950 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { api, create } = await setup(page);
  const ticket = await create("Обсуждение выпуска");
  const path = "tickets/" + ticket.key;
  const replies: TicketComment[] = [];
  for (let n = 0; n < 10; n++)
    replies.push(await api<TicketComment>("POST", path + "/comments", { body: "Обсуждение выпуска, ответ " + n }));
  await page.goto("/" + path);
  const discussion = page.locator(".ticket-main .ticket-discussion");
  await expect(discussion.locator(".comment")).toHaveCount(replies.length);
  const a = await discussion.boundingBox();
  const b = await page.locator(".ticket-properties").boundingBox();
  expect(a!.width).toBeGreaterThan(b!.width);
  expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x);
  expect(await discussion.evaluate((node) => node.previousElementSibling?.textContent)).toContain("Критерии проверки");
  const comment = replies[6]!;
  const selector = "#comment-" + comment.id;
  await page.locator(selector).getByRole("button", { name: "Скопировать ссылку на комментарий" }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toBe(new URL("/" + path + "?tab=comments" + selector, page.url()).href);
  await page.goto("/login");
  await page.goto(link);
  await expect(page.locator(selector)).toBeInViewport({ ratio: 0.95 });
  expect((await page.locator(selector).boundingBox())!.y).toBeGreaterThanOrEqual(50);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".ticket-discussion")).toHaveCount(1);
  await expect(page.locator(selector).getByRole("button", { name: "Скопировать ссылку на комментарий" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("closing without completion records a reason and removes the action on the closed card", async ({ page }) => {
  const { api, create } = await setup(page);
  const ticket = await create("Снято с плана");
  const path = "tickets/" + ticket.key;
  await page.goto("/" + path);
  await page.locator(".ticket-status-control >summary").click();
  const action = page.getByRole("button", { name: "Закрыть без выполнения", exact: true });
  await action.click();
  const submit = page.getByRole("button", { name: "Закрыть карточку", exact: true });
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "Неактуально", exact: true }).click();
  await submit.click();
  await expect(page.getByText("Закрыто без выполнения. Причина — Неактуально")).toBeVisible();
  await expect(page.locator(".ticket-workflow-step")).toHaveText("Закрыто без выполнения");
  await expect(action).toHaveCount(0);
  expect(await api<Ticket>("GET", path)).toMatchObject({ outcome: "cancelled", cancelReason: "Неактуально" });
  await page.reload();
  await page.getByRole("tab", { name: "Действия" }).click();
  await expect(page.getByText(/Причина отмены.*Неактуально/)).toBeVisible();
  await expect(page.getByText(/Статус: Backlog → Done/)).toBeVisible();
});

for (const scale of [1, 1.25])
  test.describe("board scale " + scale, () => {
    test.use({ viewport: { width: 1440 / scale, height: 840 / scale }, deviceScaleFactor: scale });
    test("one pinned leaf header follows every lane horizontally and survives native dragging", async ({ page }) => {
      const { api, create } = await setup(page);
      const keys: string[] = [];
      for (const teamName of ["Игровая логика", "Движок"]) {
        const { id } = await api<{ id: string }>("POST", "feature-teams", {
          name: teamName + " " + scale,
          memberIds: [],
        });
        for (let n = 0; n < 13; n++) {
          const ticket = await create(teamName + " " + n);
          await api("PATCH", "tickets/" + ticket.key, { version: ticket.version, values: { team: id } });
          keys.push(ticket.key);
        }
      }
      const board = await api<Board>("POST", "boards", {
        name: "Доска " + scale,
        spaceId,
        query: "key in (" + keys.map((key) => JSON.stringify(key)).join(", ") + ")",
        lanes: "team",
      });
      await page.goto("/boards/" + board.id);
      const area = page.locator(".board-scroll");
      const header = area.locator(".board-head");
      const lanes = area.locator(".board-lane").filter({ has: page.locator("article") });
      await expect(lanes).toHaveCount(2);
      await expect(header).toHaveCount(1);
      const columns = header.locator('[role="columnheader"]');
      await expect(columns).toHaveCount(await lanes.first().locator(".board-cell").count());
      await expect(columns.locator(".board-zone__count")).toHaveCount(await columns.count());
      const scroll = (x: number, y: number) => area.evaluate((e, [x, y]) => e.scrollTo(x, y), [x, y] as const);
      for (const top of [490, 1650]) {
        await scroll(388, top);
        await expect.poll(async () => area.evaluate((a) => a.scrollTop)).toBeGreaterThan(300);
        const rect = (await area.boundingBox())!;
        const pinned = (await header.boundingBox())!;
        expect(Math.abs(pinned.y - rect.y)).toBeLessThan(1.1);
        const delta = await area.evaluate((a) => {
          const headers = Array.from(a.querySelectorAll(".board-head .board-zone")).map((n) =>
            n.getBoundingClientRect(),
          );
          return Math.max(
            ...Array.from(a.querySelectorAll(".board-row")).flatMap((row) =>
              Array.from(row.querySelectorAll(".board-cell")).map((e, i) => {
                const r = e.getBoundingClientRect();
                return Math.max(Math.abs(r.left - headers[i]!.left), Math.abs(r.right - headers[i]!.right));
              }),
            ),
          );
        });
        expect(delta).toBeLessThan(1);
        expect(Math.abs((await lanes.last().locator(".board-lane__title").boundingBox())!.x - rect.x)).toBeLessThan(1);
      }
      await scroll(0, 420);
      const box = (await area.boundingBox())!;
      const h = (await header.boundingBox())!;
      const visibleCard = await lanes
        .first()
        .locator("article")
        .evaluateAll(
          (nodes, top) => nodes.find((n) => n.getBoundingClientRect().top > top + 48)?.getAttribute("data-board-key"),
          h.y + h.height,
        );
      expect(visibleCard).toBeTruthy();
      const card = page.locator('[data-board-key="' + visibleCard + '"]');
      const source = (await card.boundingBox())!;
      const x = source.x + 25;
      await page.mouse.move(x, source.y + 15);
      await page.mouse.down();
      await page.mouse.move(x + 18, source.y + 30, { steps: 5 });
      await expect(card).toHaveClass(/is-dragging/);
      await page.mouse.move(x + 5, h.y + h.height + 4, { steps: 6 });
      await expect.poll(() => area.evaluate((e) => e.scrollTop)).toBeLessThan(375);
      await page.mouse.move(x + 20, box.y + box.height - 12, { steps: 5 });
      const up = await area.evaluate((e) => e.scrollTop);
      await expect.poll(() => area.evaluate((e) => e.scrollTop)).toBeGreaterThan(up + 25);
      const target = lanes.first().locator('.board-cell[aria-label="To Do"]');
      const midY = box.y + box.height * 0.58;
      if ((await target.boundingBox())!.x + 40 > box.x + box.width) {
        await page.mouse.move(box.x + box.width - 10, midY, { steps: 8 });
        await expect.poll(async () => (await target.boundingBox())!.x).toBeLessThan(box.x + box.width - 140);
      }
      const dest = (await target.boundingBox())!;
      await page.mouse.move(dest.x + 58, midY, { steps: 3 });
      await page.mouse.move(dest.x + 56, midY + 1);
      await page.mouse.up();
      await expect(target.locator('[data-board-key="' + visibleCard + '"]')).toHaveCount(1);
      await expect(header).toHaveCount(1);
      expect((await header.boundingBox())!.y).toBeCloseTo(box.y, 0);
    });
  });
