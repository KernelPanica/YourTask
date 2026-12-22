import { recordLoadMeasurement } from "./load-measure.js";
import { insertLoadTickets } from "./load-tickets.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board, BoardView, FeatureTeam, Guild, Person, Space } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

/**
 * R-3.4: доска до 500 карточек ≤ 2 с — в базе на 100 000 тикетов, глазами участника, с правами каждого тикета.
 * Тикеты заводятся прямо в базе (так быстрее, чем через API).
 */
const COUNT = 100_000;
const ON_BOARD = 500;
let app: FastifyInstance;
let anna: Client;
let boardId = "";

beforeAll(async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  anna = (await signIn(app, { login: "anna" })).user;
  const people = (await admin.request("GET", "/api/v1/people")).json().items as Person[];
  const annaId = (people.find((item) => item.catalog?.username === "anna") as Person).id;
  const headers = await csrf(admin);
  const frogs = (
    await admin.request("POST", "/api/v1/feature-teams", { name: "Жабы", key: "Frogs", memberIds: [annaId] }, headers)
  ).json() as FeatureTeam;
  const pigs = (
    await admin.request("POST", "/api/v1/feature-teams", { name: "Хрюшки", key: "Pigs" }, headers)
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
  const active = statuses.filter((status) => status.category !== "done");
  const parents: string[] = [];
  await insertLoadTickets(db, space.id, COUNT, (index, id) => {
    const mine = index <= ON_BOARD;
    // Дорожки по родителю: 20 родителей по 25 карточек.
    if (mine && index <= 20) parents.push(id);
    return {
      statusId: (mine ? active[index % active.length] : statuses[index % statuses.length])!.id,
      title: "Карточка " + index,
      fields: mine
        ? { team: frogs.id, stream: [guild.id], due_date: "2026-12-01" }
        : index % 2
          ? { team: pigs.id }
          : {},
      assignee: mine ? annaId : undefined,
      parent: mine && index > 20 ? parents[index % 20] : undefined,
    };
  });
  const board = (
    await admin.request(
      "POST",
      "/api/v1/boards",
      { name: "Жабы", query: "team = Frogs or involvedTeams = Frogs", spaceId: space.id, lanes: "parent" },
      headers,
    )
  ).json() as Board;
  boardId = board.id;
}, 300_000);
afterAll(async () => app?.close());

describe(`a board of ${ON_BOARD} cards over ${COUNT.toLocaleString("en")} tickets (R-3.4: ≤ 2 s)`, () => {
  test("the Frogs board opens for a member within the limit", async () => {
    // Первый запрос прогревает подготовленные запросы; меряем как пользователь — оба.
    for (const round of [1, 2]) {
      const started = performance.now();
      const response = await anna.request("GET", `/api/v1/boards/${boardId}`);
      const wall = performance.now() - started;
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json() as BoardView;
      expect(body.cards).toHaveLength(ON_BOARD);
      recordLoadMeasurement(
        `R-3.4 board round ${round}: ${Math.round(wall)} ms, server ${body.tookMs} ms, ${body.cards.length} cards\n`,
      );
      expect(wall, `${Math.round(wall)} ms`).toBeLessThan(2000);
    }
  });
});
