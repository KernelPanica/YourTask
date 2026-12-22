import { isolatedPostgres } from "./postgres-isolation.js";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { testConfig } from "../src/config.js";
import type { Database } from "../src/db/index.js";
const url = process.env.TEST_POSTGRES_URL;
let isolated: Awaited<ReturnType<typeof isolatedPostgres>>;
beforeEach(async () => {
  if (url) isolated = await isolatedPostgres(url);
});
afterEach(async () => {
  await isolated?.close();
});
test.skipIf(!url)("test-only PostgreSQL gateway starts the full app and exposes health", async () => {
  const db = isolated.db;
  const app = await createApp({
    webRoot: "/nonexistent",
    config: testConfig({
      seedTestData: false,
      authProvider: "external",
      yourspace: {
        mode: "oidc",
        issuer: "https://identity.example.test",
        clientId: "task",
        clientSecret: "test",
        scopes: "openid",
      },
      yourwiki: { mode: "off" },
    }),
    databaseProbe: { database: db as unknown as Database, migrate: () => {} },
  });
  try {
    expect((await app.inject("/health")).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});

test.skipIf(!url)("full PostgreSQL app reads and revokes an ORM-created session", async () => {
  const { orm } = await import("../src/db/index.js");
  const { users } = await import("../src/db/schema.js");
  const { SessionStore, sessionCookie } = await import("../src/auth/sessions.js");
  const { randomUUID } = await import("node:crypto");
  const db = isolated.db,
    database = db as unknown as Database;
  const config = testConfig({
    seedTestData: false,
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
  const sql = orm(database),
    id = randomUUID(),
    now = Date.now();
  await sql
    .insert(users)
    .values({ id, name: "Native PostgreSQL session", role: "member", createdAt: now, updatedAt: now })
    .run();
  const store = new SessionStore(sql, config.secretKey, 1, 30);
  const token = await store.create({ userId: id, method: "password", mfa: true });
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    app = await createApp({ webRoot: "/nonexistent", config, databaseProbe: { database, migrate: () => {} } });
    const cookie = sessionCookie(token.token, 3600, false).split(";")[0]!;
    const response = await app.inject({ url: "/api/v1/me", headers: { cookie } });
    expect(response.statusCode).toBe(200);
    expect(response.json().user.id).toBe(id);
    expect((await app.inject({ url: "/api/v1/me/sessions", headers: { cookie } })).json().items).toHaveLength(1);
    await store.revokeAll(id);
    expect((await app.inject({ url: "/api/v1/me", headers: { cookie } })).statusCode).toBe(401);
  } finally {
    if (app) await app.close();
    else await db.close();
  }
});

test.skipIf(!url)("full PostgreSQL app completes OIDC callback and persists/revokes its session", async () => {
  const { randomUUID } = await import("node:crypto");
  const { client, location, me, csrf } = await import("./helpers.js");
  const db = isolated.db,
    database = db as unknown as Database;
  const subject = randomUUID(),
    issuer = "https://identity.example.test";
  const config = testConfig({
    seedTestData: false,
    authProvider: "external",
    yourspace: { mode: "oidc", issuer, clientId: "task", clientSecret: "test", scopes: "openid" },
    yourwiki: { mode: "off" },
  });
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    app = await createApp({
      webRoot: "/nonexistent",
      config,
      databaseProbe: { database, migrate: () => {} },
      provider: {
        kind: "oidc",
        authorizationUrl: async (request) => `${issuer}/authorize?state=${request.state}`,
        exchange: async () => ({
          subject,
          email: "native-pg@example.test",
          name: "Native PG OIDC",
          method: "password",
          mfa: true,
        }),
      },
    });
    const user = client(app),
      login = await user.request("GET", "/api/v1/auth/login"),
      state = new URL(location(login)).searchParams.get("state");
    const callback = await user.request("GET", `/api/v1/auth/callback?code=test&state=${state}`);
    expect(callback.statusCode).toBe(302);
    expect(location(callback)).toBe("/");
    const current = await me(user);
    expect(current.statusCode).toBe(200);
    expect(current.json().user.name).toBe("Native PG OIDC");
    expect((await user.request("POST", "/api/v1/auth/logout", undefined, await csrf(user))).statusCode).toBe(204);
    expect((await me(user)).statusCode).toBe(401);
  } finally {
    if (app) await app.close();
    else await db.close();
  }
});

test.skipIf(!url)("search remains available when a second fixture migrates and closes", async () => {
  const other = await isolatedPostgres(url!);
  try {
    expect(await other.db.prepare("SELECT tql_contains(?, ?) AS ok").get("Проверка", "вер")).toMatchObject({
      ok: true,
    });
  } finally {
    await other.close();
  }
  expect(await isolated.db.prepare("SELECT tql_contains(?, ?) AS ok").get("Проверка", "вер")).toMatchObject({
    ok: true,
  });
});
