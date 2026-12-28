import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board, BoardView } from "@yourtask/contracts";
import { CARD_LIMIT } from "../src/boards/model.js";
import { createTestApp, csrf, signIn } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { ticketService } from "../src/tickets/service.js";
import { tqlService } from "../src/tickets/tql-service.js";
import type { UserRow } from "../src/auth/sessions.js";
let app: FastifyInstance;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

test("board hydrates only its page, counts old Done and bounds chip/lane queries", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const statuses = (await app.db
    .prepare(
      `SELECT s.id, s.category FROM scheme_statuses s
    JOIN status_schemes sc ON sc.id = s.scheme_id WHERE sc.type_id = 'type-story' AND sc.space_id IS NULL`,
    )
    .all()) as { id: string; category: string }[];
  const open = statuses.find((s) => s.category !== "done")!.id;
  const done = statuses.find((s) => s.category === "done")!.id;
  const visible = CARD_LIMIT + 150;
  await insertLoadTickets(app.db, "space-production", visible + 150, (index) => ({
    statusId: index > visible ? done : open,
    title: `Selection ${index}`,
    fields: {},
  }));
  await app.db
    .prepare("UPDATE tickets SET status_changed_at = ? WHERE status_id = ?")
    .run(Date.now() - 90 * 86400000, done);
  const created = await admin.request(
    "POST",
    "/api/v1/boards",
    {
      name: "Bounded selection",
      spaceId: "space-production",
      query: "",
      doneDays: 14,
      tqlChips: [
        { id: "all", name: "All", query: "type = story" },
        { id: "none", name: "None", query: "priority = urgent" },
      ],
      tqlLanes: [{ id: "stories", name: "Stories", query: "type = story" }],
    },
    await csrf(admin),
  );
  expect(created.statusCode, created.body).toBe(201);
  const board = created.json() as Board;
  const originalPrepare = app.db.prepare.bind(app.db);
  const hydrated: number[] = [];
  const isCardProjection = (sql: string) => sql.includes("AS aged") && sql.includes("JOIN tickets t ON t.id = j.value");
  const prepare = vi.spyOn(app.db, "prepare").mockImplementation((sql) => {
    const statement = originalPrepare(sql);
    if (!isCardProjection(sql)) return statement;
    return new Proxy(statement, {
      get(target, key, receiver) {
        if (key === "all")
          return async (...args: unknown[]) => {
            hydrated.push((JSON.parse(args[args.length - 1] as string) as string[]).length);
            return await target.all(...args);
          };
        return Reflect.get(target, key, receiver);
      },
    });
  });
  const result = await admin.request("GET", `/api/v1/boards/${board.id}`);
  expect(result.statusCode, result.body).toBe(200);
  const view = result.json() as BoardView & { overflow: number };
  expect(view.cards).toHaveLength(CARD_LIMIT);
  expect(hydrated).toEqual([CARD_LIMIT]);
  expect(view.hiddenDone).toBe(150);
  expect(view.overflow).toBe(150);
  expect(view.cards.map((card) => Number(card.key.split("-")[1]))).toEqual(
    Array.from({ length: CARD_LIMIT }, (_, i) => visible - i),
  );
  expect(view.chipHits.all).toHaveLength(CARD_LIMIT);
  expect(view.chipHits.none).toEqual([]);
  expect(view.laneHits.stories).toHaveLength(CARD_LIMIT);
  const boardQueries = prepare.mock.calls.map(([sql]) => sql);
  if (app.db.dialect === "postgres") {
    const pageQueries = boardQueries.filter((sql) => sql.includes("count(*) OVER () AS total"));
    expect(pageQueries).toHaveLength(1);
    expect(pageQueries[0]).toContain("SELECT t.id, count(*) OVER");
  }
  const anna = (await signIn(app, { login: "anna" })).user;
  const userId = (await anna.request("GET", "/api/v1/me")).json().user.id;
  await app.db
    .prepare(
      "UPDATE access_grants SET is_test=0 WHERE subject_id=? AND space_id='space-production' AND profile_id='profile-member'",
    )
    .run(userId);
  const viewer = {
    ...((await app.db.prepare("SELECT * FROM users WHERE id = ?").get(userId)) as object),
    isTest: false,
  } as UserRow;
  const tickets = ticketService(app.db, "AOS");
  const tql = tqlService(app.db, tickets);
  const ctx = await tickets.access.context(viewer);
  // An additional scoped view role preserves global access but requires the ACL fallback.
  const scoped = { ...ctx, grants: [...ctx.grants, { ...ctx.grants[0]!, branchId: view.cards[0]!.id }] };
  expect(await tickets.access.sqlReadScope(scoped, new Set(), true)).toBeNull();
  const page = await tql.match(viewer, await tql.parse("type = story"), {
    ctx: scoped,
    doneBefore: Date.now() - 14 * 86400000,
    fullOnly: true,
    page: { offset: 100, limit: 2 },
  });
  expect(page.total).toBe(visible);
  expect(page.hiddenDone).toBe(150);
  expect(page.ids).toEqual(view.cards.slice(100, 102).map((card) => card.id));
  expect(page.accs.size).toBe(2);

  const queries = boardQueries;
  const candidates = queries.filter((sql) => sql.includes("CASE WHEN (") && sql.includes("AS hit_0"));
  expect(candidates).toHaveLength(1);
  expect(candidates[0]).toContain("AS hit_2");
  expect(queries.filter((sql) => sql.includes("SELECT t.id, t.type_id"))).toHaveLength(1);
  const projections = queries.filter(isCardProjection);
  expect(projections).toHaveLength(1);
  expect(projections[0]).not.toMatch(/t\.(?:\*|description\b|checklist\b)/i);
}, 30000);

