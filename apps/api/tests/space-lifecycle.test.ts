import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { SpaceLifecycleInventory, SpaceLifecycleReview, SpaceLifecyclePlan, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance, admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());
async function post(path: string, body?: unknown, viewer = admin) {
  return viewer.request("POST", path, body, await csrf(viewer));
}
async function space(name: string) {
  const r = await post("/api/v1/spaces", { name });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: string; slug: string; name: string };
}
async function inv(id: string, viewer = admin) {
  const r = await viewer.request("GET", `/api/v1/spaces/${id}/lifecycle`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as SpaceLifecycleInventory;
}
function review(
  data: SpaceLifecycleInventory,
  kind: "delete" | "restore" = data.state === "active" ? "delete" : "restore",
): SpaceLifecycleReview {
  return {
    kind,
    reason: "Synthetic consolidation complete",
    acknowledgeExternalReferences: true,
    dispositions: Object.fromEntries(data.dependencies.map((d) => [d.kind, "retain_inactive"])),
    ...(kind === "restore" ? { resumeAutomations: true } : {}),
  };
}
async function preview(id: string, body?: SpaceLifecycleReview, viewer = admin) {
  const r = await post(`/api/v1/spaces/${id}/lifecycle/preview`, body ?? review(await inv(id, viewer)), viewer);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as SpaceLifecyclePlan;
}
const confirm = (p: SpaceLifecyclePlan, viewer = admin) =>
  post(`/api/v1/space-lifecycle-plans/${p.id}/confirm`, { name: p.expectedName, count: p.expectedCount }, viewer);
test("explicitly retained dependencies are inactive after reviewed deletion and recover with the same IDs and journal", async () => {
  const s = await space("Disposable empty space");
  const board = await post("/api/v1/boards", { name: "Retained synthetic view", spaceId: s.id, query: "" });
  expect(board.statusCode, board.body).toBe(201);
  const original = await app.db.prepare("SELECT * FROM spaces WHERE id=?").get(s.id);
  const data = await inv(s.id);
  expect(data.dependencies).toContainEqual({ kind: "boards", count: 1, resolution: "retain_inactive" });
  const plan = await preview(s.id);
  expect((await admin.request("GET", `/api/v1/spaces/${s.slug}`)).statusCode).toBe(200);
  expect((await confirm(plan)).statusCode).toBe(200);
  expect((await confirm(plan)).json().replayed).toBe(true);
  expect((await admin.request("GET", `/api/v1/spaces/${s.slug}`)).statusCode).toBe(404);
  expect((await admin.request("GET", `/api/v1/boards/${board.json().id}`)).statusCode).toBe(404);
  expect((await admin.request("GET", "/api/v1/spaces")).json().items.map((s: { id: string }) => s.id)).not.toContain(
    s.id,
  );
  expect((await admin.request("GET", "/api/v1/boards")).json().items.map((b: { id: string }) => b.id)).not.toContain(
    board.json().id,
  );
  expect(
    (await post("/api/v1/tickets", { spaceId: s.id, typeId: "type-task", title: "Must not create" })).statusCode,
  ).toBe(404);
  expect(await app.db.prepare("SELECT * FROM spaces WHERE id=?").get(s.id)).toEqual(original);
  expect(await app.db.prepare("SELECT id FROM boards WHERE id=?").get(board.json().id)).toBeTruthy();
  const deleted = (await admin.request("GET", "/api/v1/spaces-deleted")).json();
  expect(deleted.items.some((i: SpaceLifecycleInventory) => i.space.id === s.id)).toBe(true);
  const recovery = await preview(s.id);
  expect((await confirm(recovery)).statusCode).toBe(200);
  expect((await admin.request("GET", `/api/v1/spaces/${s.slug}`)).json()).toMatchObject({
    id: s.id,
    slug: s.slug,
    name: s.name,
  });
  expect((await admin.request("GET", `/api/v1/boards/${board.json().id}`)).statusCode).toBe(200);
  expect(
    (await admin.request("GET", `/api/v1/spaces/${s.id}/lifecycle/history`))
      .json()
      .items.map((e: { action: string }) => e.action),
  ).toEqual(["delete", "restore"]);
});
test("closed, archived and trashed issues block deletion; unresolved dependencies, wrong names and cancellation cannot apply", async () => {
  const s = await space("Must retain work");
  const c = await post("/api/v1/tickets", { spaceId: s.id, typeId: "type-task", title: "Existing synthetic issue" });
  expect(c.statusCode).toBe(201);
  await app.db
    .prepare("UPDATE tickets SET deleted_at=1,archived_at=1,archive_reason='unmarked' WHERE id=?")
    .run(c.json().id);
  const data = await inv(s.id);
  expect(data.liveTickets).toBe(1);
  expect(data.blockers[0]?.code).toBe("tickets_remaining");
  expect((await post(`/api/v1/spaces/${s.id}/lifecycle/preview`, review(data))).statusCode).toBe(409);
  const empty = await space("Empty confirmation");
  const p = await preview(empty.id);
  expect((await post(`/api/v1/space-lifecycle-plans/${p.id}/confirm`, { name: "wrong", count: 0 })).statusCode).toBe(
    400,
  );
  expect((await post(`/api/v1/space-lifecycle-plans/${p.id}/cancel`)).statusCode).toBe(200);
  expect((await confirm(p)).statusCode).toBe(409);
});
test("post-preview content or access changes invalidate the whole plan, storage guards reject active writes", async () => {
  const s = await space("Concurrency fixture");
  const p = await preview(s.id);
  await app.db.prepare("UPDATE spaces SET name='Changed concurrently' WHERE id=?").run(s.id);
  expect((await confirm(p)).statusCode).toBe(400);
  const next = await preview(s.id);
  const board = await post("/api/v1/boards", { name: "Late dependency", spaceId: s.id, query: "" });
  expect(board.statusCode).toBe(201);
  expect((await confirm(next)).statusCode).toBe(409);
  const fresh = await preview(s.id);
  expect((await confirm(fresh)).statusCode).toBe(200);
  await expect(
    app.db.prepare("UPDATE boards SET name='Unauthorized active use' WHERE id=?").run(board.json().id),
  ).rejects.toThrow();
  await expect(app.db.prepare("DELETE FROM spaces WHERE id=?").run(s.id)).rejects.toThrow();
  expect(
    (await admin.request("PATCH", `/api/v1/spaces/${s.id}`, { name: "No mutation" }, await csrf(admin))).statusCode,
  ).toBe(404);
});
test("two-space consolidation preserves cross-space aliases, linked work, archives and reviewed metadata through recovery", async () => {
  const left = await space("Old catalogue A"),
    right = await space("Old catalogue B"),
    target = await space("Consolidated catalogue");
  const sources = [left, right];
  const reader = (await signIn(app, { login: "anna" })).user;
  const readerId = (await reader.request("GET", "/api/v1/me")).json().user.id;
  const boardIds = new Map<string, string>();
  for (const s of [...sources, target]) {
    await app.db
      .prepare(
        "INSERT INTO access_grants(id,profile_id,subject_kind,subject_id,space_id,created_at) VALUES(?,'profile-reader','person',?,?,1)",
      )
      .run("reader-" + s.id, readerId, s.id);
    const board = await post("/api/v1/boards", { spaceId: s.id, name: "View " + s.name, query: `space = "${s.id}"` });
    expect(board.statusCode, board.body).toBe(201);
    boardIds.set(s.id, board.json().id);
    const filter = await post(`/api/v1/boards/${board.json().id}/shared-filters`, { name: "After review", query: "" });
    expect(filter.statusCode, filter.body).toBe(201);
  }
  async function create(spaceId: string, title: string) {
    const response = await post("/api/v1/tickets", { spaceId, title, typeId: "type-task" });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<Ticket>();
  }
  const mainA = await create(left.id, "First master"),
    mainB = await create(right.id, "Second master"),
    oldA = await create(right.id, "First previous key"),
    oldB = await create(left.id, "Second previous key"),
    child = await create(left.id, "Shared work"),
    closed = await create(right.id, "Historical completion"),
    archived = await create(left.id, "Archived work"),
    trashed = await create(right.id, "Previously trashed work"),
    external = await create(target.id, "External predecessor");
  for (const old of [oldA, oldB]) {
    const edge = await post(`/api/v1/tickets/${child.key}/parents`, { parentKey: old.key });
    expect(edge.statusCode, edge.body).toBe(200);
    await app.db.prepare("UPDATE tickets SET legacy_number=? WHERE id=?").run("Ancestor #" + old.key, old.id);
    await app.db
      .prepare("INSERT INTO ticket_web_links(id,ticket_id,kind,url,position,created_at) VALUES(?,?,'web',?,0,1)")
      .run("ref-" + old.id, old.id, "https://docs.invalid/" + old.key);
  }
  await app.db
    .prepare("INSERT INTO ticket_links(id,type_id,from_id,to_id,created_at) VALUES('outside','link-blocks',?,?,1)")
    .run(external.id, oldA.id);
  await app.db.prepare("UPDATE tickets SET status_id='status-task-done',outcome='done' WHERE id=?").run(closed.id);
  await app.db.prepare("UPDATE tickets SET archived_at=11,archive_reason='unmarked' WHERE id=?").run(archived.id);
  await app.db.prepare("UPDATE tickets SET deleted_at=12 WHERE id=?").run(trashed.id);
  async function apply(body: unknown) {
    const draft = await post("/api/v1/consolidation/preview", body);
    expect(draft.statusCode, draft.body).toBe(200);
    const path = `/api/v1/consolidation/${draft.json().id}/confirm`;
    const applied = await post(path);
    expect(applied.statusCode, applied.body).toBe(200);
    expect((await post(path)).statusCode).toBe(200);
    return applied.json();
  }
  const pairs = [
    [mainA, oldA],
    [mainB, oldB],
  ] as const;
  await apply({
    selection: { keys: pairs.flat().map((c) => c.key), includeDescendants: false },
    action: {
      kind: "merge",
      groups: pairs.map(([master, old]) => ({ masterKey: master.key, duplicateKeys: [old.key] })),
      preserveAllSourceContent: true,
    },
  });
  for (const s of sources) {
    const pending = await inv(s.id);
    expect(pending.redirects).toBe(1);
    expect(pending.liveTickets).toBeGreaterThan(0);
    expect((await post(`/api/v1/spaces/${s.id}/lifecycle/preview`, review(pending))).statusCode).toBe(409);
  }
  const moved = await apply({
    selection: {
      sourceSpaceIds: sources.map((s) => s.id),
      excludeKeys: [oldA.key, oldB.key],
      includeDescendants: false,
    },
    action: {
      kind: "transfer",
      targetSpaceId: target.id,
      statusMap: {},
      reason: "Reviewed mapping; keep every reference",
    },
  });
  expect(new Set(moved.keys)).toEqual(new Set([mainA, mainB, child, closed, archived, trashed].map((c) => c.key)));
  const verify = async () => {
    for (const [main, old] of pairs) {
      const current = await reader.request("GET", `/api/v1/tickets/${old.key}`);
      expect(current.statusCode, current.body).toBe(200);
      expect(current.json()).toMatchObject({
        key: main.key,
        id: main.id,
        spaceId: target.id,
        legacyNumber: expect.stringContaining("Ancestor #" + old.key),
      });
      expect(
        await app.db.prepare("SELECT ticket_id,url FROM ticket_web_links WHERE id=?").get("ref-" + old.id),
      ).toEqual({ ticket_id: main.id, url: "https://docs.invalid/" + old.key });
    }
    expect(await app.db.prepare("SELECT from_id,to_id FROM ticket_links WHERE id='outside'").get()).toEqual({
      from_id: external.id,
      to_id: mainA.id,
    });
    expect(
      await app.db.prepare("SELECT parent_id FROM ticket_parents WHERE child_id=? ORDER BY parent_id").all(child.id),
    ).toEqual([mainA.id, mainB.id].sort().map((parent_id) => ({ parent_id })));
    expect(await app.db.prepare("SELECT space_id,archived_at FROM tickets WHERE id=?").get(archived.id)).toEqual({
      space_id: target.id,
      archived_at: 11,
    });
    expect(await app.db.prepare("SELECT space_id,deleted_at FROM tickets WHERE id=?").get(trashed.id)).toEqual({
      space_id: target.id,
      deleted_at: 12,
    });
    expect(await app.db.prepare("SELECT space_id,outcome FROM tickets WHERE id=?").get(closed.id)).toEqual({
      space_id: target.id,
      outcome: "done",
    });
    const view = await reader.request("GET", "/api/v1/boards/" + boardIds.get(target.id));
    expect(view.statusCode, view.body).toBe(200);
    const keys = view.json().cards.map((c: Ticket) => c.key);
    expect(keys.filter((key: string) => key === child.key)).toHaveLength(1);
    for (const c of [mainA, mainB, closed, external]) expect(keys).toContain(c.key);
    for (const c of [oldA, oldB, archived, trashed]) expect(keys).not.toContain(c.key);
  };
  await verify();
  for (const s of sources) {
    const remaining = await inv(s.id);
    expect(remaining).toMatchObject({ liveTickets: 0, redirects: 1, blockers: [], externalBacklinksChecked: false });
    expect(remaining.dependencies.filter((d) => d.count > 0).map((d) => d.kind)).toEqual(
      expect.arrayContaining(["boards", "sharedFilters", "grants"]),
    );
    const unreviewed = { ...review(remaining), acknowledgeExternalReferences: false };
    expect((await post(`/api/v1/spaces/${s.id}/lifecycle/preview`, unreviewed)).statusCode).toBe(400);
    const removal = await preview(s.id);
    expect((await confirm(removal)).statusCode).toBe(200);
    expect((await reader.request("GET", "/api/v1/boards/" + boardIds.get(s.id))).statusCode).toBe(404);
  }
  await verify();
  for (const s of sources) {
    expect((await confirm(await preview(s.id))).statusCode).toBe(200);
    expect((await reader.request("GET", "/api/v1/boards/" + boardIds.get(s.id))).statusCode).toBe(200);
    const journal = await admin.request("GET", `/api/v1/spaces/${s.id}/lifecycle/history`);
    expect(journal.json().items.map((e: { action: string }) => e.action)).toEqual(["delete", "restore"]);
  }
  await verify();
}, 30000);

test("redirect-only remnants survive source-space deletion and recover independently of current survivor ACL", async () => {
  const source = await space("Redirect source"),
    target = await space("Survivor space");
  async function card(id: string, title: string): Promise<Ticket> {
    const r = await post("/api/v1/tickets", { spaceId: id, typeId: "type-task", title });
    expect(r.statusCode).toBe(201);
    return r.json();
  }
  const duplicate = await card(source.id, "Old immutable key"),
    master = await card(target.id, "Survivor");
  const merge = await post("/api/v1/consolidation/preview", {
    selection: { keys: [master.key, duplicate.key], includeDescendants: false },
    action: {
      kind: "merge",
      groups: [{ masterKey: master.key, duplicateKeys: [duplicate.key] }],
      preserveAllSourceContent: true,
    },
  });
  expect(merge.statusCode, merge.body).toBe(200);
  expect((await post(`/api/v1/consolidation/${merge.json().id}/confirm`)).statusCode).toBe(200);
  const data = await inv(source.id);
  expect(data.liveTickets).toBe(0);
  expect(data.redirects).toBe(1);
  expect(data.blockers).toEqual([]);
  const p = await preview(source.id);
  expect((await confirm(p)).statusCode).toBe(200);
  expect((await admin.request("GET", `/api/v1/tickets/${duplicate.key}`)).json().key).toBe(master.key);
  const reader = (await signIn(app, { login: "anna" })).user;
  const denied = await reader.request("GET", `/api/v1/tickets/${duplicate.key}`);
  expect(denied.statusCode).toBe(404);
  expect(denied.body).not.toContain("Survivor");
  expect((await reader.request("GET", `/api/v1/spaces/${source.id}/lifecycle`)).statusCode).toBe(403);
  expect((await reader.request("GET", "/api/v1/spaces-deleted")).json().items).toEqual([]);
  const restored = await preview(source.id);
  expect((await confirm(restored)).statusCode).toBe(200);
  expect((await admin.request("GET", `/api/v1/tickets/${duplicate.key}`)).json().key).toBe(master.key);
});
test("only current whole-space administrators may delete or recover; enabled automation recovery is an explicit choice", async () => {
  const s = await space("Scoped admin fixture"),
    anna = (await signIn(app, { login: "anna" })).user;
  const annaId = (await anna.request("GET", "/api/v1/me")).json().user.id;
  const denied = await anna.request("GET", `/api/v1/spaces/${s.id}/lifecycle`);
  expect(denied.statusCode).toBe(403);
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,is_test,created_at) VALUES('life-admin','person',?,?,'profile-space-admin',0,1)",
    )
    .run(annaId, s.id);
  const p = await preview(s.id, undefined, anna);
  expect((await confirm(p, anna)).statusCode).toBe(200);
  const recovery = await preview(s.id, undefined, anna);
  await app.db.prepare("DELETE FROM access_grants WHERE id='life-admin'").run();
  expect((await confirm(recovery, anna)).statusCode).toBe(403);
  expect((await inv(s.id)).state).toBe("deleted");
});
test("deletion suspends retained schedules and recovery cannot silently resume them", async () => {
  const s = await space("Schedule retention");
  const path = `/api/v1/spaces/${s.id}/scheduled-automations`;
  const input = {
    name: "Synthetic retained rule",
    enabled: false,
    query: "",
    schedule: { kind: "daily", timezone: "UTC", hour: 0, minute: 0 },
    action: { kind: "create", typeId: "type-task", templateId: "template-task", title: "Synthetic scheduled creation" },
  };
  const created = await post(path, input);
  expect(created.statusCode, created.body).toBe(201);
  await app.db.prepare("UPDATE automation_schedules SET enabled=1 WHERE id=?").run(created.json().id);
  const data = await inv(s.id);
  expect(data.enabledAutomations).toBe(1);
  expect(
    (await post(`/api/v1/spaces/${s.id}/lifecycle/preview`, { ...review(data), dispositions: {} })).statusCode,
  ).toBe(409);
  const p = await preview(s.id);
  expect((await confirm(p)).statusCode).toBe(200);
  const { scheduledAutomationService } = await import("../src/automations/schedules.js");
  await scheduledAutomationService(app.db, "AOS").tick(Date.parse("2026-12-27T23:00:00Z"));
  expect(await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE space_id=?").get(s.id)).toEqual({ n: 0 });
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM automation_schedule_runs WHERE rule_id=?").get(created.json().id),
  ).toEqual({ n: 0 });
  expect((await admin.request("GET", path)).statusCode).toBe(404);
  const retained = await inv(s.id);
  expect(
    (await post(`/api/v1/spaces/${s.id}/lifecycle/preview`, { ...review(retained), resumeAutomations: false }))
      .statusCode,
  ).toBe(409);
  const recovery = await preview(s.id);
  expect((await confirm(recovery)).statusCode).toBe(200);
  expect(await app.db.prepare("SELECT enabled FROM automation_schedules WHERE id=?").get(created.json().id)).toEqual({
    enabled: 1,
  });
});
test("shared filter dependencies on other live boards must be explicitly detached before origin deletion", async () => {
  const s = await space("Shared-filter source"),
    target = await space("Live dependent board");
  const createBoard = async (spaceId: string) => {
    const r = await post("/api/v1/boards", { name: "Synthetic cross-space view", spaceId, query: "" });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const sourceBoard = await createBoard(s.id),
    destBoard = await createBoard(target.id);
  const filter = await post(`/api/v1/boards/${sourceBoard}/shared-filters`, {
    name: "Explicit reusable filter",
    query: "",
  });
  expect(filter.statusCode, filter.body).toBe(201);
  await app.db
    .prepare("INSERT INTO board_filter_attachments(board_id,filter_id) VALUES(?,?)")
    .run(destBoard, filter.json().id);
  const blocked = await inv(s.id);
  expect(blocked.blockers).toContainEqual(expect.objectContaining({ code: "shared_filters_in_use", count: 1 }));
  expect((await post(`/api/v1/spaces/${s.id}/lifecycle/preview`, review(blocked))).statusCode).toBe(409);
  await app.db
    .prepare("DELETE FROM board_filter_attachments WHERE board_id=? AND filter_id=?")
    .run(destBoard, filter.json().id);
  const p = await preview(s.id);
  expect((await confirm(p)).statusCode).toBe(200);
  expect(
    (await admin.request("GET", "/api/v1/board-filter-catalog")).json().items.map((f: { id: string }) => f.id),
  ).not.toContain(filter.json().id);
  await expect(
    app.db
      .prepare("INSERT INTO board_filter_attachments(board_id,filter_id) VALUES(?,?)")
      .run(destBoard, filter.json().id),
  ).rejects.toThrow();
  expect((await admin.request("GET", `/api/v1/boards/${destBoard}`)).statusCode).toBe(200);
  const recovery = await preview(s.id);
  expect((await confirm(recovery)).statusCode).toBe(200);
  expect(
    (await admin.request("GET", "/api/v1/board-filter-catalog")).json().items.map((f: { id: string }) => f.id),
  ).toContain(filter.json().id);
});
test("explicit protected administrators of a private space can recover it without global administration", async () => {
  const s = await space("Private lifecycle fixture"),
    anna = (await signIn(app, { login: "anna" })).user;
  const user = (await anna.request("GET", "/api/v1/me")).json().user.id;
  await app.db.prepare("UPDATE spaces SET access_policy='direct' WHERE id=?").run(s.id);
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,issued_as,is_test,created_at) VALUES('private-life-admin','person',?,?,'profile-space-admin','protected',0,1)",
    )
    .run(user, s.id);
  const p = await preview(s.id, undefined, anna);
  expect((await confirm(p, anna)).statusCode).toBe(200);
  const recovery = await preview(s.id, undefined, anna);
  expect((await confirm(recovery, anna)).statusCode).toBe(200);
  expect((await inv(s.id, anna)).state).toBe("active");
});

