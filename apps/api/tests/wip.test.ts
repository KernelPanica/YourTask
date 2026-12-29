import { makeReader } from "./scenario-rights.js";
import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { BoardWip, Me, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { allLoads, workload } from "../src/wip/service.js";

let app: FastifyInstance;
afterEach(async () => app?.close());
async function send(user: Client, method: string, path: string, body?: unknown, status = 200) {
  const response = await user.request(method, path, body, method === "GET" ? undefined : await csrf(user));
  expect(response.statusCode, response.body).toBe(status);
  return response.json();
}
async function fixture() {
  app = await createTestApp();
  const { user: admin } = await signIn(app, { login: "admin" });
  const { user: person } = await signIn(app, { login: "anna" });
  const { user: pm } = await signIn(app, { login: "ben" });
  const { user: outsider } = await signIn(app, { login: "vera" });
  const ids = await Promise.all(
    [admin, person, pm, outsider].map(async (user) => ((await send(user, "GET", "/api/v1/me")) as Me).user.id),
  );
  const [adminId, personId, pmId, outsiderId] = ids as [string, string, string, string];
  await app.db.prepare("UPDATE users SET is_test=1 WHERE id=?").run(outsiderId);
  await makeReader(app, outsiderId);
  await app.db.prepare("UPDATE users SET wip_limit=1 WHERE id=?").run(personId);
  await send(admin, "POST", "/api/v1/feature-teams", { name: "WIP one", pmId, memberIds: [personId] }, 201);
  await send(admin, "POST", "/api/v1/feature-teams", { name: "WIP two", pmId, memberIds: [personId] }, 201);
  const make = async () => {
    const ticket = (await send(
      admin,
      "POST",
      "/api/v1/tickets",
      { spaceId: "space-production", typeId: "type-task", title: "WIP isolated" },
      201,
    )) as Ticket;
    const status = (await app.db
      .prepare(
        "SELECT id FROM scheme_statuses WHERE category='in_progress' AND waiting=0 AND scheme_id=(SELECT scheme_id FROM scheme_statuses WHERE id=?) LIMIT 1",
      )
      .get(ticket.statusId)) as { id: string };
    await app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(status.id, ticket.id);
    return ticket;
  };
  return { admin, person, pm, outsider, adminId, personId, pmId, make };
}

test("personal load deduplicates all assignees and tester, excludes waiting, and restricts audience", async () => {
  const f = await fixture();
  for (let i = 0; i < 2; i++) {
    const ticket = await f.make();
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0),(?,?,'tester',0)")
      .run(ticket.id, f.personId, ticket.id, f.personId);
  }
  const wait = await f.make();
  await app.db
    .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
    .run(wait.id, f.personId);
  const waiting = (await app.db.prepare("SELECT id FROM scheme_statuses WHERE waiting=1 LIMIT 1").get()) as {
    id: string;
  };
  await app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(waiting.id, wait.id);
  const self = (await send(f.person, "GET", "/api/v1/wip?spaceId=space-production")) as BoardWip;
  expect(self.banner.find((x) => x.person.id === f.personId)).toMatchObject({ load: 2, norm: 1, level: "over" });
  const managed = (await send(f.pm, "GET", "/api/v1/wip?spaceId=space-production")) as BoardWip;
  expect(managed.panel.map((x) => x.person.id)).toContain(f.personId);
  const stranger = (await send(f.outsider, "GET", "/api/v1/wip?spaceId=space-production")) as BoardWip;
  expect(stranger.panel.some((x) => x.person.id === f.personId)).toBe(false);
  expect(stranger.banner).toEqual([]);
  const admin = (await send(f.admin, "GET", "/api/v1/wip?spaceId=space-production")) as BoardWip;
  expect(admin.banner).toEqual([]);
  expect(admin.panel.map((x) => x.person.id)).toContain(f.personId);
});

