import { recordLoadMeasurement } from "./load-measure.js";
import { randomUUID } from "node:crypto";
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
  const statuses = db
    .prepare(
      `SELECT s.id, s.category FROM scheme_statuses s JOIN status_schemes sc ON sc.id = s.scheme_id
       WHERE sc.type_id = 'type-story' AND sc.space_id IS NULL ORDER BY s.position`,
    )
    .all() as { id: string; category: string }[];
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
  const insert = db.prepare(
    `INSERT INTO tickets (id, number, key, space_id, type_id, status_id, title, description, checklist, field_values,
       priority, tags, is_test, created_by, updated_by, created_at, updated_at, status_changed_at, root_position, legacy_number)
     VALUES (?, ?, ?, ?, 'type-story', ?, ?, ?, '[]', ?, ?, '[]', 0, NULL, NULL, ?, ?, ?, ?, ?)`,
  );
  const people2 = db.prepare(
    "INSERT INTO ticket_people (ticket_id, user_id, role, position) VALUES (?, ?, 'assignee', 0)",
  );
  const closure = db.prepare("INSERT INTO ticket_closure (ancestor_id, descendant_id, depth) VALUES (?, ?, 0)");
  const start = (db.prepare("SELECT last_number AS n FROM ticket_counter WHERE id = 1").get() as { n: number }).n;
  const now = Date.now();
  db.transaction(() => {
    for (let index = 1; index <= COUNT; index += 1) {
      const id = randomUUID();
      const number = start + index;
      const status = statuses[index % statuses.length] as { id: string };
      const values =
        index % 3 === 0 ? { team: team.id, stream: [guild.id] } : index % 3 === 1 ? { stream: [guild.id] } : {};
      insert.run(
        id,
        number,
        `AOS-${number}`,
        space.id,
        status.id,
        `${process.env.YT30_LOAD === "1" && index <= 500 ? "yt30benchboard " : ""}${words[index % words.length]} ${words[(index * 7) % words.length]} №${index}`,
        `Описание задачи ${index}: ${words[(index * 3) % words.length]}`,
        JSON.stringify(values),
        ["lowest", "low", "normal", "high", "highest"][index % 5],
        now - index * 60_000,
        now - index * 30_000,
        now,
        index,
        index % 1000 === 0 ? `General #${index}` : null,
      );
      closure.run(id, id);
      if (index % 10 === 0) people2.run(id, annaId);
    }
    db.prepare("UPDATE ticket_counter SET last_number = ? WHERE id = 1").run(start + COUNT);
  })();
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
    const participants = Array.from({ length: 120 }, (_, index) => {
      const userId = `yt30-bench-${index}`;
      const now = Date.now();
      createUser.run(userId, `Load participant ${index + 1}`, now, now);
      const { token } = sessions.create({ userId, method: "password", mfa: false });
      return {
        cookie: `${sessionCookieName(false)}=${token}`,
        "x-yourtask-csrf": sessions.resolve(token, false)!.session.csrfToken,
      };
    });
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
      headers: participants[0]!,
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
    expect(createP95, "R-3.4 child ticket creation p95 under the mixed load").toBeLessThanOrEqual(500);
  },
  120_000,
);
