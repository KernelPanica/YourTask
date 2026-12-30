import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import type { FastifyInstance } from "fastify";
import type { Ticket, Board, TicketType, TicketField, StatusScheme } from "@yourtask/contracts";

let task: FastifyInstance, dash: FastifyInstance;
let directory: string;
let withDash = false;
const taskURL = "http://127.0.0.1:17476",
  dashURL = "http://127.0.0.1:17477";
// The ordinary Task suite owns its server even when the root config starts another fixture.
test.use({ baseURL: taskURL });
test.beforeAll(async ({}, testInfo) => {
  directory = mkdtempSync(join(tmpdir(), "aos-st11-"));
  withDash = testInfo.project.metadata.st11Dash === true;
  const signer = generateKeyPairSync("ed25519"),
    keyFile = join(directory, "synthetic-dash-key.pem");
  writeFileSync(keyFile, signer.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const { createApp } = await import("../apps/api/dist/app.js");
  const { loadConfig } = await import("../apps/api/dist/config.js");
  task = await createApp({
    config: {
      ...loadConfig({
        NODE_ENV: "development",
        YOURTASK_PROFILE: "development",
        YOURTASK_DATABASE_PATH: join(directory, "task.db"),
        YOURTASK_PUBLIC_URL: taskURL,
        YOURTASK_LOG_LEVEL: "warn",
        YOURTASK_ATTACHMENTS_PATH: join(directory, "attachments"),
      }),
      yourDashDelegationPublicKey: signer.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    },
    webRoot: resolve("apps/web/dist"),
  });
  await task.db
    .prepare(
      "INSERT INTO user_onboarding(user_id,visited_at) SELECT id,0 FROM users WHERE 1=1 ON CONFLICT(user_id) DO NOTHING",
    )
    .run();
  await task.listen({ host: "127.0.0.1", port: 17476 });
  if (!withDash) return;
  // Resolve sibling sources only for the explicit cross-service project.
  const dashSource = "../../YourDash/server/";
  const { createApp: createDashApp } = await import(dashSource + "index");
  const { createDelegation } = await import(dashSource + "delegation");
  const config = {
    origin: dashURL,
    issuer: "https://synthetic-space.invalid",
    yourTaskOrigin: taskURL,
    delegationKeyFile: keyFile,
    root: resolve("../YourDash"),
    databasePath: join(directory, "dash.db"),
    sessionDirectory: join(directory, "dash-sessions"),
  };
  const auth = {
    sessions: new Map(),
    authenticate: async (cookie: string) =>
      cookie === "synthetic"
        ? {
            user: { sub: "st11-report-viewer", name: "ST11 report viewer", yourspace_role: "member" as const },
            token: "synthetic",
          }
        : null,
    json: async () => ({ items: [] }),
    start: () => ({ state: "synthetic", url: "/" }),
    callback: async () => "synthetic",
  };
  dash = createDashApp(config, auth, createDelegation(config));
  await dash.listen({ host: "127.0.0.1", port: 17477 });
});
test.afterAll(async () => {
  try {
    await dash?.close();
  } finally {
    try {
      await task?.close();
    } finally {
      if (directory) rmSync(directory, { recursive: true, force: true });
    }
  }
});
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
async function shot(page: Page, name: string, width: number) {
  if (name === "table" || name === "read-only" || name === "space-table")
    await page.getByRole("region", { name: "Ticket table", exact: true }).scrollIntoViewIfNeeded();
  if (name === "unsaved-error")
    await page.getByRole("button", { name: "Use current version", exact: true }).scrollIntoViewIfNeeded();
  if (name === "sprint-close") await page.locator(".board-sprints__close").scrollIntoViewIfNeeded();
  const out = withDash
    ? resolve(process.env.AOS_REVIEW_DIR ?? "../engineering/output/aos-acceptance")
    : test.info().outputPath("screenshots");
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: join(out, `task-st11-${name}-${width}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test("500 rows retain table state, ACL and errors; sprint snapshots remain immutable", async ({
  page: admin,
  browser,
  baseURL,
}) => {
  test.setTimeout(240000);
  await login(admin, "admin");
  const people = (
    await api<{ items: { id: string; catalog?: { username?: string } }[] }>(admin, "GET", "/api/v1/people")
  ).items;
  const anna = people.find((p) => p.catalog?.username === "anna")!,
    ben = people.find((p) => p.catalog?.username === "ben")!;
  const space = await api<{ id: string; slug: string }>(admin, "POST", "/api/v1/spaces", {
    name: "ST11 synthetic acceptance",
  });
  for (const [person, profileId] of [
    [anna.id, "profile-team-pm"],
    [ben.id, "profile-reader"],
  ])
    await api(admin, "POST", "/api/v1/access/grants", {
      subject: { kind: "person", id: person },
      place: { spaceId: space.id, branchKey: null, fieldKey: null, fieldValue: null },
      profileId,
    });
  const team = await api<{ id: string }>(admin, "POST", "/api/v1/feature-teams", {
    name: "ST11 synthetic team",
    pmId: anna.id,
    memberIds: [anna.id],
  });
  const allFields = (await api<{ items: TicketField[] }>(admin, "GET", "/api/v1/fields")).items;
  const effort = await api<TicketField>(admin, "POST", "/api/v1/fields", { name: "ST11 effort", kind: "number" });
  const type = await api<TicketType>(admin, "POST", "/api/v1/ticket-types", {
    name: "ST11 work",
    color: "#556677",
    icon: "flag",
    fieldIds: [allFields.find((f) => f.key === "team")!.id, effort.id],
  });
  const scheme = await api<StatusScheme>(admin, "PUT", `/api/v1/ticket-types/${type.id}/scheme`, {
    spaceId: null,
    strictOrder: false,
    statuses: ["Queue", "Doing", "Done"].map((name, index) => ({
      name,
      category: index === 2 ? "done" : index === 0 ? "queue" : "in_progress",
      waiting: false,
      outcomes: index === 2 ? ["done", "cancelled"] : [],
      requirements: [],
      responsibleRoles: [],
      freezeRequirements: false,
    })),
  });
  let template = await api<Ticket>(admin, "POST", "/api/v1/tickets", {
    spaceId: space.id,
    typeId: type.id,
    title: "ST11 row 000",
  });
  template = await api<Ticket>(admin, "PATCH", `/api/v1/tickets/${template.key}`, {
    version: template.version,
    values: { team: team.id, [effort.key]: 1 },
  });
  const keys = [template.key];
  // The fixture uses only this test's fresh database; all acceptance actions below use real browser controls/APIs.
  await task.db.transaction(async () => {
    const counter = (await task.db.prepare("SELECT last_number AS n FROM ticket_counter WHERE id=1").get()) as {
      n: number;
    };
    for (let i = 1; i < 500; i++) {
      const id = randomUUID(),
        number = counter.n + i,
        key = `AOS-${number}`;
      keys.push(key);
      await task.db
        .prepare(
          "INSERT INTO tickets(id,number,key,space_id,type_id,status_id,title,field_values,is_test,created_at,updated_at,status_changed_at,root_position) VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?)",
        )
        .run(
          id,
          number,
          key,
          space.id,
          type.id,
          scheme.statuses[0]!.id,
          `ST11 row ${String(i).padStart(3, "0")}`,
          JSON.stringify({ team: team.id, [effort.key]: i }),
          Date.now(),
          Date.now(),
          Date.now(),
          i,
        );
      await task.db.prepare("INSERT INTO ticket_closure(ancestor_id,descendant_id,depth) VALUES(?,?,0)").run(id, id);
    }
    await task.db.prepare("UPDATE ticket_counter SET last_number=? WHERE id=1").run(counter.n + 499);
    await task.db.prepare("UPDATE tickets SET is_test=0 WHERE space_id=?").run(space.id);
    await task.db.prepare("UPDATE spaces SET is_test=0 WHERE id=?").run(space.id);
    await task.db
      .prepare(
        "INSERT INTO users(id,yourspace_subject,name,role,is_test,created_at,updated_at) VALUES('st11-report-viewer','st11-report-viewer','ST11 synthetic viewer','superadmin',0,1,1)",
      )
      .run();
  })();
  const editor = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } }),
    reader = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } });
  try {
    await login(editor, "anna");
    await login(reader, "ben");
    const board = await api<Board>(editor, "POST", "/api/v1/boards", {
      name: "ST11 500 work items",
      spaceId: space.id,
      query: `space = "${space.id}"`,
    });
    await task.db.prepare("UPDATE boards SET is_test=0 WHERE id=?").run(board.id);
    const timings: Record<string, number> = {};
    for (const width of [1366, 390]) {
      await editor.setViewportSize({ width, height: 900 });
      await editor.goto(`/boards/${board.id}?density=compact&detail=1`);
      await expect(editor.locator("[data-board-key]")).toHaveCount(500);
      const started = Date.now();
      await editor.getByRole("button", { name: "List", exact: true }).click();
      const table = editor.getByRole("region", { name: "Ticket table", exact: true });
      await expect(table.locator("tbody tr[data-table-key]")).toHaveCount(500);
      timings[`table${width}`] = Date.now() - started;
      const sample = await api<{ tookMs: number; total: number }>(
        editor,
        "GET",
        `/api/v1/search?q=${encodeURIComponent(new URL(editor.url()).searchParams.get("q")!)}&limit=500`,
      );
      timings[`serverSearch${width}`] = sample.tookMs;
      expect(sample.total).toBe(500);
      const url = editor.url();
      await table.getByText("Columns and order", { exact: true }).click();
      await table.getByRole("checkbox", { name: "ST11 effort", exact: true }).check();
      if (width === 1366) {
        await table.getByRole("checkbox", { name: "Start date", exact: true }).check();
        await table.getByRole("checkbox", { name: "Due date", exact: true }).check();
      }
      await table.getByRole("button", { name: "Move earlier: ST11 effort", exact: true }).click();
      await table.getByText("Columns and order", { exact: true }).click();
      const row = table.locator(`[data-table-key="${template.key}"]`);
      await row.getByRole("button", { name: `Edit Priority: ${template.key}`, exact: true }).click();
      await row.getByRole("button", { name: width === 1366 ? "high" : "low", exact: true }).click();
      await expect(row.getByRole("group", { name: "Priority" })).toHaveCount(0);
      await expect(row.locator('[data-column="priority"]')).toContainText(width === 1366 ? "high" : "low");
      await row.getByRole("button", { name: `Edit ST11 effort: ${template.key}`, exact: true }).click();
      await row.getByLabel("ST11 effort", { exact: true }).fill(String(width));
      await row.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row.locator(`[data-column="field:${effort.key}"]`)).toContainText(String(width));
      // Real concurrent PATCH produces 409. The browser keeps the unsaved value and exposes an explicit retry.
      if (width === 1366) {
        await row.getByRole("button", { name: `Edit Start date: ${template.key}`, exact: true }).click();
        await row.getByLabel("Start date", { exact: true }).fill("2026-12-10");
        await row.getByRole("button", { name: "Save", exact: true }).click();
        await row.getByRole("button", { name: `Edit Due date: ${template.key}`, exact: true }).click();
        await row.getByLabel("Due date", { exact: true }).fill("2026-12-01");
        await row.getByRole("button", { name: "Save", exact: true }).click();
        await expect(row.getByRole("alert")).toBeVisible();
        await expect(row.getByLabel("Due date", { exact: true })).toHaveValue("2026-12-01");
        await row.getByRole("button", { name: "Cancel", exact: true }).click();
        expect((await api<Ticket>(admin, "GET", `/api/v1/tickets/${template.key}`)).endDate).toBeNull();
        const checks = table.locator('tbody input[type="checkbox"]');
        await checks.nth(0).check();
        await checks.nth(1).check();
        await expect(table.locator('tbody input[type="checkbox"]:checked')).toHaveCount(2);
        await checks.nth(0).uncheck();
        await checks.nth(1).uncheck();
      }
      await row.getByRole("button", { name: `Edit Title: ${template.key}`, exact: true }).click();
      await row.getByLabel("Title", { exact: true }).fill(`Draft retained ${width}`);
      const live = await api<Ticket>(admin, "GET", `/api/v1/tickets/${template.key}`);
      await api(admin, "PATCH", `/api/v1/tickets/${template.key}`, {
        version: live.version,
        tags: [`st11-concurrent-${width}`],
      });
      await row.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row.getByRole("alert")).toBeVisible();
      await expect(row.getByLabel("Title", { exact: true })).toHaveValue(`Draft retained ${width}`);
      await shot(editor, "unsaved-error", width);
      await row.getByRole("button", { name: "Use current version", exact: true }).click();
      await row.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row.locator('[data-column="title"]')).toContainText(`Draft retained ${width}`);
      await table.getByRole("columnheader", { name: "Priority", exact: true }).getByRole("button").click();
      await expect(table.locator("tbody tr[data-table-key]")).toHaveCount(500);
      await table.getByLabel("Group by", { exact: true }).selectOption("status");
      await table.getByLabel("Table density", { exact: true }).selectOption("compact");
      await expect(table.locator("tbody tr[data-table-key]")).toHaveCount(500);
      await expect(table.locator(".ticket-result-table__group")).toHaveCount(1);
      const columns = await table.locator("thead th").allTextContents();
      await editor.reload();
      await expect(table.locator("tbody tr[data-table-key]")).toHaveCount(500);
      expect(await table.locator("thead th").allTextContents()).toEqual(columns);
      await shot(editor, "table", width);
      const tableUrl = editor.url();
      await editor.getByRole("link", { name: "Tree", exact: true }).click();
      await expect(
        editor.getByRole("list", { name: "Ticket tree", exact: true }).locator(".tree-row__title"),
      ).toHaveCount(500);
      await editor.goBack();
      await expect(editor).toHaveURL(tableUrl);
      await expect(table.locator("tbody tr[data-table-key]")).toHaveCount(500);
      await editor.getByRole("link", { name: "Board", exact: true }).click();
      await expect(editor).toHaveURL(new URL(`/boards/${board.id}?density=compact&detail=1`, taskURL).href);
      await expect(editor.locator("[data-board-key]")).toHaveCount(500);
      await reader.setViewportSize({ width, height: 900 });
      await reader.goto(tableUrl);
      const readRow = reader.locator(`[data-table-key="${template.key}"]`);
      await expect(readRow.getByRole("button", { name: `Edit Title: ${template.key}`, exact: true })).toBeDisabled();
      await shot(reader, "read-only", width);
      expect(new URL(url).searchParams.get("limit")).toBe("500");
    }
    await editor.setViewportSize({ width: 1366, height: 900 });
    await editor.goto(`/spaces/${space.slug}?tab=tickets&ticketView=table`);
    const spaceTable = editor.getByRole("region", { name: "Ticket table", exact: true });
    await expect(spaceTable.locator("tbody tr[data-table-key]")).toHaveCount(500);
    await spaceTable.getByRole("columnheader", { name: "Priority", exact: true }).getByRole("button").click();
    const expectedOrder = (
      await api<{ items: { key: string }[] }>(
        editor,
        "GET",
        `/api/v1/search?q=${encodeURIComponent(`space = "${space.id}" order by priority asc`)}&limit=500`,
      )
    ).items.map((item) => item.key);
    await expect
      .poll(() =>
        spaceTable
          .locator("tbody tr[data-table-key]")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-table-key"))),
      )
      .toEqual(expectedOrder);
    await shot(editor, "space-table", 1366);
    // Manage the real board sprint UI. Existing Kanban remains available before opting in.
    await editor.setViewportSize({ width: 1366, height: 900 });
    await editor.goto(`/boards/${board.id}`);
    await editor.getByRole("button", { name: "Sprints and backlog", exact: true }).click();
    const panel = editor.getByRole("region", { name: "Sprints", exact: true });
    await panel.getByRole("checkbox", { name: "Enable sprint planning on this board", exact: true }).check();
    async function makeSprint(name: string) {
      await panel.getByRole("button", { name: "Create sprint", exact: true }).click();
      await panel.getByLabel("Name", { exact: true }).fill(name);
      await panel.getByLabel("Start date", { exact: true }).fill("2026-12-01");
      await panel.getByLabel("End date", { exact: true }).fill("2026-12-14");
      await panel.getByRole("button", { name: "Save", exact: true }).click();
      await expect(panel.getByLabel("Name", { exact: true })).toHaveCount(0);
    }
    await makeSprint("ST11 first");
    await makeSprint("ST11 next");
    await panel.getByLabel("Sprint", { exact: true }).selectOption({ label: "ST11 first · planned" });
    for (const key of keys.slice(0, 3)) {
      await panel.getByLabel("Task key from this board", { exact: true }).fill(key);
      await panel.getByRole("button", { name: "Add task", exact: true }).click();
      await expect(panel.getByLabel("Task key from this board", { exact: true })).toHaveValue("");
    }
    await panel.getByRole("button", { name: "Start sprint", exact: true }).click();
    await expect(panel.getByRole("button", { name: "Close sprint", exact: true })).toBeVisible();
    const current = await api<Ticket>(admin, "GET", `/api/v1/tickets/${keys[0]}`);
    await api(admin, "POST", `/api/v1/tickets/${keys[0]}/transition`, {
      version: current.version,
      statusId: scheme.statuses[2]!.id,
      outcome: "done",
    });
    const selectedSprint = await panel.getByLabel("Sprint", { exact: true }).inputValue();
    await editor.reload();
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel("Sprint", { exact: true })).toHaveValue(selectedSprint);
    await panel.getByRole("button", { name: "Close sprint", exact: true }).click();
    await panel.getByLabel("Next sprint", { exact: true }).selectOption({ label: "ST11 next" });
    await panel.getByRole("checkbox", { name: new RegExp(keys[1]!) }).check();
    await shot(editor, "sprint-close", 1366);
    await panel.getByRole("button", { name: "Confirm close", exact: true }).click();
    await expect(panel.getByText("Closing snapshot", { exact: true })).toBeVisible();
    await panel.getByLabel("Sprint", { exact: true }).selectOption({ label: "ST11 next · planned" });
    await expect(panel.locator(".board-sprints__tickets li")).toHaveCount(1);
    await expect(panel.locator(".board-sprints__tickets")).toContainText(keys[1]!);
    await panel.getByRole("button", { name: "Start sprint", exact: true }).click();
    await panel.getByRole("button", { name: "Close sprint", exact: true }).click();
    await panel.getByRole("checkbox", { name: new RegExp(keys[1]!) }).check();
    await expect(panel.getByRole("button", { name: "Confirm close", exact: true })).toBeEnabled();
    await panel.getByRole("button", { name: "Confirm close", exact: true }).click();
    await panel.getByLabel("Sprint", { exact: true }).selectOption("backlog");
    await expect(editor.locator("[data-board-key]")).toHaveCount(499);
    await expect(editor.locator(`[data-board-key="${keys[0]}"]`)).toHaveCount(0);
    await expect(editor.locator(`[data-board-key="${keys[1]}"]`)).toBeVisible();
    await expect(editor.locator(`[data-board-key="${keys[2]}"]`)).toBeVisible();
    const report = await api<{
      items: {
        id: string;
        name: string;
        total: number;
        doneCount: number;
        unfinishedCount: number;
        tickets: { key: string; title: string }[];
      }[];
    }>(admin, "GET", `/api/v1/boards/${board.id}/sprints/report`);
    const first = report.items.find((item) => item.name === "ST11 first")!;
    expect([first.total, first.doneCount, first.unfinishedCount]).toEqual([3, 1, 2]);
    const changed = await api<Ticket>(admin, "GET", `/api/v1/tickets/${keys[1]}`);
    await api(admin, "PATCH", `/api/v1/tickets/${keys[1]}`, {
      version: changed.version,
      title: "Changed after sprint close",
    });
    const reread = await api<typeof report>(admin, "GET", `/api/v1/boards/${board.id}/sprints/report`);
    expect(reread.items.find((item) => item.id === first.id)).toEqual(first);
    if (withDash) {
      const dashPage = await browser.newPage({ viewport: { width: 1366, height: 900 } });
      await dashPage.context().addCookies([{ name: "yourdash", value: "synthetic", url: dashURL }]);
      // This fixture represents a returning user; persist a skipped tour through its ordinary CSRF-protected API.
      const tour = await (await dashPage.request.get(dashURL + "/api/me/product-tour")).json();
      for (const action of ["visit", "outcome"]) {
        const visited = await dashPage.request.post(`${dashURL}/api/me/product-tour/${action}`, {
          headers: { origin: dashURL },
          data: { csrfToken: tour.csrfToken, ...(action === "outcome" ? { outcome: "skipped" } : {}) },
        });
        expect(visited.ok()).toBeTruthy();
      }
      await dashPage.goto(dashURL + "/dash");
      await dashPage.getByRole("button", { name: /^(Спринты|Sprints)$/ }).click();
      const outcomes = dashPage.getByRole("region", { name: /Итоги спринтов|Sprint outcomes/ });
      await outcomes.getByLabel(/Завершённый спринт|Closed sprint/).selectOption(first.id);
      await expect(outcomes.getByRole("heading", { name: "ST11 first", exact: true })).toBeVisible();
      await expect(outcomes.locator("li")).toHaveCount(3);
      await expect(outcomes).not.toContainText("Changed after sprint close");
      const downstream = await (await dashPage.request.get(dashURL + "/api/yourtask/sprints")).json();
      expect(downstream.items.find((item: { id: string }) => item.id === first.id)).toEqual(first);
      for (const width of [1366, 390]) {
        await dashPage.setViewportSize({ width, height: 900 });
        await outcomes.scrollIntoViewIfNeeded();
        await shot(dashPage, "dash-outcomes", width);
      }
      await dashPage.close();
    }
    writeFileSync(
      test.info().outputPath("st11-proof.json"),
      JSON.stringify(
        {
          count: 500,
          timings,
          tableWidths: [1366, 390],
          sprint: first,
          dashMatchesTask: withDash,
        },
        null,
        2,
      ),
    );
  } finally {
    await editor.close();
    await reader.close();
  }
});