test("SQL visibility agrees with ACL fallback for title-only, inherited and allow-list restrictions", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const anna = (await signIn(app, { login: "anna" })).user;
  const userId = (await anna.request("GET", "/api/v1/me")).json().user.id;
  const viewer = {
    ...((await app.db.prepare("SELECT * FROM users WHERE id = ?").get(userId)) as object),
    isTest: false,
  } as UserRow;
  const tickets = ticketService(app.db, "AOS");
  const tql = tqlService(app.db, tickets);
  const created: { id: string }[] = [];
  for (let i = 0; i < 4; i++) {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      {
        spaceId: "space-production",
        typeId: "type-story",
        title: `Visibility ${i}`,
      },
      await csrf(admin),
    );
    expect(response.statusCode, response.body).toBe(201);
    created.push(response.json());
  }
  await app.db.prepare("UPDATE tickets SET visibility = 'title_only' WHERE id = ?").run(created[0]!.id);
  for (const id of [created[0]!.id, created[1]!.id])
    await app.db
      .prepare("INSERT INTO ticket_restrictions (ticket_id, source_id) VALUES (?, ?)")
      .run(id, created[0]!.id);
  await app.db
    .prepare("INSERT INTO ticket_rework (ticket_id,feature_id) VALUES (?,?)")
    .run(created[2]!.id, created[0]!.id);
  const compare = async () => {
    for (const q of ["", 'text ~ "Visibility"', "order by created asc"]) {
      const query = await tql.parse(q);
      const all = await tql.match(viewer, query, {});
      for (const offset of [0, 1, 8]) {
        const page = await tql.match(viewer, query, { page: { offset, limit: 2 } });
        expect(page.total).toBe(all.total);
        expect(page.ids).toEqual(all.ids.slice(offset, offset + 2));
      }
    }
  };
  expect(await tickets.access.sqlReadScope(await tickets.access.context(viewer), new Set(), false)).not.toBeNull();
  await compare();
  await app.db
    .prepare("INSERT INTO ticket_visibility_allow (ticket_id,subject_kind,subject_id) VALUES (?,'person',?)")
    .run(created[0]!.id, userId);
  await compare();
  await app.db.prepare("DELETE FROM ticket_visibility_allow WHERE ticket_id = ?").run(created[0]!.id);
  await app.db.prepare("UPDATE tickets SET visibility = 'hidden' WHERE id = ?").run(created[0]!.id);
  await compare();
  await app.db.prepare("UPDATE spaces SET access_policy = 'direct' WHERE id = 'space-production'").run();
  await compare();
});

test("batched masks use one read and intersect every effective profile without retaining results", async () => {
  app = await createTestApp();
  const access = ticketService(app.db, "AOS").access;
  const profiles = (await app.db.prepare("SELECT id FROM access_profiles ORDER BY id LIMIT 2").all()) as {
    id: string;
  }[];
  const one = profiles[0]!.id;
  const two = profiles[1]!.id;
  await app.db.prepare("DELETE FROM field_masks WHERE field_id = 'field-coordinator'").run();
  await app.db.prepare("INSERT INTO field_masks (field_id,profile_id) VALUES ('field-coordinator',?)").run(one);
  const prepare = vi.spyOn(app.db, "prepare");
  const groups = new Map([
    ["none", new Set<string>()],
    ["one", new Set([one])],
    ["both", new Set([one, two])],
  ]);
  const masks = await access.maskedFieldsFor(groups);
  expect(prepare.mock.calls.filter(([sql]) => sql.includes("FROM field_masks"))).toHaveLength(1);
  expect(masks.get("none")).toEqual(new Set());
  expect(masks.get("one")?.has("coordinator")).toBe(true);
  expect(masks.get("both")?.has("coordinator")).toBe(false);
  await app.db.prepare("INSERT INTO field_masks (field_id,profile_id) VALUES ('field-coordinator',?)").run(two);
  expect((await access.maskedFieldsFor(groups)).get("both")?.has("coordinator")).toBe(true);
});