test("explicit status policy survives renames and drives personal load, search and notifications", async () => {
  const f = await fixture();
  const done = (await app.db
    .prepare(
      "SELECT id FROM scheme_statuses WHERE category='done' AND scheme_id=(SELECT scheme_id FROM scheme_statuses WHERE id='status-task-backlog') LIMIT 1",
    )
    .get()) as { id: string };
  const makeDone = async () => {
    const ticket = await f.make();
    await app.db
      .prepare("UPDATE tickets SET status_id=?, outcome='fixed', status_changed_at=? WHERE id=?")
      .run(done.id, 1, ticket.id);
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0),(?,?,'tester',0)")
      .run(ticket.id, f.personId, ticket.id, f.personId);
    return ticket;
  };
  const kept = [await makeDone(), await makeDone()];
  const cancelled = await makeDone();
  const archived = await makeDone();
  const deleted = await makeDone();
  const redirected = await makeDone();
  const absence = await makeDone();
  await app.db.prepare("UPDATE tickets SET outcome='cancelled' WHERE id=?").run(cancelled.id);
  await app.db.prepare("UPDATE tickets SET archived_at=1, archive_reason='done' WHERE id=?").run(archived.id);
  await app.db.prepare("UPDATE tickets SET deleted_at=1 WHERE id=?").run(deleted.id);
  await app.db.prepare("UPDATE tickets SET type_id='type-absence' WHERE id=?").run(absence.id);
  await app.db
    .prepare("INSERT INTO ticket_redirects(source_id,target_id,created_by,created_at) VALUES (?,?,?,?)")
    .run(redirected.id, kept[0]!.id, f.adminId, 1);
  const active = [await f.make(), await f.make()];
  await app.db
    .prepare("UPDATE scheme_statuses SET name='To Research' WHERE id=(SELECT status_id FROM tickets WHERE id=?)")
    .run(active[0]!.id);
  const next = await f.make();
  const research = await f.make();
  await app.db
    .prepare(
      "UPDATE scheme_statuses SET name='Renamed queue',category='in_progress',waiting=0,counts_load=0,counts_person_limit=0 WHERE id='status-task-backlog'",
    )
    .run();
  await app.db.prepare("UPDATE tickets SET status_id='status-task-backlog' WHERE id=?").run(research.id);
  await app.db
    .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'tester',0)")
    .run(research.id, f.personId);
  expect((await allLoads(app.db)).find((x) => x.person.id === f.personId)?.load).toBe(0);
  for (const ticket of active) {
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
      .run(ticket.id, f.personId);
  }
  expect((await allLoads(app.db)).find((x) => x.person.id === f.personId)).toMatchObject({ load: 2, level: "over" });
  const result = await send(f.person, "GET", "/api/v1/search?q=overloaded()");
  expect(result.items.map((item: Ticket) => item.key).sort()).toEqual(active.map((t) => t.key).sort());
  const { scanOverload } = await import("../src/wip/notifications.js");
  const start = Date.UTC(2026, 11, 1, 13);
  await scanOverload(app.db, start);
  await scanOverload(app.db, start + 15 * 60_000);
  const notices = (await send(f.person, "GET", "/api/v1/notifications")).items.filter(
    (x: { kind: string }) => x.kind === "overload",
  );
  expect(notices).toHaveLength(1);
  expect(notices[0].entries.map((x: { ticket: { id: string } }) => x.ticket.id).sort()).toEqual(
    active.map((x) => x.id).sort(),
  );
  for (const ticket of active)
    await app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(done.id, ticket.id);
  await app.db.prepare("UPDATE spaces SET wip_mode='block' WHERE id='space-production'").run();
  await send(f.admin, "PATCH", `/api/v1/tickets/${next.key}`, {
    version: next.version,
    people: { assigneeIds: [f.personId] },
  });
});

