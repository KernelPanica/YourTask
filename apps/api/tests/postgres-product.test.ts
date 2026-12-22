import { isolatedPostgres } from "./postgres-isolation.js";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PostgresSliceDatabase } from "../../../tools/database-postgres/client.mjs";
import { createApp } from "../src/app.js";
import { testConfig, type AppConfig } from "../src/config.js";
import { orm, type Database } from "../src/db/index.js";
import { SessionStore, sessionCookie } from "../src/auth/sessions.js";

// Exercise either selected session implementation without mutating installation source files.
vi.mock("../src/auth/installed-sessions.js", async (original) => {
  const integrated = await original<typeof InstalledSessions>();
  if (!process.env.TEST_POSTGRES_REDIS_URL) return integrated;
  const { RedisSessionRepository } = await import("../src/auth/sessions-redis.js");
  return {
    sessionType: "redis",
    createSessionRepository: (_orm: unknown, config: AppConfig) =>
      new RedisSessionRepository(config.sessionUrl, config.sessionNamespace),
  };
});
import type * as InstalledSessions from "../src/auth/installed-sessions.js";
import { createSessionRepository, sessionType } from "../src/auth/installed-sessions.js";
const url = process.env.TEST_POSTGRES_URL;
let isolated: Awaited<ReturnType<typeof isolatedPostgres>>;
beforeEach(async () => {
  if (url) isolated = await isolatedPostgres(url);
});
afterEach(async () => {
  await isolated?.close();
});
test.skipIf(!url)("native PostgreSQL serves ticket edits, conflicts, TQL and board projections", async () => {
  const db = isolated.db,
    database = db as unknown as Database;
  const id = randomUUID(),
    now = Date.now(),
    title = `Native PG ${id}`;
  const config = testConfig({
    seedTestData: false,
    logLevel: "error",
    sessionType,
    sessionUrl: process.env.TEST_POSTGRES_REDIS_URL ?? "",
    sessionNamespace: randomUUID(),
    authProvider: "external",
    yourspace: {
      mode: "oidc",
      issuer: "https://identity.example.test",
      clientId: "task",
      clientSecret: "test",
      scopes: "openid",
    },
    yourwiki: { mode: "off" },
  });
  await db
    .prepare("INSERT INTO users (id,name,role,created_at,updated_at) VALUES (?,?,'superadmin',?,?)")
    .run(id, title, now, now);
  const repository = createSessionRepository(orm(database), config);
  const store = new SessionStore(orm(database), config.secretKey, 1, 30, repository);
  const session = await store.create({ userId: id, method: "password", mfa: true });
  const cookie = sessionCookie(session.token, 3600, false).split(";")[0]!;
  const app = await createApp({ webRoot: "/nonexistent", config, databaseProbe: { database, migrate: () => {} } });
  const me = await app.inject({ url: "/api/v1/me", headers: { cookie } });
  const headers = { cookie, "x-yourtask-csrf": me.json().csrfToken };
  async function request(method: string, url: string, payload?: unknown, status = 200) {
    const response = await app.inject({
      method: method as "GET",
      url,
      headers,
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    expect(response.statusCode, response.body).toBe(status);
    return response.body ? response.json() : undefined;
  }
  let ticket: { id: string; key: string; version: number } | undefined,
    board: { id: string } | undefined,
    parent: { id: string; key: string } | undefined;
  try {
    expect(await request("POST", "/api/v1/me/onboarding/visit")).toEqual({ show: true });
    expect(await request("POST", "/api/v1/me/onboarding/visit")).toEqual({ show: false });
    await request("PUT", "/api/v1/me/onboarding/outcome", { outcome: "completed" }, 204);
    const preset = await request(
      "POST",
      "/api/v1/filters",
      { name: title, query: "assignee = me()", shared: false },
      201,
    );
    expect((await request("GET", "/api/v1/filters")).items).toContainEqual(
      expect.objectContaining({ id: preset.id, name: title }),
    );
    await request("DELETE", "/api/v1/filters/" + preset.id, undefined, 204);
    await request("GET", "/api/v1/spaces");
    const types = await request("GET", "/api/v1/ticket-types");
    const taskType = types.items.find((item: { id: string }) => item.id === "type-task");
    const numericKey = "pg_number_" + id.slice(0, 8);
    const numericField = await request(
      "POST",
      "/api/v1/fields",
      { key: numericKey, name: title, kind: "number", multiple: false },
      201,
    );
    await request("PATCH", "/api/v1/ticket-types/type-task", { fieldIds: [...taskType.fieldIds, numericField.id] });
    ticket = await request("POST", "/api/v1/tickets", { spaceId: "space-production", typeId: "type-task", title }, 201);
    parent = await request(
      "POST",
      "/api/v1/tickets",
      { spaceId: "space-production", typeId: "type-story", title: "Native PG parent " + randomUUID() },
      201,
    );
    await request("POST", `/api/v1/tickets/${ticket!.key}/parents`, { parentKey: parent!.key });
    const linked = await request("GET", `/api/v1/tickets/${ticket!.key}`);
    expect(linked.relations.parents.map((row: { key: string }) => row.key)).toContain(parent!.key);
    ticket!.version = linked.version;
    const updated = await request("PATCH", `/api/v1/tickets/${ticket!.key}`, {
      version: ticket!.version,
      title: title + " updated",
    });
    await request("PATCH", `/api/v1/tickets/${ticket!.key}`, { version: ticket!.version, title: "stale" }, 409);
    expect((await request("GET", `/api/v1/tickets/${ticket!.key}`)).title).toBe(updated.title);
    const team = await request("POST", "/api/v1/feature-teams", { name: title, key: "pg-" + id }, 201);
    const guild = await request("POST", "/api/v1/guilds", { name: title, key: "pg-" + id }, 201);
    const withFields = await request("PATCH", `/api/v1/tickets/${ticket!.key}`, {
      version: updated.version,
      values: { team: team.id, stream: [guild.id], [numericKey]: 12 },
    });
    expect(withFields.values.team).toBe(team.id);
    for (const q of [
      `team = "${team.id}"`,
      `stream = "${guild.id}"`,
      "team is not empty",
      "priority = normal",
      `${numericKey} > 9`,
      `${numericKey} in (12)`,
      `${numericKey} is not empty`,
      'text ~ "' + id + '" order by team asc',
    ]) {
      const found = await request("GET", "/api/v1/search?q=" + encodeURIComponent(q));
      expect(
        found.items.map((row: { id: string }) => row.id),
        q,
      ).toContain(ticket!.id);
    }
    const none = await request("GET", "/api/v1/search?q=" + encodeURIComponent('key = "MISSING-999999"'));
    expect(none.total).toBe(0);
    const commentMarker = "comment-" + randomUUID();
    await request("POST", `/api/v1/tickets/${ticket!.key}/comments`, { body: commentMarker }, 201);
    expect((await request("GET", `/api/v1/tickets/${ticket!.key}/comments`)).items[0].body).toBe(commentMarker);
    const commentSearch = await request("GET", "/api/v1/search?q=" + encodeURIComponent(commentMarker));
    expect(commentSearch.items.map((row: { id: string }) => row.id)).toContain(ticket!.id);
    const search = await request("GET", "/api/v1/search?q=" + encodeURIComponent(`text ~ "${id}"`));
    expect(search.items.map((row: { id: string }) => row.id)).toContain(ticket!.id);
    board = await request(
      "POST",
      "/api/v1/boards",
      { name: title, spaceId: "space-production", query: `text ~ "${id}"` },
      201,
    );
    const view = await request("GET", `/api/v1/boards/${board!.id}`);
    expect(view.cards.map((row: { id: string }) => row.id)).toContain(ticket!.id);
    await request("GET", "/api/v1/boards");
    const memberId = randomUUID();
    await db
      .prepare("INSERT INTO users (id,name,role,created_at,updated_at) VALUES (?,?,'member',?,?)")
      .run(memberId, title, now, now);
    const memberSession = await store.create({ userId: memberId, method: "password", mfa: true });
    const memberCookie = sessionCookie(memberSession.token, 3600, false).split(";")[0]!;
    const memberSearch = () =>
      app.inject({
        url: "/api/v1/search?q=" + encodeURIComponent(`text ~ "${id}"`),
        headers: { cookie: memberCookie },
      });
    // A new account starts empty. Give this fixture read access explicitly so
    // the following checks measure card visibility inside an accessible space.
    expect((await memberSearch()).statusCode).toBe(403);
    await request(
      "POST",
      "/api/v1/access/grants",
      {
        subject: { kind: "person", id: memberId },
        place: { spaceId: "space-production", branchKey: null, fieldKey: null, fieldValue: null },
        profileId: "profile-reader",
      },
      201,
    );
    const visibleSearch = await memberSearch();
    expect(visibleSearch.statusCode, visibleSearch.body).toBe(200);
    expect(visibleSearch.json().items).toContainEqual(expect.objectContaining({ id: ticket!.id }));
    await request("PUT", `/api/v1/tickets/${ticket!.key}/visibility`, {
      version: withFields.version,
      visibility: "hidden",
    });
    const hiddenSearch = await memberSearch();
    expect(hiddenSearch.statusCode, hiddenSearch.body).toBe(200);
    expect(hiddenSearch.json().total).toBe(0);
    const hiddenBoard = await app.inject({ url: `/api/v1/boards/${board!.id}`, headers: { cookie: memberCookie } });
    expect(hiddenBoard.statusCode, hiddenBoard.body).toBe(200);
    expect(hiddenBoard.json().cards).toHaveLength(0);
    const peer = await createApp({
      webRoot: "/nonexistent",
      config,
      databaseProbe: { database: new PostgresSliceDatabase(isolated.url) as unknown as Database, migrate: () => {} },
    });
    try {
      expect((await peer.inject({ url: "/api/v1/me", headers: { cookie: memberCookie } })).statusCode).toBe(200);
      await store.revokeAll(memberId);
      expect((await peer.inject({ url: "/api/v1/me", headers: { cookie: memberCookie } })).statusCode).toBe(401);
    } finally {
      await peer.close();
    }
    expect((await app.inject({ url: "/api/v1/me", headers: { cookie: memberCookie } })).statusCode).toBe(401);
    if (sessionType === "redis")
      expect(await db.prepare("SELECT count(*) AS n FROM sessions WHERE user_id IN (?,?)").get(id, memberId)).toEqual({
        n: 0,
      });
  } finally {
    await store.revokeAll(id);
    await repository.close?.();
    await app.close();
  }
});

test.skipIf(!url)("native PostgreSQL OIDC callback uses the selected session repository and logs out", async () => {
  const { client, location, csrf } = await import("./helpers.js");
  const db = isolated.db;
  const issuer = "https://identity.example.test",
    subject = randomUUID();
  const config = testConfig({
    seedTestData: false,
    authProvider: "external",
    sessionType,
    sessionUrl: process.env.TEST_POSTGRES_REDIS_URL ?? "",
    sessionNamespace: randomUUID(),
    yourspace: { mode: "oidc", issuer, clientId: "task", clientSecret: "test", scopes: "openid" },
    yourwiki: { mode: "off" },
  });
  const app = await createApp({
    webRoot: "/nonexistent",
    config,
    databaseProbe: { database: db as unknown as Database, migrate: () => {} },
    provider: {
      kind: "oidc",
      authorizationUrl: async (request) => issuer + "/authorize?state=" + request.state,
      exchange: async () => ({
        subject,
        email: "pg-product@example.test",
        name: "PG product OIDC",
        method: "password",
        mfa: true,
      }),
    },
  });
  try {
    const user = client(app);
    const login = await user.request("GET", "/api/v1/auth/login");
    const state = new URL(location(login)).searchParams.get("state");
    expect((await user.request("GET", "/api/v1/auth/callback?code=test&state=" + state)).statusCode).toBe(302);
    const current = await user.request("GET", "/api/v1/me");
    expect(current.statusCode, current.body).toBe(200);
    const userId = current.json().user.id;
    if (sessionType === "redis")
      expect(await db.prepare("SELECT count(*) AS n FROM sessions WHERE user_id=?").get(userId)).toEqual({ n: 0 });
    expect((await user.request("POST", "/api/v1/auth/logout", undefined, await csrf(user))).statusCode).toBe(204);
    expect((await user.request("GET", "/api/v1/me")).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});
