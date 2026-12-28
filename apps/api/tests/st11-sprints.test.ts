import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn } from "./helpers.js";
let app: FastifyInstance;
afterEach(async () => app?.close());
test("explicit sprint opt-in is versioned, selected unfinished tickets can return to backlog and report remains a snapshot", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const send = async (method: string, path: string, body?: unknown) =>
    admin.request(method, path, body, await csrf(admin));
  const created = await send("POST", "/api/v1/boards", {
    name: "ST11 settings",
    spaceId: "space-production",
    query: "",
  });
  expect(created.statusCode).toBe(201);
  const id = created.json().id,
    base = `/api/v1/boards/${id}/sprints`;
  expect((await admin.request("GET", base)).json().settings).toEqual({ enabled: false, version: 0 });
  expect((await send("PUT", `${base}/settings`, { enabled: true, version: 0 })).json()).toEqual({
    enabled: true,
    version: 1,
  });
  expect((await send("PUT", `${base}/settings`, { enabled: false, version: 0 })).statusCode).toBe(409);
  const sprint = (
    await send("POST", base, { name: "Synthetic sprint", startDate: "2026-12-01", endDate: "2026-12-14" })
  ).json();
  expect((await send("PUT", `${base}/settings`, { enabled: false, version: 1 })).statusCode).toBe(409);
  const ticket = (
    await send("POST", "/api/v1/tickets", { spaceId: "space-production", typeId: "type-task", title: "Snapshot title" })
  ).json();
  expect((await send("PUT", `${base}/${sprint.id}/tickets/${ticket.key}`)).statusCode).toBe(200);
  expect((await send("POST", `${base}/${sprint.id}/start`)).statusCode).toBe(200);
  expect((await send("POST", `${base}/${sprint.id}/close`, { carryTicketKeys: [ticket.key] })).statusCode).toBe(200);
  await send("PATCH", `/api/v1/tickets/${ticket.key}`, { version: ticket.version, title: "Live title changed" });
  const report = await admin.request("GET", `${base}/report`);
  expect(report.statusCode, report.body).toBe(200);
  expect(report.json().items[0]).toMatchObject({
    total: 1,
    doneCount: 0,
    unfinishedCount: 1,
    tickets: [{ key: ticket.key, title: "Snapshot title" }],
  });
  expect((await send("PUT", `${base}/settings`, { enabled: false, version: 1 })).statusCode).toBe(200);
  expect((await send("POST", base, { name: "Must reenable" })).statusCode).toBe(409);
  const member = (await signIn(app, { login: "anna" })).user;
  expect(
    (await member.request("PUT", `${base}/settings`, { enabled: true, version: 2 }, await csrf(member))).statusCode,
  ).toBe(403);
});

test("deleted owning spaces block sprint-setting writes at storage level and disappear from aggregate reports", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const send = async (method: string, path: string, body?: unknown) =>
    admin.request(method, path, body, await csrf(admin));
  const space = (await send("POST", "/api/v1/spaces", { name: "Synthetic deleted sprint scope" })).json();
  const board = (
    await send("POST", "/api/v1/boards", { name: "Scoped planning", spaceId: space.id, query: "" })
  ).json();
  await app.db.prepare("INSERT INTO board_sprint_settings(board_id,enabled,version) VALUES(?,1,1)").run(board.id);
  await app.db
    .prepare("INSERT INTO space_lifecycle(space_id,deleted_at,reason,dependencies) VALUES(?,1,'Synthetic test','{}')")
    .run(space.id);
  await expect(async () =>
    app.db.prepare("UPDATE board_sprint_settings SET enabled=0 WHERE board_id=?").run(board.id),
  ).rejects.toMatchObject({ code: app.db.dialect === "postgres" ? "23514" : "SQLITE_CONSTRAINT_TRIGGER" });
  await expect(async () =>
    app.db.prepare("DELETE FROM board_sprint_settings WHERE board_id=?").run(board.id),
  ).rejects.toMatchObject({ code: app.db.dialect === "postgres" ? "23514" : "SQLITE_CONSTRAINT_TRIGGER" });
  expect(
    await app.db.prepare("SELECT enabled,version FROM board_sprint_settings WHERE board_id=?").get(board.id),
  ).toEqual({ enabled: 1, version: 1 });
  expect((await admin.request("GET", `/api/v1/boards/${board.id}/sprints/report`)).statusCode).toBe(404);
});

