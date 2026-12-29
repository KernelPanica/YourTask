import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { loadConfig } from "../src/config.js";

describe("configuration profiles", () => {
  test("an unset prefix continues the existing series or starts with TASK on a clean installation", () => {
    for (const prefix of [undefined, ""]) {
      expect(loadConfig({ NODE_ENV: "test", YOURTASK_KEY_PREFIX: prefix })).toMatchObject({
        ticketKeyPrefix: "TASK",
        continueTicketSeries: true,
      });
    }
    expect(loadConfig({ NODE_ENV: "test", YOURTASK_KEY_PREFIX: "NEW7" })).toMatchObject({
      ticketKeyPrefix: "NEW7",
      continueTicketSeries: false,
    });
    expect(() => loadConfig({ NODE_ENV: "test", YOURTASK_KEY_PREFIX: "no-dashes" })).toThrow("YOURTASK_KEY_PREFIX");
  });

  test.each(["YOURTASK_DATABASE_TYPE", "YOURTASK_SESSION_TYPE"])(
    "rejects an unavailable %s before opening a file",
    (name) => {
      expect(() => loadConfig({ NODE_ENV: "test", [name]: "unknown" })).toThrow(name);
    },
  );

  test("Core is opt-in and selected by a stable identifier, never inferred from names", () => {
    expect(loadConfig({ NODE_ENV: "test" }).coreSpaceId).toBeUndefined();
    expect(loadConfig({ NODE_ENV: "test", YOURTASK_CORE_SPACE_ID: "   " }).coreSpaceId).toBeUndefined();
    expect(loadConfig({ NODE_ENV: "test", YOURTASK_CORE_SPACE_ID: "  demo-13  " }).coreSpaceId).toBe("demo-13");
  });

  test("test profile needs no environment at all", () => {
    const config = loadConfig({ NODE_ENV: "test" });
    expect(config).toMatchObject({
      profile: "test",
      databasePath: ":memory:",
      yourspace: { mode: "dev" },
      seedTestData: true,
    });
  });

  test("development works without manual setup and keeps its secret across restarts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "yourtask-config-"));
    try {
      const env = { NODE_ENV: "development", YOURTASK_DATABASE_PATH: join(directory, "db.sqlite") };
      const first = loadConfig(env);
      expect(first.yourspace.mode).toBe("dev");
      expect(first.secretKey.length).toBeGreaterThanOrEqual(32);
      expect(loadConfig(env).secretKey).toBe(first.secretKey);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("production refuses the YourSpace stub, test data and a missing secret", () => {
    const secret = "x".repeat(40);
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/SECRET_KEY/);
    expect(() => loadConfig({ NODE_ENV: "production", YOURTASK_SECRET_KEY: secret })).toThrow(/ISSUER/);
    expect(() =>
      loadConfig({ NODE_ENV: "production", YOURTASK_SECRET_KEY: secret, YOURTASK_YOURSPACE_MODE: "dev" }),
    ).toThrow(/stub/);
    const oidc = {
      NODE_ENV: "production",
      YOURTASK_SECRET_KEY: secret,
      YOURTASK_YOURSPACE_ISSUER: "https://id.yourspace.example",
      YOURTASK_YOURSPACE_CLIENT_ID: "yourtask",
      YOURTASK_YOURSPACE_CLIENT_SECRET: "s",
      YOURTASK_DATABASE_PATH: "/data/yourtask.db",
      YOURTASK_PUBLIC_URL: "https://task.example.com",
    };
    expect(() => loadConfig({ ...oidc, YOURTASK_SEED_TEST_DATA: "true" })).toThrow(/Test data/);
    expect(() => loadConfig({ ...oidc, YOURTASK_PUBLIC_URL: "http://localhost:3000" })).toThrow(/HTTPS origin/);
    expect(() => loadConfig({ ...oidc, YOURTASK_PUBLIC_URL: "https://task.example.com/path" })).toThrow(/HTTPS origin/);
    expect(() => loadConfig({ ...oidc, YOURTASK_SECURE_COOKIES: "false" })).toThrow(/SECURE_COOKIES/);
    expect(() => loadConfig({ ...oidc, YOURTASK_YOURSPACE_ISSUER: "http://localhost:3000" })).toThrow(/ISSUER.*HTTPS/);
    expect(() =>
      loadConfig({ ...oidc, YOURTASK_YOURWIKI_MODE: "api", YOURTASK_YOURWIKI_URL: "http://localhost:3000" }),
    ).toThrow(/YOURWIKI_URL.*HTTPS/);
    expect(loadConfig(oidc)).toMatchObject({ profile: "production", seedTestData: false, yourspace: { mode: "oidc" } });
  });
});

test("session lifetimes must be positive finite values", () => {
  for (const value of ["0", "-1", "NaN", "Infinity", "5minutes"]) {
    expect(() => loadConfig({ NODE_ENV: "test", YOURTASK_SESSION_IDLE_MINUTES: value })).toThrow(/IDLE_MINUTES/);
    expect(() => loadConfig({ NODE_ENV: "test", YOURTASK_SESSION_TTL_HOURS: value })).toThrow(/TTL_HOURS/);
  }
  expect(loadConfig({ NODE_ENV: "test" })).toMatchObject({ sessionTtlHours: 336, sessionIdleMinutes: 20160 });
  expect(
    loadConfig({ NODE_ENV: "test", YOURTASK_SESSION_IDLE_MINUTES: "30", YOURTASK_SESSION_TTL_HOURS: "8" }),
  ).toMatchObject({ sessionIdleMinutes: 30, sessionTtlHours: 8 });
});

test("Space OIDC ignores malformed local lifetime overrides; dev and external validate them", () => {
  const env = {
    NODE_ENV: "test",
    YOURTASK_YOURSPACE_MODE: "oidc",
    YOURTASK_YOURSPACE_ISSUER: "https://id.example.com",
    YOURTASK_YOURSPACE_CLIENT_ID: "yourtask",
    YOURTASK_YOURSPACE_CLIENT_SECRET: "secret",
    YOURTASK_SESSION_TTL_HOURS: "stale",
    YOURTASK_SESSION_IDLE_MINUTES: "-1",
  };
  expect(() => loadConfig(env)).not.toThrow();
  expect(() => loadConfig({ NODE_ENV: "test", YOURTASK_SESSION_TTL_HOURS: "stale" })).toThrow(/TTL/);
  expect(() =>
    loadConfig({
      ...env,
      YOURTASK_AUTH_PROVIDER: "external",
      YOURTASK_OIDC_ISSUER: "https://id.example.com",
      YOURTASK_OIDC_CLIENT_ID: "task",
      YOURTASK_OIDC_CLIENT_SECRET: "secret",
    }),
  ).toThrow(/TTL/);
});
