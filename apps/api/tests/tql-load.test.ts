import { grantScenarioRights } from "./scenario-rights.js";
import { recordLoadMeasurement } from "./load-measure.js";
import { insertLoadTickets } from "./load-tickets.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  Board,
  BoardView,
  Ticket,
  FeatureTeam,
  Guild,
  ParentSuggestionsResponse,
  Person,
  SearchResult,
  Space,
  TicketSummary,
} from "@yourtask/contracts";
import { PARENT_SUGGESTIONS_DEADLINE_MS } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { SessionStore, sessionCookieName } from "../src/auth/sessions.js";
import { testConfig } from "../src/config.js";
import { orm } from "../src/db/index.js";

/**
 * R-3.4: поиск и TQL ≤ 1 с на 100 000 тикетов — глазами участника, с проверкой прав каждого найденного.
 * Тикеты заводятся прямо в базе (так быстрее, чем через API), триггеры полнотекста работают как обычно.
 */
const COUNT = 100_000;
let app: FastifyInstance;
let admin: Client;
let anna: Client;

beforeAll(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
  const people = (await admin.request("GET", "/api/v1/people")).json().items as Person[];
  const annaId = (people.find((item) => item.catalog?.username === "anna") as Person).id;
  const headers = await csrf(admin);
  const team = (
    await admin.request("POST", "/api/v1/feature-teams", { name: "Жабы", key: "Frogs", memberIds: [annaId] }, headers)
  ).json() as FeatureTeam;
  const guild = (await admin.request("POST", "/api/v1/guilds", { name: "ГД", key: "GD" }, headers)).json() as Guild;
  const space = ((await admin.request("GET", "/api/v1/spaces")).json().items as Space[]).find(
    (item) => item.slug === "production",
  ) as Space;
  const db = app.db;
  const statuses = (await db
    .prepare(
      `SELECT s.id, s.category FROM scheme_statuses s JOIN status_schemes sc ON sc.id = s.scheme_id
       WHERE sc.type_id = 'type-story' AND sc.space_id IS NULL ORDER BY s.position`,
    )
    .all()) as { id: string; category: string }[];
  const words = [
    "камера",
    "переключение",
    "интерфейс",
    "звук",
    "анимация",
    "баланс",
    "сервер",
    "сеть",
    "босс",
    "уровень",
  ];
  await insertLoadTickets(db, space.id, COUNT, (index, _id, now) => ({
    statusId: statuses[index % statuses.length]!.id,
    title:
      (process.env.YT30_LOAD === "1" && index <= 500 ? "yt30benchboard " : "") +
      words[index % words.length] +
      " " +
      words[(index * 7) % words.length] +
      " №" +
      index,
    description: "Описание задачи " + index + ": " + words[(index * 3) % words.length],
    fields: index % 3 === 0 ? { team: team.id, stream: [guild.id] } : index % 3 === 1 ? { stream: [guild.id] } : {},
    priority: ["lowest", "low", "normal", "high", "highest"][index % 5],
    createdAt: now - index * 60_000,
    updatedAt: now - index * 30_000,
    legacyNumber: index % 1000 === 0 ? "General #" + index : null,
    assignee: index % 10 === 0 ? annaId : undefined,
  }));
}, 300_000);
afterAll(async () => app?.close());

type Found = SearchResult<TicketSummary>;
async function timed(user: Client, q: string) {
  const started = performance.now();
  const response = await user.request("GET", `/api/v1/search?q=${encodeURIComponent(q)}&limit=100`);
  const wall = performance.now() - started;
  expect(response.statusCode, response.body).toBe(200);
  return { ...(response.json() as Found), wall };
}

describe(`search over ${COUNT.toLocaleString("en")} tickets (R-3.4: ≤ 1 s)`, () => {
  test.each([
    ["full text", "камера"],
    ["team board", "team = Frogs or involvedTeams = Frogs"],
    ["GD lead board", "stream = GD or assignee.guild = GD"],
    ["mine in work", "assignee = me() and statusCategory = active"],
    ["overdue-like with sorting", "statusCategory != done and priority >= high order by created desc"],
    ["old number", 'legacyNumber = "General #57000"'],
    ["key", "AOS-50000"],
  ])("%s as a member: %s", async (_label, q) => {
    const result = await timed(anna, q);
    expect(result.total).toBeGreaterThan(0);
    recordLoadMeasurement(
      `R-3.4 ${q}: ${Math.round(result.wall)} ms, server ${result.tookMs} ms, found ${result.total}\n`,
    );
    expect(result.wall, `${q}: ${Math.round(result.wall)} ms for ${result.total}`).toBeLessThan(1000);
  });
});