test("scoped workload preserves complete-team privacy and test visibility", async () => {
  const f = await fixture();
  const team = (await app.db.prepare("SELECT id FROM feature_teams WHERE name='WIP one'").get()) as { id: string };
  await app.db
    .prepare("INSERT INTO feature_team_members(team_id,user_id,created_at) VALUES (?,?,?)")
    .run(team.id, f.pmId, Date.now());
  const ticket = await f.make();
  await app.db
    .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
    .run(ticket.id, f.personId);
  const viewer = (await orm(app.db).select().from(users).all()).find((user) => user.id === f.personId)!;
  const full = await allLoads(app.db, viewer.isTest);
  const own = await workload(app.db, viewer);
  expect(own.panel).toEqual(full.filter((load) => load.person.id === viewer.id));
  expect(own.teams.some((item) => item.id === team.id)).toBe(false);
  const pm = (await orm(app.db).select().from(users).all()).find((user) => user.id === f.pmId)!;
  const managed = await workload(app.db, pm);
  expect(managed.teams.find((item) => item.id === team.id)).toMatchObject({ size: 2 });
  expect(managed.panel.find((item) => item.person.id === f.personId)).toEqual(
    (await allLoads(app.db, pm.isTest)).find((load) => load.person.id === f.personId),
  );
  // A test-only team member is absent from both load and eligible team size for a normal viewer.
  await app.db.prepare("UPDATE users SET is_test=1 WHERE id=?").run(f.pmId);
  await app.db.prepare("UPDATE users SET is_test=0 WHERE id=?").run(f.personId);
  await app.db.prepare("UPDATE feature_teams SET is_test=0 WHERE id=?").run(team.id);
  const normal = await workload(app.db, { ...viewer, isTest: false });
  expect(normal.panel.some((load) => load.person.id === f.pmId)).toBe(false);
  expect(normal.teams.find((item) => item.id === team.id)).toMatchObject({ size: 1 });
});

test("blocks assignment atomically and requires an authorized override reason recorded in history", async () => {
  const f = await fixture();
  const first = await f.make();
  await app.db
    .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
    .run(first.id, f.personId);
  const next = await f.make();
  await app.db.prepare("UPDATE spaces SET wip_mode='block' WHERE id='space-production'").run();
  const patch = { version: next.version, people: { assigneeIds: [f.personId] } };
  const blocked = await send(f.admin, "PATCH", `/api/v1/tickets/${next.key}`, patch, 409);
  expect(blocked.code).toBe("wip_blocked");
  expect(await app.db.prepare("SELECT count(*) AS n FROM ticket_people WHERE ticket_id=?").get(next.id)).toEqual({
    n: 0,
  });
  await send(f.admin, "PATCH", `/api/v1/tickets/${next.key}`, { ...patch, wipOverride: { reason: "" } }, 400);
  const saved = (await send(f.admin, "PATCH", `/api/v1/tickets/${next.key}`, {
    ...patch,
    wipOverride: { reason: "Urgent release" },
  })) as Ticket;
  expect(saved.people.assignees.map((x) => x.id)).toContain(f.personId);
  const history = await send(f.admin, "GET", `/api/v1/tickets/${next.key}/history`);
  expect(JSON.stringify(history)).toContain("Urgent release");
  await send(f.admin, "PATCH", `/api/v1/tickets/${next.key}`, { version: saved.version, title: "Still editable" });
});

