import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { SessionStore } from "../src/auth/sessions.js";
import { orm } from "../src/db/index.js";
import { testConfig } from "../src/config.js";
import { client, createTestApp, csrf, me, signIn } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

describe("sessions can be revoked", () => {
  test("a user lists sessions and revokes another device", async () => {
    app = await createTestApp();
    const laptop = (await signIn(app)).user;
    const phone = (await signIn(app, { method: "google" })).user;

    const laptopInfo = (await me(laptop)).json();
    const phoneInfo = (await me(phone)).json();
    expect(phoneInfo.user.id).toBe(laptopInfo.user.id);
    expect(phoneInfo.session.id).not.toBe(laptopInfo.session.id);
    expect(phone.jar.get("yourtask_session")).not.toBe(laptop.jar.get("yourtask_session"));
    expect(phoneInfo.csrfToken).not.toBe(laptopInfo.csrfToken);

    const list = (await laptop.request("GET", "/api/v1/me/sessions")).json().items;
    expect(list).toHaveLength(2);
    expect(list.filter((item: { current: boolean }) => item.current)).toHaveLength(1);
    expect(list.map((item: { method: string }) => item.method).sort()).toEqual(["google", "password"]);
    const phoneList = (await phone.request("GET", "/api/v1/me/sessions")).json().items;
    expect(phoneList).toHaveLength(2);
    expect(phoneList.find((item: { current: boolean }) => item.current)?.id).toBe(phoneInfo.session.id);
    const phoneSessionId = (await me(phone)).json().session.id;

    const revoked = await laptop.request(
      "DELETE",
      `/api/v1/me/sessions/${phoneSessionId}`,
      undefined,
      await csrf(laptop),
    );
    expect(revoked.statusCode).toBe(204);
    expect((await me(phone)).statusCode).toBe(401);
    expect((await me(laptop)).statusCode).toBe(200);
    expect((await laptop.request("GET", "/api/v1/me/sessions")).json().items).toHaveLength(1);
  });

  test("revoke-others keeps only the current session; logout ends it", async () => {
    app = await createTestApp();
    const first = (await signIn(app)).user;
    const second = (await signIn(app)).user;
    const third = (await signIn(app)).user;
    const result = await first.request("POST", "/api/v1/me/sessions/revoke-others", undefined, await csrf(first));
    expect(result.json()).toEqual({ revoked: 2 });
    expect((await me(second)).statusCode).toBe(401);
    expect((await me(third)).statusCode).toBe(401);

    const logout = await first.request("POST", "/api/v1/auth/logout", undefined, await csrf(first));
    expect(logout.statusCode).toBe(204);
    expect((await me(first)).statusCode).toBe(401);
  });

  test("a user cannot revoke someone else's session", async () => {
    app = await createTestApp();
    const anna = (await signIn(app, { login: "anna" })).user;
    const ben = (await signIn(app, { login: "ben" })).user;
    const benSession = (await me(ben)).json().session.id;
    const response = await anna.request("DELETE", `/api/v1/me/sessions/${benSession}`, undefined, await csrf(anna));
    expect(response.json().code).toBe("not_found");
    expect((await me(ben)).statusCode).toBe(200);
    const own = (await anna.request("GET", "/api/v1/me/sessions")).json().items;
    expect(own).toHaveLength(1);
    expect(own[0].id).not.toBe(benSession);
    expect(Object.keys(own[0]).sort()).toEqual(
      ["createdAt", "current", "expiresAt", "id", "ip", "lastSeenAt", "method", "mfa", "userAgent"].sort(),
    );
  });

  test("revoking the current session requires CSRF and leaves another device signed in", async () => {
    app = await createTestApp();
    const laptop = (await signIn(app)).user;
    const phone = (await signIn(app)).user;
    const id = (await me(laptop)).json().session.id;
    expect((await laptop.request("DELETE", `/api/v1/me/sessions/${id}`)).statusCode).toBe(403);
    expect((await laptop.request("POST", "/api/v1/me/sessions/revoke-others")).statusCode).toBe(403);
    const response = await laptop.request("DELETE", `/api/v1/me/sessions/${id}`, undefined, await csrf(laptop));
    expect(response.statusCode).toBe(204);
    expect(response.headers["set-cookie"]).toContain("Max-Age=0");
    expect((await me(laptop)).statusCode).toBe(401);
    expect((await me(phone)).statusCode).toBe(200);
  });

  test("an administrator revokes all sessions of a user; members cannot", async () => {
    app = await createTestApp();
    const admin = (await signIn(app, { login: "admin" })).user;
    const anna = (await signIn(app, { login: "anna" })).user;
    const annaId = (await me(anna)).json().user.id;

    const forbidden = await anna.request(
      "POST",
      `/api/v1/admin/users/${annaId}/sessions/revoke`,
      undefined,
      await csrf(anna),
    );
    expect(forbidden.json().code).toBe("forbidden");

    const response = await admin.request(
      "POST",
      `/api/v1/admin/users/${annaId}/sessions/revoke`,
      undefined,
      await csrf(admin),
    );
    expect(response.json()).toEqual({ revoked: 1 });
    expect((await me(anna)).statusCode).toBe(401);
  });
});