test("AI-06 suggests at most three parents before the deadline on 100,000 tickets", async () => {
  await grantScenarioRights(admin, anna, "space-production", { create: ["all"] });
  const headers = await csrf(anna);
  const started = performance.now();
  const response = await anna.request(
    "POST",
    "/api/v1/tickets/parent-suggestions",
    { spaceId: "space-production", typeId: "type-task", title: "камера переключение интерфейс" },
    headers,
  );
  const elapsed = performance.now() - started;
  expect(response.statusCode, response.body).toBe(200);
  const { items } = response.json() as ParentSuggestionsResponse;
  expect(items.length).toBeGreaterThan(0);
  expect(items.length).toBeLessThanOrEqual(3);
  recordLoadMeasurement(`AI-06 parent suggestions: ${Math.round(elapsed)} ms, ${items.length} results\n`);
  expect(elapsed).toBeLessThan(PARENT_SUGGESTIONS_DEADLINE_MS);
});

test.runIf(process.env.YT30_LOAD === "1")(
  "YT-30 mixed load from 120 people in waves of 40",
  async () => {
    const headers = await csrf(admin);
    const spaceId = "space-production";
    const makeBoard = await admin.request(
      "POST",
      "/api/v1/boards",
      { name: "YT-30 load benchmark", query: 'text ~ "yt30benchboard"', spaceId, doneDays: 365 },
      headers,
    );
    expect(makeBoard.statusCode, makeBoard.body).toBe(201);
    const boardId = (makeBoard.json() as Board).id;
    const parentResponse = await admin.request(
      "POST",
      "/api/v1/tickets",
      { spaceId, typeId: "type-story", title: "Load parent" },
      headers,
    );
    expect(parentResponse.statusCode, parentResponse.body).toBe(201);
    const parent = parentResponse.json() as Ticket;
    const view = await anna.request("GET", `/api/v1/boards/${boardId}`);
    expect((view.json() as BoardView).cards).toHaveLength(500);
    const config = testConfig();
    const sessions = new SessionStore(orm(app.db), config.secretKey, config.sessionTtlHours, config.sessionIdleMinutes);
    const createUser = app.db.prepare("INSERT INTO users(id,name,created_at,updated_at,is_test) VALUES (?,?,?,?,1)");
    const participants = await Promise.all(
      Array.from({ length: 120 }, async (_, index) => {
        const userId = `yt30-bench-${index}`;
        const now = Date.now();
        await createUser.run(userId, `Load participant ${index + 1}`, now, now);
        const { token } = await sessions.create({ userId, method: "password", mfa: false });
        return {
          cookie: `${sessionCookieName(false)}=${token}`,
          "x-yourtask-csrf": (await sessions.resolve(token, false))!.session.csrfToken,
        };
      }),
    );
    // All 120 synthetic users start without access. Only the 30 writers need creation.
    const writer = await admin.request(
      "POST",
      "/api/v1/access/profiles",
      {
        name: "Load writer",
        rights: { view: ["all"], create: ["all"] },
      },
      headers,
    );
    expect(writer.statusCode, writer.body).toBe(201);
    for (let index = 0; index < participants.length; index++) {
      const grant = await admin.request(
        "POST",
        "/api/v1/access/grants",
        {
          subject: { kind: "person", id: "yt30-bench-" + index },
          place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
          profileId: index % 4 === 3 ? writer.json().id : "profile-reader",
        },
        headers,
      );
      expect(grant.statusCode, grant.body).toBe(201);
    }
    const singleTicketStart = performance.now();
    const singleTicket = await app.inject({
      method: "GET",
      url: "/api/v1/tickets/AOS-50000",
      headers: participants[0]!,
    });
    const ticketMs = Math.round(performance.now() - singleTicketStart);
    expect(singleTicket.statusCode, singleTicket.body).toBe(200);
    const singleCreateStart = performance.now();
    const singleCreate = await app.inject({
      method: "POST",
      url: "/api/v1/tickets",
      headers: participants[3]!,
      payload: { spaceId, typeId: "type-task", title: "Load baseline child", parentKey: parent.key },
    });
    const createChildMs = Math.round(performance.now() - singleCreateStart);
    expect(singleCreate.statusCode, singleCreate.body).toBe(201);
    recordLoadMeasurement(`YT-30 SINGLE ${JSON.stringify({ ticketMs, createChildMs })}\n`);
    const timings = { board: [] as number[], search: [] as number[], ticket: [] as number[], create: [] as number[] };
    const query = [
      "AOS-50000",
      "камера",
      "team = Frogs or involvedTeams = Frogs",
      "stream = GD or assignee.guild = GD",
    ];
    const responses: { kind: keyof typeof timings; queryIndex: number; body: string }[] = [];
    const overall = performance.now();
    for (let start = 0; start < participants.length; start += 40) {
      await Promise.all(
        participants.slice(start, start + 40).map(async (auth, offset) => {
          const index = start + offset;
          const workload = offset % 4;
          const kind = workload === 0 ? "board" : workload === 1 ? "search" : workload === 2 ? "ticket" : "create";
          const began = performance.now();
          const response = await app.inject({
            method: kind === "create" ? "POST" : "GET",
            url:
              kind === "board"
                ? `/api/v1/boards/${boardId}`
                : kind === "search"
                  ? `/api/v1/search?q=${encodeURIComponent(query[Math.floor(offset / 4) % query.length]!)}&limit=100`
                  : kind === "ticket"
                    ? "/api/v1/tickets/AOS-50000"
                    : "/api/v1/tickets",
            headers: auth,
            ...(kind === "create"
              ? { payload: { spaceId, typeId: "type-task", title: `Load child ${index}`, parentKey: parent.key } }
              : {}),
          });
          timings[kind].push(performance.now() - began);
          expect(response.statusCode, response.body).toBe(kind === "create" ? 201 : 200);
          responses.push({ kind, queryIndex: Math.floor(offset / 4) % query.length, body: response.body });
        }),
      );
    }
    const report = Object.fromEntries(
      Object.entries(timings).map(([kind, values]) => {
        const ordered = values.sort((left, right) => left - right);
        return [
          kind,
          {
            count: ordered.length,
            p50Ms: Math.round(ordered[Math.ceil(ordered.length * 0.5) - 1]!),
            p95Ms: Math.round(ordered[Math.ceil(ordered.length * 0.95) - 1]!),
            maxMs: Math.round(ordered.at(-1)!),
          },
        ];
      }),
    );
    recordLoadMeasurement(
      `YT-30 LOAD ${JSON.stringify({ totalMs: Math.round(performance.now() - overall), tickets: COUNT, participants: participants.length, concurrency: 40, report })}\n`,
    );
    const createP95 = timings.create[Math.ceil(timings.create.length * 0.95) - 1]!;
    // Validate outside the timed interval: fewer rows or duplicate writes
    // must not turn a broken optimization into a faster benchmark.
    const created = new Set<string>();
    for (const { kind, queryIndex, body } of responses) {
      if (kind === "board") {
        const { cards } = JSON.parse(body) as BoardView;
        expect(cards).toHaveLength(500);
        expect(new Set(cards.map(({ id }) => id)).size).toBe(500);
      } else if (kind === "search") {
        const result = JSON.parse(body) as Found;
        expect(result.total).toBe([1, 10000, 33333, 66667][queryIndex]);
        expect(result.items).toHaveLength(Math.min(100, result.total));
        expect(new Set(result.items.map(({ id }) => id)).size).toBe(result.items.length);
      } else if (kind === "create") created.add((JSON.parse(body) as Ticket).key);
      else expect((JSON.parse(body) as Ticket).key).toBe("AOS-50000");
    }
    expect(created.size).toBe(30);
    expect(createP95, "R-3.4 child ticket creation p95 under the mixed load").toBeLessThanOrEqual(500);
  },
  120_000,
);