test("the first load scan initializes a large directory in chunks and leaves stable rows alone", async () => {
  app = await createTestApp();
  const { scanOverload } = await import("../src/wip/notifications.js");
  const now = Date.parse("2026-06-05T15:00:00Z");
  for (let start = 0; start < 420; start += 60) {
    const ids = Array.from({ length: 60 }, (_, i) => "wip-setup-" + (start + i));
    await app.db
      .prepare(
        `INSERT INTO users (id,name,created_at,updated_at,is_test) VALUES ${ids.map(() => "(?,?,?, ?,1)").join(",")}`,
      )
      .run(...ids.flatMap((id) => [id, id, now, now]));
  }
  const spy = vi.spyOn(app.db, "prepare");
  const batches = () =>
    spy.mock.calls.filter(([sql]) => sql.includes("INSERT INTO overload_state(user_id,overloaded,pending)"));
  try {
    await scanOverload(app.db, now);
    expect(
      await app.db
        .prepare(
          "SELECT count(*) AS n FROM overload_state WHERE user_id LIKE 'wip-setup-%' AND overloaded=0 AND pending=0",
        )
        .get(),
    ).toEqual({ n: 420 });
    expect(batches()).toHaveLength(2);
    spy.mockClear();
    await scanOverload(app.db, now + 60000);
    expect(batches()).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

test("overload notices wait fifteen minutes and do not duplicate on the same day", async () => {
  const f = await fixture();
  const { scanOverload } = await import("../src/wip/notifications.js");
  const start = Date.UTC(2026, 11, 1, 13);
  for (let i = 0; i < 2; i++) {
    const ticket = await f.make();
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
      .run(ticket.id, f.personId);
  }
  await scanOverload(app.db, start);
  const notices = async () =>
    (await send(f.person, "GET", "/api/v1/notifications")).items.filter((x: { kind: string }) => x.kind === "overload");
  expect(await notices()).toHaveLength(0);
  await scanOverload(app.db, start + 15 * 60_000);
  expect(await notices()).toHaveLength(1);
  await scanOverload(app.db, start + 16 * 60_000);
  expect(await notices()).toHaveLength(1);
  await app.db.prepare("UPDATE users SET wip_limit=99 WHERE id=?").run(f.personId);
  await scanOverload(app.db, start + 17 * 60_000);
  await app.db.prepare("UPDATE users SET wip_limit=1 WHERE id=?").run(f.personId);
  await scanOverload(app.db, start + 18 * 60_000);
  await scanOverload(app.db, start + 34 * 60_000);
  expect(await notices()).toHaveLength(1);
});

test("enforces scheme and parent zone limits on the real creation route", async () => {
  const f = await fixture();
  const first = await f.make();
  const state = (await app.db
    .prepare("SELECT s.scheme_id,s.name FROM tickets t JOIN scheme_statuses s ON s.id=t.status_id WHERE t.id=?")
    .get(first.id)) as { scheme_id: string; name: string };
  await app.db.prepare("UPDATE spaces SET wip_mode='block' WHERE id='space-production'").run();
  await app.db.prepare("UPDATE scheme_statuses SET position=position+10 WHERE scheme_id=?").run(state.scheme_id);
  await app.db
    .prepare("UPDATE scheme_statuses SET position=0 WHERE id=(SELECT status_id FROM tickets WHERE id=?)")
    .run(first.id);
  await app.db.prepare("UPDATE status_schemes SET wip_limit=1 WHERE id=?").run(state.scheme_id);
  await send(
    f.admin,
    "POST",
    "/api/v1/tickets",
    { spaceId: "space-production", typeId: "type-task", title: "Blocked by scheme" },
    409,
  );
  await app.db.prepare("UPDATE status_schemes SET wip_limit=NULL WHERE id=?").run(state.scheme_id);
  const board = await send(
    f.admin,
    "POST",
    "/api/v1/boards",
    { spaceId: "space-production", name: "WIP limit board", query: "type = task" },
    201,
  );
  await send(f.admin, "PUT", `/api/v1/boards/${board.id}/zones`, {
    zones: [
      { id: "parent", key: "parent", name: "Limited parent", parentId: null, position: 0, statuses: [], wipLimit: 1 },
      {
        id: "child",
        key: "child",
        name: "Child",
        parentId: "parent",
        position: 0,
        statuses: [state.name],
        wipLimit: null,
      },
    ],
  });
  const blocked = await send(
    f.admin,
    "POST",
    "/api/v1/tickets",
    { spaceId: "space-production", typeId: "type-task", title: "Blocked by zone" },
    409,
  );
  expect(blocked.wip.zone).toMatchObject({ name: "Limited parent", count: 2, limit: 1 });
  expect(
    ((await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE title LIKE 'Blocked by%'").get()) as { n: number })
      .n,
  ).toBe(0);
});

test("settings are administrator-only and mode changes enforce scoped access", async () => {
  const f = await fixture();
  await send(
    f.pm,
    "PUT",
    "/api/v1/wip/settings",
    { defaultNorm: 5, windowMinutes: 15, teamShare: 34, digestHour: 9 },
    403,
  );
  await send(f.admin, "PUT", "/api/v1/wip/settings", {
    defaultNorm: 5,
    windowMinutes: 15,
    teamShare: 34,
    digestHour: 9,
  });
  await send(f.pm, "PUT", "/api/v1/wip/mode", { spaceId: "space-production", mode: "block" });
  await send(f.admin, "PUT", "/api/v1/wip/mode", { spaceId: "space-production", mode: "block" });
  expect((await send(f.person, "GET", "/api/v1/wip?spaceId=space-production")).blocked).toBe(true);
});

test("overloaded search uses the same calculator and keeps other people private", async () => {
  const f = await fixture();
  const tickets = [];
  for (let i = 0; i < 2; i++) {
    const ticket = await f.make();
    tickets.push(ticket);
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'tester',0)")
      .run(ticket.id, f.personId);
  }
  const query = "/api/v1/search?q=overloaded()";
  const own = await send(f.person, "GET", query);
  expect(own.items.map((x: Ticket) => x.key).sort()).toEqual(tickets.map((x) => x.key).sort());
  const stranger = await send(f.outsider, "GET", query);
  expect(stranger.items).toEqual([]);
});

test("story in Test counts every performer and tester across spaces and active absence lowers the norm to zero", async () => {
  const f = await fixture();
  const another = await send(f.admin, "POST", "/api/v1/spaces", { name: "WIP second space" }, 201);
  const story = (await send(
    f.admin,
    "POST",
    "/api/v1/tickets",
    { spaceId: another.id, typeId: "type-story", title: "Testing all participants" },
    201,
  )) as Ticket;
  const testStatus = (await app.db
    .prepare(
      "SELECT id FROM scheme_statuses WHERE name='Test' AND scheme_id=(SELECT scheme_id FROM scheme_statuses WHERE id=?) LIMIT 1",
    )
    .get(story.statusId)) as { id: string };
  await app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(testStatus.id, story.id);
  await app.db
    .prepare(
      "INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0),(?,?,'assignee',1),(?,?,'tester',0)",
    )
    .run(story.id, f.personId, story.id, f.pmId, story.id, f.adminId);
  const today = new Date().toISOString().slice(0, 10);
  await send(
    f.admin,
    "POST",
    "/api/v1/tickets",
    {
      spaceId: "space-production",
      typeId: "type-absence",
      title: "Out today",
      startDate: today,
      endDate: today,
      people: { assigneeIds: [f.personId] },
    },
    201,
  );
  const load = (await send(f.admin, "GET", "/api/v1/wip?spaceId=space-production")) as BoardWip;
  expect(load.panel.find((x) => x.person.id === f.personId)).toMatchObject({ load: 1, norm: 0, level: "over" });
  expect(load.panel.find((x) => x.person.id === f.pmId)).toMatchObject({ load: 1 });
  expect(load.panel.find((x) => x.person.id === f.adminId)).toMatchObject({ load: 1 });
});

test("queued overload email and existing bell details disappear when manager responsibility is revoked", async () => {
  const f = await fixture();
  const { scanOverload } = await import("../src/wip/notifications.js");
  const { notifier } = await import("../src/notifications/service.js");
  const { createEmailWorker } = await import("../src/notifications/email.js");
  await app.db
    .prepare(
      "INSERT INTO notification_email_settings(user_id,enabled,mode,timezone,morning_hour) VALUES (?,1,'batched','UTC',9)",
    )
    .run(f.pmId);
  notifier(app.db).enableEmailQueue();
  for (let i = 0; i < 2; i++) {
    const ticket = await f.make();
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
      .run(ticket.id, f.personId);
  }
  const start = Date.UTC(2026, 11, 1, 13);
  await scanOverload(app.db, start);
  await scanOverload(app.db, start + 15 * 60_000);
  const notices = async () =>
    (await send(f.pm, "GET", "/api/v1/notifications")).items.filter((x: { kind: string }) => x.kind === "overload");
  expect(await notices()).toHaveLength(2);
  await app.db.prepare("UPDATE feature_teams SET pm_id=NULL WHERE pm_id=?").run(f.pmId);
  expect(await notices()).toHaveLength(0);
  const sent: unknown[] = [];
  const worker = createEmailWorker(app.db, {
    from: "tasks@example.test",
    publicUrl: "https://example.test",
    transport: {
      async send(message) {
        sent.push(message);
      },
    },
    batchMs: 0,
    clock: () => Date.now() + 60_000,
  });
  await worker.run();
  await worker.close();
  expect(sent).toHaveLength(0);
});

test("scheme limit is editable via API and survives legacy saves and scoped cloning", async () => {
  const f = await fixture();
  const path = "/api/v1/ticket-types/type-task/scheme";
  const original = await send(f.admin, "GET", path);
  expect(original.wipLimit).toBeNull();
  const body = { strictOrder: original.strictOrder, statuses: original.statuses };
  const changed = await send(f.admin, "PUT", path, { ...body, wipLimit: 4 });
  expect(changed.wipLimit).toBe(4);
  expect((await send(f.admin, "PUT", path, body)).wipLimit).toBe(4);
  const scoped = await send(f.admin, "PUT", path, { ...body, spaceId: "space-production" });
  expect(scoped.wipLimit).toBe(4);
  expect(
    (await send(f.admin, "PUT", path, { ...body, spaceId: "space-production", wipLimit: null })).wipLimit,
  ).toBeNull();
  await send(f.admin, "PUT", path, { ...body, wipLimit: 0 }, 400);
  expect((await send(f.admin, "GET", path)).wipLimit).toBe(4);
});

test("PM bell has a live entry per team while the person has a single personal entry", async () => {
  const f = await fixture();
  const { scanOverload } = await import("../src/wip/notifications.js");
  for (let i = 0; i < 2; i++) {
    const ticket = await f.make();
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
      .run(ticket.id, f.personId);
  }
  const now = Date.UTC(2026, 11, 1, 13);
  await scanOverload(app.db, now);
  await scanOverload(app.db, now + 15 * 60_000);
  const rows = (await app.db
    .prepare("SELECT live_key FROM notifications WHERE user_id=? AND kind='overload'")
    .all(f.pmId)) as {
    live_key: string;
  }[];
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((x) => x.live_key)).size).toBe(2);
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM notifications WHERE user_id=? AND kind='overload'").get(f.personId),
  ).toEqual({ n: 1 });
  await scanOverload(app.db, now + 16 * 60_000);
  expect(
    await app.db.prepare("SELECT count(*) AS n FROM notifications WHERE user_id=? AND kind='overload'").get(f.pmId),
  ).toEqual({ n: 2 });
});

test("board move between active zones warns by default, blocks in block mode, and accepts a reasoned exception", async () => {
  const f = await fixture();
  const path = "/api/v1/ticket-types/type-task/scheme";
  const scheme = await send(f.admin, "GET", path);
  const saved = await send(f.admin, "PUT", path, {
    strictOrder: false,
    statuses: [
      ...scheme.statuses,
      {
        name: "WIP destination",
        category: "in_progress",
        waiting: false,
        outcomes: [],
        requirements: [],
        responsibleRoles: [],
        freezeRequirements: false,
      },
    ],
  });
  const target = saved.statuses.find((s: { name: string }) => s.name === "WIP destination");
  const existing = await f.make();
  await app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(target.id, existing.id);
  const moving = await f.make();
  const current = (await send(f.admin, "GET", `/api/v1/tickets/${moving.key}`)) as Ticket;
  const origin = saved.statuses.find((s: { id: string }) => s.id === current.statusId);
  const board = await send(
    f.admin,
    "POST",
    "/api/v1/boards",
    { spaceId: "space-production", name: "WIP move board", query: "type = task" },
    201,
  );
  await send(f.admin, "PUT", `/api/v1/boards/${board.id}/zones`, {
    zones: [
      {
        id: "origin",
        key: "origin",
        name: "Origin",
        parentId: null,
        position: 0,
        statuses: [origin.name],
        wipLimit: null,
      },
      {
        id: "destination",
        key: "destination",
        name: "Destination",
        parentId: null,
        position: 1,
        statuses: [target.name],
        wipLimit: 1,
      },
    ],
  });
  const input = { key: moving.key, version: current.version, zoneId: "destination", statusId: target.id };
  const warned = await send(f.admin, "POST", `/api/v1/boards/${board.id}/move`, input);
  expect(warned.ticket.statusId).toBe(target.id);
  await app.db.prepare("UPDATE tickets SET status_id=? WHERE id=?").run(current.statusId, moving.id);
  await send(f.admin, "PUT", "/api/v1/wip/mode", { spaceId: "space-production", mode: "block" });
  const next = { ...input, version: warned.ticket.version };
  const blocked = await send(f.admin, "POST", `/api/v1/boards/${board.id}/move`, next, 409);
  expect(blocked.wip.zone).toMatchObject({ name: "Destination", count: 2, limit: 1 });
  expect((await send(f.admin, "GET", `/api/v1/tickets/${moving.key}`)).statusId).toBe(current.statusId);
  const overridden = await send(f.admin, "POST", `/api/v1/boards/${board.id}/move`, {
    ...next,
    wipOverride: { reason: "Release unblock" },
  });
  expect(overridden.ticket.statusId).toBe(target.id);
});

test("an editor outside responsibility gets a generic block without global workload details", async () => {
  const f = await fixture();
  const outsiderId = ((await send(f.outsider, "GET", "/api/v1/me")) as Me).user.id;
  await app.db
    .prepare(
      "INSERT INTO access_profiles(id,key,name,rights,created_at,updated_at) VALUES ('wip-editor','wip-editor','WIP editor',?,1,1)",
    )
    .run(JSON.stringify({ view: ["all"], edit: ["all"], assign: ["all"] }));
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES ('wip-editor-grant','person',?,'space-production','wip-editor',1)",
    )
    .run(outsiderId);
  const first = await f.make();
  await app.db
    .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
    .run(first.id, f.personId);
  const next = await f.make();
  await send(f.admin, "PUT", "/api/v1/wip/mode", { spaceId: "space-production", mode: "block" });
  const response = await send(
    f.outsider,
    "PATCH",
    `/api/v1/tickets/${next.key}`,
    { version: next.version, people: { assigneeIds: [f.personId] } },
    409,
  );
  expect(response.wip).toEqual({ people: [], scheme: null, zone: null, canOverride: false });
  expect(JSON.stringify(response)).not.toContain("Анна");
});

test("block mode also rejects a queued assignment to someone already overloaded", async () => {
  const f = await fixture();
  for (let i = 0; i < 2; i++) {
    const ticket = await f.make();
    await app.db
      .prepare("INSERT INTO ticket_people(ticket_id,user_id,role,position) VALUES (?,?,'assignee',0)")
      .run(ticket.id, f.personId);
  }
  const queued = (await send(
    f.admin,
    "POST",
    "/api/v1/tickets",
    { spaceId: "space-production", typeId: "type-task", title: "Queued assignment" },
    201,
  )) as Ticket;
  await send(f.admin, "PUT", "/api/v1/wip/mode", { spaceId: "space-production", mode: "block" });
  await send(
    f.admin,
    "PATCH",
    `/api/v1/tickets/${queued.key}`,
    { version: queued.version, people: { assigneeIds: [f.personId] } },
    409,
  );
});
