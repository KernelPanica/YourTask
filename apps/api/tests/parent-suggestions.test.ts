import { mapSeries } from "../src/db/series.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { performance } from "node:perf_hooks";
import { parentSuggestionService } from "../src/tickets/parent-suggestions.js";
import { ticketService } from "../src/tickets/service.js";
import type { UserRow } from "../src/auth/sessions.js";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
let anna: Client;
let spaceId: string;
const path = "/api/v1/tickets/parent-suggestions";
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
  spaceId = (await admin.request("GET", "/api/v1/spaces"))
    .json()
    .items.find((s: { slug: string }) => s.slug === "production").id;
});
afterEach(async () => app?.close());
async function send(user: Client, url: string, body: unknown) {
  return user.request("POST", url, body, await csrf(user));
}
async function create(title: string, extra: Record<string, unknown> = {}) {
  const response = await send(admin, "/api/v1/tickets", { spaceId, typeId: "type-story", title, ...extra });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}
const input = () => ({ spaceId, typeId: "type-task", title: "quantum inventory" });
async function allowAnnaCreate() {
  const id = (await anna.request("GET", "/api/v1/me")).json().user.id;
  const profile = await admin.request(
    "POST",
    "/api/v1/access/profiles",
    { name: "Suggest parents", rights: { view: ["all"], create: ["all"] } },
    await csrf(admin),
  );
  expect(profile.statusCode).toBe(201);
  const grant = await admin.request(
    "POST",
    "/api/v1/access/grants",
    {
      subject: { kind: "person", id },
      place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
      profileId: profile.json().id,
    },
    await csrf(admin),
  );
  expect(grant.statusCode).toBe(201);
}

test("returns deterministic direct matches and parents of similar children, at most three without writes", async () => {
  const parent = await create("Inventory umbrella", { typeId: "type-epic" });
  await create("quantum inventory child", { parentKey: parent.key });
  for (let i = 0; i < 5; i++) await create(`quantum inventory ${i}`, { typeId: "type-epic" });
  const before = await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get();
  const first = await send(admin, path, input());
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().items).toHaveLength(3);
  expect((await send(admin, path, input())).json()).toEqual(first.json());
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_history").get()).toEqual(before);
  expect(first.json().items.every((item: { reasons: string[] }) => item.reasons.length > 0)).toBe(true);
});

test("hidden and title-only similar sources cannot influence parent suggestions", async () => {
  await allowAnnaCreate();
  for (const visibility of ["hidden", "title_only"]) {
    const parent = await create(`Unrelated umbrella ${visibility}`, { typeId: "type-epic" });
    const child = await create("quantum inventory secret", { parentKey: parent.key });
    const changed = await admin.request(
      "PUT",
      `/api/v1/tickets/${child.key}/visibility`,
      { version: child.version, visibility },
      await csrf(admin),
    );
    expect(changed.statusCode, changed.body).toBe(200);
  }
  expect((await send(anna, path, input())).json()).toEqual({ items: [] });
});

test("rejects missing create permission and enforces CSRF, type rules and bounded input", async () => {
  await create("quantum inventory epic", { typeId: "type-epic" });
  expect((await admin.request("POST", path, input())).statusCode).toBe(403);
  expect((await send(admin, path, { ...input(), description: "x".repeat(2001) })).statusCode).toBe(400);
  await app.db.prepare("DELETE FROM access_grants").run();
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,profile_id,subject_kind,created_at) VALUES('suggest-reader','profile-observer','everyone',?)",
    )
    .run(Date.now());
  expect((await send(anna, path, input())).statusCode).toBe(403);
  expect((await send(admin, path, { ...input(), typeId: "missing" })).statusCode).toBe(404);
});

test("requires CREATE even when the caller can view and edit the matching ticket", async () => {
  const parent = await create("quantum inventory", { typeId: "type-epic" });
  await app.db.prepare("DELETE FROM access_grants").run();
  await app.db
    .prepare("UPDATE access_profiles SET rights = ? WHERE id = 'profile-observer'")
    .run(JSON.stringify({ view: ["all"], edit: ["all"] }));
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,profile_id,subject_kind,created_at) VALUES('suggest-edit-only','profile-observer','everyone',?)",
    )
    .run(Date.now());
  expect((await anna.request("GET", `/api/v1/tickets/${parent.key}`)).json().permissions.edit).toBe(true);
  expect((await send(anna, path, input())).statusCode).toBe(403);
});