test("ordinary partial date edits validate merged dates without blocking unrelated edits of imported legacy periods", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const send = async (method: string, path: string, body?: unknown) =>
    admin.request(method, path, body, await csrf(admin));
  let ticket = (
    await send("POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId: "type-task",
      title: "Synthetic dates",
    })
  ).json();
  ticket = (
    await send("PATCH", `/api/v1/tickets/${ticket.key}`, { version: ticket.version, startDate: "2026-12-10" })
  ).json();
  expect(
    (await send("PATCH", `/api/v1/tickets/${ticket.key}`, { version: ticket.version, endDate: "2026-12-01" }))
      .statusCode,
  ).toBe(422);
  await app.db.prepare("UPDATE tickets SET end_date='2026-12-01' WHERE id=?").run(ticket.id);
  const unrelated = await send("PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    title: "Legacy title edit",
    startDate: "2026-12-10",
  });
  expect(unrelated.statusCode, unrelated.body).toBe(200);
  ticket = unrelated.json();
  const repaired = await send("PATCH", `/api/v1/tickets/${ticket.key}`, {
    version: ticket.version,
    endDate: "2026-12-20",
  });
  expect(repaired.statusCode, repaired.body).toBe(200);
});

test("table summaries batch status labels and retain profile masks before exposing custom values", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const send = async (method: string, path: string, body?: unknown) =>
    admin.request(method, path, body, await csrf(admin));
  let ticket = (
    await send("POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId: "type-story",
      title: "Table projection",
    })
  ).json();
  ticket = (
    await send("PATCH", `/api/v1/tickets/${ticket.key}`, {
      version: ticket.version,
      values: { feature_goal: "Synthetic secret in masked goal" },
      startDate: "2026-12-01",
      endDate: "2026-12-20",
    })
  ).json();
  const member = (await signIn(app, { login: "anna" })).user;
  expect(
    (await send("PUT", "/api/v1/access/masks/field-feature-goal", { profileIds: ["profile-member"] })).statusCode,
  ).toBe(204);
  const query = `/api/v1/search?q=${encodeURIComponent(`key = "${ticket.key}"`)}&limit=500`;
  const safe = (await member.request("GET", query)).json().items[0];
  expect(safe.statusName).toBeTruthy();
  expect(safe.values.feature_goal).toBeUndefined();
  expect(safe.masked).toContain("feature_goal");
  expect(safe.startDate).toBe("2026-12-01");
  expect(safe.permissions.edit).toBe(true);
  expect((await admin.request("GET", query)).json().items[0].values.feature_goal).toBe(
    "Synthetic secret in masked goal",
  );
  const list = (await member.request("GET", "/api/v1/tickets?spaceId=space-production")).json();
  expect(list.items.find((item: { key: string }) => item.key === ticket.key).values.feature_goal).toBeUndefined();
});

test("space table honors the same TQL ordering while legacy list number order stays unchanged", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const create = async (title: string) =>
    (
      await admin.request(
        "POST",
        "/api/v1/tickets",
        { spaceId: "space-production", typeId: "type-task", title },
        await csrf(admin),
      )
    ).json();
  const first = await create("First table item"),
    second = await create("Second table item");
  const q = encodeURIComponent(`key in ("${first.key}","${second.key}") order by key asc`);
  const listed = await admin.request("GET", `/api/v1/tickets?spaceId=space-production&sort=tql&q=${q}`);
  expect(listed.statusCode, listed.body).toBe(200);
  expect(listed.json().items.map((item: { key: string }) => item.key)).toEqual([first.key, second.key]);
  const legacy = await admin.request("GET", `/api/v1/tickets?spaceId=space-production&sort=number&q=${q}`);
  expect(legacy.json().items.map((item: { key: string }) => item.key)).toEqual([second.key, first.key]);
});