test("retained redirect references are inventoried, stale local links invalidate deletion, and identity/rights recover", async () => {
  const source = await space("Retained reference source"),
    target = await space("Retained reference survivor");
  const make = async (spaceId: string, title: string) => {
    const r = await post("/api/v1/tickets", { spaceId, typeId: "type-task", title });
    expect(r.statusCode, r.body).toBe(201);
    return r.json<Ticket>();
  };
  const duplicate = await make(source.id, "Retained source key"),
    master = await make(target.id, "Survivor");
  const merge = await post("/api/v1/consolidation/preview", {
    selection: { keys: [master.key, duplicate.key], includeDescendants: false },
    action: {
      kind: "merge",
      groups: [{ masterKey: master.key, duplicateKeys: [duplicate.key] }],
      preserveAllSourceContent: true,
    },
  });
  expect(merge.statusCode, merge.body).toBe(200);
  expect((await post(`/api/v1/consolidation/${merge.json().id}/confirm`)).statusCode).toBe(200);
  // Valid retained local registry rows on a legacy tombstone; no remote URL is fetched.
  for (const [id, kind, url, documentId] of [
    ["retained-wiki", "yourwiki", "https://wiki.synthetic.invalid/private", "synthetic-private-document"],
    ["retained-web", "web", "https://synthetic.invalid/old", null],
  ] as const)
    await app.db
      .prepare(
        "INSERT INTO ticket_web_links(id,ticket_id,kind,url,document_id,position,created_at) VALUES(?,?,?,?,?,0,1)",
      )
      .run(id, duplicate.id, kind, url, documentId);
  const data = await inv(source.id);
  expect(data.dependencies).toContainEqual({ kind: "documentReferences", count: 1, resolution: "retain_inactive" });
  expect(data.dependencies).toContainEqual({ kind: "externalLinks", count: 1, resolution: "retain_inactive" });
  expect(data).toMatchObject({
    remoteDocumentsChecked: false,
    externalBacklinksChecked: false,
    referenceCoverage: "registered_local_links_only",
  });
  expect(JSON.stringify(data)).not.toContain("synthetic-private-document");
  expect(JSON.stringify(data)).not.toContain("https://");
  const stale = await preview(source.id);
  await app.db
    .prepare("UPDATE ticket_web_links SET url='https://synthetic.invalid/reviewed' WHERE id='retained-web'")
    .run();
  expect((await confirm(stale)).statusCode).toBe(409);
  const snapshot = async () => ({
    links: await app.db.prepare("SELECT * FROM ticket_web_links WHERE ticket_id=? ORDER BY id").all(duplicate.id),
    history: await app.db.prepare("SELECT * FROM ticket_history WHERE ticket_id=? ORDER BY id").all(duplicate.id),
    grants: await app.db.prepare("SELECT * FROM access_grants WHERE space_id=? ORDER BY id").all(source.id),
  });
  const before = await snapshot(),
    remove = await preview(source.id);
  expect((await confirm(remove)).statusCode).toBe(200);
  expect(await snapshot()).toEqual(before);
  for (const id of ["retained-web", "retained-wiki"]) {
    const blocked = await admin.request("DELETE", `/api/v1/web-links/${id}`, undefined, await csrf(admin));
    expect(blocked.statusCode, blocked.body).toBe(404);
  }
  const activeMaster = (await admin.request("GET", `/api/v1/tickets/${master.key}`)).json<Ticket>();
  const aliasEdit = await admin.request(
    "PATCH",
    `/api/v1/tickets/${duplicate.key}`,
    { version: activeMaster.version, title: "Reviewed survivor edit" },
    await csrf(admin),
  );
  expect(aliasEdit.statusCode, aliasEdit.body).toBe(200);
  expect(aliasEdit.json().id).toBe(master.id);
  expect(await snapshot()).toEqual(before);
  const restore = await preview(source.id);
  expect((await confirm(restore)).statusCode).toBe(200);
  expect(await snapshot()).toEqual(before);
  expect((await admin.request("GET", `/api/v1/tickets/${duplicate.key}`)).json().key).toBe(master.key);
  await app.db
    .prepare(
      "INSERT INTO ticket_web_links(id,ticket_id,kind,url,position,created_at) VALUES('active-master-web',?,'web','https://synthetic.invalid/active',0,1)",
    )
    .run(master.id);
  const activeDelete = await admin.request(
    "DELETE",
    "/api/v1/web-links/active-master-web",
    undefined,
    await csrf(admin),
  );
  expect(activeDelete.statusCode, activeDelete.body).toBe(200);
  expect(await snapshot()).toEqual(before);
});