test("checks subordination, fully visible candidates", async () => {
  await allowAnnaCreate();
  const parent = await create("quantum inventory", { typeId: "type-epic" });
  expect((await send(anna, path, input())).json().items.map((item: { key: string }) => item.key)).toContain(parent.key);
  await app.db.prepare("UPDATE spaces SET enforce_subordination = 1 WHERE id = ?").run(spaceId);
  await app.db.prepare("DELETE FROM ticket_type_parents WHERE type_id = 'type-task'").run();
  await app.db
    .prepare("INSERT INTO ticket_type_parents(type_id,parent_type_id) VALUES('type-task','type-story')")
    .run();
  expect((await send(anna, path, input())).json()).toEqual({
    items: [],
    similar: [{ key: parent.key, title: parent.title }],
  });
  await app.db.prepare("UPDATE spaces SET enforce_subordination = 0 WHERE id = ?").run(spaceId);
  const changed = await admin.request(
    "PUT",
    `/api/v1/tickets/${parent.key}/visibility`,
    { version: parent.version, visibility: "title_only" },
    await csrf(admin),
  );
  expect(changed.statusCode).toBe(200);
  expect((await send(anna, path, input())).json()).toEqual({ items: [] });
});

test("uses template description and team/stream context without leaking source details", async () => {
  const parent = await create("Umbrella", { typeId: "type-epic" });
  await create("quantum inventory child", { parentKey: parent.key });
  const template = await send(admin, "/api/v1/ticket-types/type-task/templates", {
    name: "Inventory",
    description: "quantum inventory",
    checklist: [],
    values: {},
  });
  expect(template.statusCode, template.body).toBe(201);
  const result = await send(admin, path, { ...input(), title: "Unrelated draft", templateId: template.json().id });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().items).toContainEqual({ key: parent.key, title: parent.title, reasons: ["similar_children"] });
  const wrongType = await send(admin, path, { ...input(), typeId: "type-story", templateId: template.json().id });
  expect(wrongType.statusCode).toBe(400);
});

test("context strengthens text evidence but cannot produce a context-only suggestion", async () => {
  const parent = await create("quantum inventory", { typeId: "type-epic" });
  await app.db
    .prepare("UPDATE tickets SET field_values = ? WHERE id = ?")
    .run(JSON.stringify({ team: "context-team", stream: ["context-stream"] }), parent.id);
  const context = { teamId: "context-team", streamIds: ["context-stream"] };
  expect((await send(admin, path, { ...input(), ...context })).json().items).toContainEqual({
    key: parent.key,
    title: parent.title,
    reasons: ["textual_match", "same_team", "same_stream"],
  });
  expect((await send(admin, path, { ...input(), ...context, title: "zxqv unrelated" })).json()).toEqual({ items: [] });
});

test("ignores legacy-number-only FTS hits, archived tickets and deleted tickets", async () => {
  const legacy = await create("Unrelated umbrella", { typeId: "type-epic" });
  await app.db.prepare("UPDATE tickets SET legacy_number = 'quantum inventory' WHERE id = ?").run(legacy.id);
  const archived = await create("quantum inventory archived", { typeId: "type-epic" });
  await app.db
    .prepare("UPDATE tickets SET archived_at = ?, archive_reason = 'done' WHERE id = ?")
    .run(Date.now(), archived.id);
  const deleted = await create("quantum inventory deleted", { typeId: "type-epic" });
  await app.db.prepare("UPDATE tickets SET deleted_at = ? WHERE id = ?").run(Date.now(), deleted.id);
  expect((await send(admin, path, input())).json()).toEqual({ items: [] });
});