describe("session inactivity", () => {
  test("a default sign-in survives 13 idle days, but activity does not extend the 14-day deadline", async () => {
    app = await createTestApp();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { user, response } = await signIn(app);
    expect(String(response.headers["set-cookie"])).toContain("Max-Age=1209600");
    const deadline = now + 14 * 86_400_000;
    clock.mockReturnValue(now + 13 * 86_400_000);
    const active = await me(user);
    expect(active.statusCode).toBe(200);
    expect(active.json().session.expiresAt).toBe(new Date(deadline).toISOString());
    clock.mockReturnValue(deadline);
    expect((await me(user)).statusCode).toBe(401);
  });

  test("inactive sessions are rejected and hidden, while recent activity extends the idle window", async () => {
    app = await createTestApp({ sessionIdleMinutes: 5 });
    const first = (await signIn(app)).user;
    const second = (await signIn(app)).user;
    const started = Date.now();
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(started + 4 * 60_000);
    expect((await me(first)).statusCode).toBe(200);
    clock.mockReturnValue(started + 5 * 60_000);
    expect((await me(second)).statusCode).toBe(401);
    expect((await first.request("GET", "/api/v1/me/sessions")).json().items).toHaveLength(1);
    clock.mockReturnValue(started + 10 * 60_000);
    expect((await me(first)).statusCode).toBe(401);
  });

  test("sign out everywhere revokes this device and all other devices with CSRF protection", async () => {
    app = await createTestApp();
    const first = (await signIn(app)).user;
    const second = (await signIn(app)).user;
    const headers = await csrf(first);
    expect((await first.request("POST", "/api/v1/me/sessions/revoke-all")).statusCode).toBe(403);
    const result = await first.request("POST", "/api/v1/me/sessions/revoke-all", undefined, headers);
    expect(result.json()).toEqual({ revoked: 2 });
    expect(result.headers["set-cookie"]).toContain("Max-Age=0");
    expect((await me(first)).statusCode).toBe(401);
    expect((await me(second)).statusCode).toBe(401);
  });
});

test("non-touching validation cannot keep an idle session alive", async () => {
  app = await createTestApp({ sessionIdleMinutes: 5 });
  const user = (await signIn(app)).user;
  const store = new SessionStore(orm(app.db), testConfig().secretKey, 168, 5);
  const token = user.jar.get("yourtask_session");
  const started = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(started + 4 * 60_000);
  expect(await store.resolve(token, false)).not.toBeNull();
  clock.mockReturnValue(started + 5 * 60_000);
  expect(await store.resolve(token, false)).toBeNull();
});

test("integrated bulk revocation marks only the selected user's sessions", async () => {
  app = await createTestApp();
  const first = (await signIn(app, { login: "anna" })).user;
  const second = (await signIn(app, { login: "anna" })).user;
  const outsider = (await signIn(app, { login: "ben" })).user;
  const a = (await me(first)).json().session.id,
    b = (await me(second)).json().session.id;
  const other = (await me(outsider)).json().session.id;
  const marker = async (id: string) =>
    (await app.db.prepare("SELECT revoked_at AS marker FROM sessions WHERE id=?").get(id)) as { marker: number | null };
  expect(
    (await first.request("POST", "/api/v1/me/sessions/revoke-others", undefined, await csrf(first))).json(),
  ).toEqual({ revoked: 1 });
  expect((await marker(a)).marker).toBeNull();
  expect((await marker(b)).marker).not.toBeNull();
  expect((await marker(other)).marker).toBeNull();
  expect((await me(second)).statusCode).toBe(401);
  expect((await me(outsider)).statusCode).toBe(200);
  expect((await first.request("POST", "/api/v1/me/sessions/revoke-all", undefined, await csrf(first))).json()).toEqual({
    revoked: 1,
  });
  expect((await marker(a)).marker).not.toBeNull();
  expect((await marker(other)).marker).toBeNull();
  expect((await me(first)).statusCode).toBe(401);
  expect((await me(outsider)).statusCode).toBe(200);
});

test.skipIf(!!process.env.TEST_POSTGRES_SUITE_URL)(
  "integrated sessions and revocation survive a SQLite reopen",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "task-session-contract-"));
    const config = { databasePath: join(root, "task.db") };
    try {
      app = await createTestApp(config);
      const first = (await signIn(app)).user;
      const second = (await signIn(app)).user;
      await app.close();
      app = await createTestApp(config);
      const active = client(app, first.jar),
        other = client(app, second.jar);
      expect((await me(active)).statusCode).toBe(200);
      expect((await me(other)).statusCode).toBe(200);
      expect(
        (await active.request("POST", "/api/v1/me/sessions/revoke-others", undefined, await csrf(active))).statusCode,
      ).toBe(200);
      await app.close();
      app = await createTestApp(config);
      expect((await me(client(app, first.jar))).statusCode).toBe(200);
      expect((await me(client(app, second.jar))).statusCode).toBe(401);
    } finally {
      await app?.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
