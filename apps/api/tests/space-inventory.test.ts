import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => app?.close());

test("deletion inventory counts local dependencies without changing data and marks external review incomplete", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const spaceId = "space-production";
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    {
      spaceId,
      typeId: "type-task",
      title: "Inventory card",
    },
    await csrf(admin),
  );
  expect(created.statusCode, created.body).toBe(201);
  const ticket = created.json();
  await app.db
    .prepare(
      "INSERT INTO ticket_web_links (id,ticket_id,kind,url,document_id,position,created_at) VALUES ('inventory-wiki',?,'yourwiki','https://wiki.example/doc','private-doc',0,1)",
    )
    .run(ticket.id);
  const before = await app.db.prepare("SELECT id,version FROM tickets ORDER BY id").all();
  const res = await admin.request("GET", `/api/v1/spaces/${spaceId}/deletion-inventory`);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json()).toMatchObject({
    spaceId,
    tickets: 1,
    documentReferences: 1,
    externalLinks: 0,
    milestones: 0,
    boardTemplates: 0,
    automationRules: 0,
    remoteDocumentsChecked: false,
    externalBacklinksChecked: false,
    deletionAllowed: false,
  });
  expect(JSON.stringify(res.json())).not.toContain("private-doc");
  expect(await app.db.prepare("SELECT id,version FROM tickets ORDER BY id").all()).toEqual(before);
  expect((await admin.request("GET", "/api/v1/spaces/nonexistent/deletion-inventory")).statusCode).toBe(404);
});

test("inventory requires a system administrator and does not reveal even dependency counts to readers", async () => {
  app = await createTestApp();
  const anna = (await signIn(app, { login: "anna" })).user;
  const res = await anna.request("GET", "/api/v1/spaces/space-production/deletion-inventory");
  expect(res.statusCode).toBe(403);
  expect(res.json()).not.toHaveProperty("tickets");
  expect(
    (await app.inject({ method: "GET", url: "/api/v1/spaces/space-production/deletion-inventory" })).statusCode,
  ).toBe(401);
});

test("consolidation planning blocks execution, preserves archived data and grants, validates both spaces and denies readers", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const target = await admin.request("POST", "/api/v1/spaces", { name: "Synthetic target" }, await csrf(admin));
  expect(target.statusCode, target.body).toBe(201);
  const targetId = target.json().id;
  const card = await admin.request(
    "POST",
    "/api/v1/tickets",
    { spaceId: "space-production", typeId: "type-task", title: "Preserve" },
    await csrf(admin),
  );
  expect(card.statusCode, card.body).toBe(201);
  await app.db
    .prepare("UPDATE tickets SET archived_at = 1, archive_reason = 'unmarked' WHERE id = ?")
    .run(card.json().id);
  const snapshot = async () => ({
    tickets: await app.db.prepare("SELECT * FROM tickets ORDER BY id").all(),
    grants: await app.db.prepare("SELECT * FROM access_grants ORDER BY id").all(),
    history: await app.db.prepare("SELECT * FROM ticket_history ORDER BY id").all(),
  });
  const before = await snapshot();
  const path = `/api/v1/spaces/space-production/consolidation-preflight?targetId=${targetId}`;
  const result = await admin.request("GET", path);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toMatchObject({
    source: { tickets: 1, archivedTickets: 1 },
    target: { spaceId: targetId, tickets: 0 },
    mergeAllowed: false,
    deletionAllowed: false,
  });
  expect(result.json().source.historyEntries).toBeGreaterThan(0);
  expect(result.json().blockers.map((item: { code: string }) => item.code)).toEqual(
    expect.arrayContaining([
      "reviewed_package_required",
      "access_review_required",
      "external_review_required",
      "legacy_resolution_review_required",
    ]),
  );
  const reader = (await signIn(app, { login: "anna" })).user;
  const denied = await reader.request("GET", path);
  expect(denied.statusCode).toBe(403);
  expect(denied.json()).not.toHaveProperty("source");
  expect((await app.inject({ method: "GET", url: path })).statusCode).toBe(401);
  for (const [source, target, status] of [
    ["space-production", "space-production", 400],
    ["space-production", "missing", 404],
    ["missing", targetId, 404],
  ] as const)
    expect(
      (await admin.request("GET", `/api/v1/spaces/${source}/consolidation-preflight?targetId=${target}`)).statusCode,
    ).toBe(status);
  expect((await admin.request("GET", "/api/v1/spaces/space-production/consolidation-preflight")).statusCode).toBe(400);
  expect(await snapshot()).toEqual(before);
});