test("ordinary parent suggestions keep database round trips bounded as candidates grow", async () => {
  await allowAnnaCreate();
  const service = parentSuggestionService(app.db, ticketService(app.db, "AOS"));
  const viewer = (await app.db
    .prepare('SELECT *, is_test AS "isTest" FROM users WHERE yourspace_subject = ?')
    .get("ys-test-anna")) as UserRow;
  const first = await create("quantum inventory", { typeId: "type-epic" });
  const measure = async () => {
    const queries = vi.spyOn(app.db, "prepare");
    try {
      const items = await service.suggest(viewer, input());
      return { items, calls: queries.mock.calls.length };
    } finally {
      queries.mockRestore();
    }
  };
  const small = await measure();
  expect(small.items.map((item) => item.key)).toContain(first.key);
  for (let i = 0; i < 20; i++) await create(`quantum inventory ${i}`, { typeId: "type-epic" });
  const large = await measure();
  expect(large.items).toHaveLength(3);
  expect(large.items[0]?.key).toBe(first.key);
  // More candidates must not add per-card cycle, type-policy or field-mask reads.
  expect(large.calls).toBeLessThanOrEqual(small.calls + 2);
});

test("returns no partial suggestions after the work deadline", async () => {
  await create("quantum inventory", { typeId: "type-epic" });
  const service = parentSuggestionService(app.db, ticketService(app.db, "AOS"));
  const viewer = (await app.db
    .prepare("SELECT *, is_test AS \"isTest\" FROM users WHERE role = 'superadmin' AND is_test = 1 LIMIT 1")
    .get()) as UserRow;
  expect(await service.suggest(viewer, input())).toHaveLength(1);
  const timer = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(2001);
  try {
    expect(await service.suggest(viewer, input())).toEqual([]);
  } finally {
    timer.mockRestore();
  }
});

test("similar titles are ranked, limited, and never leak restricted cards", async () => {
  await allowAnnaCreate();
  const hidden = await create("quantum inventory");
  expect(
    (
      await admin.request(
        "PUT",
        "/api/v1/tickets/" + hidden.key + "/visibility",
        { version: hidden.version, visibility: "hidden" },
        await csrf(admin),
      )
    ).statusCode,
  ).toBe(200);
  const exact = await create("Quantum Inventory");
  for (let i = 0; i < 6; i++) await create("quantum inventory extra" + i);
  const response = await send(anna, path, input());
  expect(response.statusCode, response.body).toBe(200);
  const hits = response.json().similar;
  expect(hits).toHaveLength(5);
  expect(hits[0]).toEqual({ key: exact.key, title: exact.title });
  expect(JSON.stringify(hits)).not.toContain('"' + hidden.key + '"');
});

test("bulk command rolls back preview, separates missing cards and rejects replay", async () => {
  const cards = await Promise.all(Array.from({ length: 5 }, (_, i) => create("Bulk command " + i)));
  const keys = cards.map((c) => c.key);
  const id = (
    (await app.db.prepare("SELECT id FROM users WHERE yourspace_subject = ?").get("ys-test-anna")) as { id: string }
  ).id;
  const patch = { priority: "high", assigneeIds: [id] };
  const count = async () =>
    await mapSeries(
      ["ticket_history", "notifications", "automation_runs"],
      async (table) => await app.db.prepare("SELECT count(*) AS n FROM " + table).get(),
    );
  const before = await count();
  const path = "/api/v1/tickets/bulk";
  const preview = await send(admin, path + "/preview", { keys: [...keys, "AOS-99999"], ...patch });
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json()).toMatchObject({ ready: false, count: 6 });
  const items = preview.json().items;
  expect(items[0]).toMatchObject({
    key: keys[0],
    before: { priority: "normal", assignees: [] },
    after: { priority: "high" },
  });
  expect(items[5]).toMatchObject({ error: "not_found" });
  expect(await count()).toEqual(before);
  const agreed = await send(admin, path + "/preview", { keys, ...patch });
  expect(agreed.json()).toMatchObject({ ready: true, count: 5 });
  expect(await count()).toEqual(before);
  const payload = { keys, versions: Object.fromEntries(cards.map((c) => [c.key, c.version])), ...patch };
  const applied = await send(admin, path, payload);
  expect(applied.statusCode, applied.body).toBe(200);
  expect(applied.json().items).toHaveLength(5);
  const after = await count();
  expect((await send(admin, path, payload)).statusCode).toBe(409);
  expect(await count()).toEqual(after);
});
