import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance, InjectOptions } from "fastify";
import type { Board, BoardView, Ticket, HistoryEntry } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
import { insertLoadTickets } from "./load-tickets.js";
import { recordLoadMeasurement } from "./load-measure.js";
import { SessionStore, sessionCookieName } from "../src/auth/sessions.js";
import { testConfig } from "../src/config.js";
import { orm } from "../src/db/index.js";

// Deliberately separate from the existing YT-30 cohort and its unchanged limits.
const enabled = process.env.YT30_MIXED_WORKFLOW === "1";
const smoke = process.env.YT30_MIXED_SMOKE === "1";
const count = smoke ? 2000 : 100_000;
const concurrency = smoke ? 8 : 40;
const rounds = smoke ? 2 : 4;
const kinds = [
  "board500",
  "search",
  "ticket",
  "createChild",
  "inlineEdit",
  "transition",
  "comment",
  "assignment",
] as const;
type Kind = (typeof kinds)[number];
type Actor = { id: string; headers: Record<string, string>; target: Ticket; actions: Set<Kind> };

describe.runIf(enabled)("ST-11/ST-16 mixed authenticated workflow over synthetic tickets", () => {
  let app: FastifyInstance, admin: Client, boardId: string, parent: Ticket;
  const actors: Actor[] = [];
  beforeAll(async () => {
    app = await createTestApp();
    admin = (await signIn(app, { login: "admin" })).user;
    const headers = await csrf(admin);
    const send = async (method: string, url: string, payload?: unknown) => {
      const r = await admin.request(method, url, payload, headers);
      expect(r.statusCode, r.body).toBeLessThan(300);
      return r.json();
    };
    await insertLoadTickets(app.db, "space-production", count, (index) => ({
      statusId: "status-story-backlog",
      title: (index <= 500 ? "workflowboard " : "") + "synthetic camera " + index,
      fields: {},
    }));
    boardId = (
      (await send("POST", "/api/v1/boards", {
        name: "Synthetic mixed workflow",
        spaceId: "space-production",
        query: 'text ~ "workflowboard"',
        doneDays: 365,
      })) as Board
    ).id;
    parent = await send("POST", "/api/v1/tickets", {
      spaceId: "space-production",
      typeId: "type-story",
      title: "Synthetic mixed parent",
    });
    const profile = await send("POST", "/api/v1/access/profiles", {
      name: "Synthetic mixed workflow actor",
      rights: { view: ["all"], create: ["all"], edit: ["all"], status: ["all"], comment: ["all"], assign: ["all"] },
    });
    const config = testConfig();
    const sessions = new SessionStore(orm(app.db), config.secretKey, config.sessionTtlHours, config.sessionIdleMinutes);
    for (let i = 0; i < concurrency; i++) {
      const id = "synthetic-mixed-" + i;
      await app.db
        .prepare("INSERT INTO users(id,name,created_at,updated_at,is_test) VALUES(?,?,1,1,1)")
        .run(id, "Synthetic mixed " + i);
      await send("POST", "/api/v1/access/grants", {
        subject: { kind: "person", id },
        place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
        profileId: profile.id,
      });
      const { token } = await sessions.create({ userId: id, method: "password", mfa: false });
      let target = await send("POST", "/api/v1/tickets", {
        spaceId: "space-production",
        typeId: "type-task",
        title: "Synthetic target " + i,
      });
      target = await send("PATCH", `/api/v1/tickets/${target.key}`, {
        version: target.version,
        people: { assigneeIds: [id] },
      });
      actors.push({
        id,
        target,
        actions: new Set(),
        headers: {
          cookie: `${sessionCookieName(false)}=${token}`,
          "x-yourtask-csrf": (await sessions.resolve(token, false))!.session.csrfToken,
        },
      });
    }
  }, 300_000);
  afterAll(async () => app?.close());
  test(`${concurrency} concurrent real read/write operations retain all effects and report named p95`, async () => {
    const timings = Object.fromEntries(kinds.map((kind) => [kind, [] as number[]])) as Record<Kind, number[]>;
    const children: Ticket[] = [];
    const overall = performance.now();
    for (let round = 0; round < rounds; round++) {
      await Promise.all(
        actors.map(async (actor, i) => {
          const kind = kinds[(i + round) % kinds.length]!;
          const target = actor.target;
          const options: InjectOptions = {
            method: "GET",
            url: `/api/v1/tickets/${target.key}`,
            headers: actor.headers,
          };
          if (kind === "board500") options.url = `/api/v1/boards/${boardId}`;
          if (kind === "search")
            options.url = "/api/v1/search?q=" + encodeURIComponent('text ~ "camera"') + "&limit=100";
          if (kind === "createChild") {
            options.method = "POST";
            options.url = "/api/v1/tickets";
            options.payload = {
              spaceId: "space-production",
              typeId: "type-task",
              title: `Synthetic mixed child ${round}-${i}`,
              parentKey: parent.key,
            };
          }
          if (kind === "inlineEdit") {
            options.method = "PATCH";
            options.payload = { version: target.version, priority: "high" };
          }
          if (kind === "transition") {
            options.method = "POST";
            options.url += "/transition";
            options.payload = { version: target.version, statusId: "status-task-creation" };
          }
          if (kind === "comment") {
            options.method = "POST";
            options.url += "/comments";
            options.payload = { body: `Synthetic mixed note ${round}-${i}` };
          }
          if (kind === "assignment") {
            options.method = "PATCH";
            options.payload = { version: target.version, people: { reviewerIds: [actor.id] } };
          }
          const start = performance.now();
          const r = await app.inject(options);
          timings[kind].push(performance.now() - start);
          expect(r.statusCode, `${kind}: ${r.body}`).toBe(kind === "createChild" || kind === "comment" ? 201 : 200);
          actor.actions.add(kind);
          if (kind === "board500") {
            const cards = (r.json() as BoardView).cards;
            expect(cards).toHaveLength(500);
            expect(new Set(cards.map((t) => t.id)).size).toBe(500);
          }
          if (kind === "search") {
            const body = r.json();
            expect(body.total).toBe(count);
            expect(body.items).toHaveLength(100);
            expect(new Set(body.items.map((t: { id: string }) => t.id)).size).toBe(100);
          }
          if (kind === "ticket") expect(r.json().key).toBe(target.key);
          if (kind === "createChild") children.push(r.json());
        }),
      );
      // Keep subsequent workflow versions current. These integrity reads are outside operation samples.
      for (const actor of actors) {
        const r = await admin.request("GET", `/api/v1/tickets/${actor.target.key}`);
        expect(r.statusCode, r.body).toBe(200);
        actor.target = r.json();
      }
    }
    const report = Object.fromEntries(
      kinds.map((kind) => {
        const values = [...timings[kind]].sort((a, b) => a - b);
        return [
          kind,
          {
            count: values.length,
            p50Ms: Math.round(values[Math.ceil(values.length * 0.5) - 1]!),
            p95Ms: Math.round(values[Math.ceil(values.length * 0.95) - 1]!),
            maxMs: Math.round(values.at(-1)!),
          },
        ];
      }),
    );
    recordLoadMeasurement(
      `AOS MIXED WORKFLOW ${JSON.stringify({ smoke, engine: app.db.dialect, tickets: count, concurrency, rounds, requests: concurrency * rounds, totalMs: Math.round(performance.now() - overall), report })}\n`,
    );
    for (const kind of kinds) expect(timings[kind]).toHaveLength((concurrency * rounds) / kinds.length);
    expect(new Set(children.map((t) => t.key)).size).toBe(children.length);
    expect(children).toHaveLength((concurrency * rounds) / kinds.length);
    for (const child of children) {
      const r = await admin.request("GET", `/api/v1/tickets/${child.key}`);
      expect(r.json().relations.parents.map((t: { key: string }) => t.key)).toContain(parent.key);
    }
    for (const actor of actors) {
      if (actor.actions.has("inlineEdit")) expect(actor.target.priority).toBe("high");
      if (actor.actions.has("transition")) expect(actor.target.statusId).toBe("status-task-creation");
      if (actor.actions.has("assignment"))
        expect((actor.target.people.reviewers ?? []).map((t) => t.id)).toContain(actor.id);
      if (actor.actions.has("comment")) {
        const r = await admin.request("GET", `/api/v1/tickets/${actor.target.key}/comments`);
        expect(r.json().items.filter((x: { body: string }) => x.body.startsWith("Synthetic mixed note "))).toHaveLength(
          1,
        );
      }
    }
    for (const actor of actors) {
      const response = await admin.request("GET", `/api/v1/tickets/${actor.target.key}/history`);
      expect(response.statusCode, response.body).toBe(200);
      const entries = (response.json().items as HistoryEntry[]).filter(
        (item) => item.actor?.id === actor.id && item.source === "person",
      );
      if (actor.actions.has("inlineEdit")) expect(entries.filter((item) => item.field === "priority")).toHaveLength(1);
      if (actor.actions.has("transition")) expect(entries.filter((item) => item.field === "status")).toHaveLength(1);
      if (actor.actions.has("assignment")) expect(entries.some((item) => item.field.startsWith("people."))).toBe(true);
    }
    // Optimistic concurrency must never turn two same-version writes into lost updates.
    const contested = actors[0]!;
    const attempts = await Promise.all(
      ["lowest", "highest"].map((priority) =>
        app.inject({
          method: "PATCH",
          url: `/api/v1/tickets/${contested.target.key}`,
          headers: contested.headers,
          payload: { version: contested.target.version, priority },
        }),
      ),
    );
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const winner = attempts.find((r) => r.statusCode === 200)!.json() as Ticket;
    const persisted = (await admin.request("GET", `/api/v1/tickets/${winner.key}`)).json() as Ticket;
    expect(persisted.version).toBe(contested.target.version + 1);
    expect(persisted.priority).toBe(winner.priority);
    // An authenticated actor without a grant cannot mutate a readable fixture by key.
    const outsider = "synthetic-mixed-no-grant";
    await app.db
      .prepare("INSERT INTO users(id,name,created_at,updated_at,is_test) VALUES(?,?,1,1,1)")
      .run(outsider, "Synthetic denied actor");
    const config = testConfig();
    const sessions = new SessionStore(orm(app.db), config.secretKey, config.sessionTtlHours, config.sessionIdleMinutes);
    const { token } = await sessions.create({ userId: outsider, method: "password", mfa: false });
    const denied = await app.inject({
      method: "PATCH",
      url: `/api/v1/tickets/${winner.key}`,
      headers: {
        cookie: `${sessionCookieName(false)}=${token}`,
        "x-yourtask-csrf": (await sessions.resolve(token, false))!.session.csrfToken,
      },
      payload: { version: persisted.version, title: "Unauthorized mutation" },
    });
    expect([403, 404]).toContain(denied.statusCode);
    const unchanged = (await admin.request("GET", `/api/v1/tickets/${winner.key}`)).json() as Ticket;
    expect(unchanged.version).toBe(persisted.version);
    expect(unchanged.title).toBe(persisted.title);
    recordLoadMeasurement(
      `AOS MIXED INTEGRITY ${JSON.stringify({ smoke, children: children.length, uniqueChildren: new Set(children.map((t) => t.key)).size, actors: actors.length, versionConflict: true, unauthorizedWriteDenied: true, history: true })}\n`,
    );
    // Existing R-3.4 thresholds, unchanged. Extra write operations are measured separately.
    const limits: Partial<Record<Kind, number>> = { board500: 2000, search: 1000, ticket: 1000, createChild: 500 };
    for (const [kind, limit] of Object.entries(limits)) {
      const values = [...timings[kind as Kind]].sort((a, b) => a - b);
      expect(values[Math.ceil(values.length * 0.95) - 1], `${kind} original R-3.4 p95`).toBeLessThanOrEqual(limit!);
    }
  }, 120_000);
});
