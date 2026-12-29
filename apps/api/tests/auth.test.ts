import { afterEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { TEST_PASSWORD } from "../src/testing/accounts.js";
import { client, createTestApp, csrf, hiddenFields, location, me, signIn } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => app?.close());

describe("sign-in with a YourSpace account (R-2.1)", () => {
  test("login and password: session is created and the user is provisioned", async () => {
    app = await createTestApp();
    const { response, user } = await signIn(app, { login: "anna", returnTo: "/spaces/test" });
    expect(response.statusCode).toBe(302);
    expect(location(response)).toBe("/spaces/test");
    const cookie = String(response.headers["set-cookie"]);
    expect(cookie).toContain("yourtask_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");

    const body = (await me(user)).json();
    expect(body.user).toMatchObject({
      email: "anna@yourspace.test",
      name: "Анна Тестова",
      role: "member",
      locale: "ru",
    });
    expect(body.session).toMatchObject({ method: "password", mfa: false });
    expect(body.csrfToken).toEqual(expect.any(String));
    expect(body.accentAccount).toBe("ys-test-anna");
  });

  test("linked Google account signs in; an unlinked one does not", async () => {
    app = await createTestApp();
    const { user } = await signIn(app, { method: "google", google: "anna.test@gmail.test" });
    expect((await me(user)).json().session.method).toBe("google");

    const stranger = await signIn(app, { method: "google", google: "unlinked.person@gmail.test" });
    expect(stranger.response.statusCode).toBe(401);
    expect(stranger.response.body).toContain("не привязан");
    expect((await me(stranger.user)).statusCode).toBe(401);
  });

  test("wrong password stays on YourSpace and creates no session", async () => {
    app = await createTestApp();
    const { response, user } = await signIn(app, { login: "anna", password: "wrong" });
    expect(response.statusCode).toBe(401);
    expect(user.jar.get("yourtask_session")).toBeUndefined();
  });

  test("first sign-in of an unknown YourSpace account provisions a regular user", async () => {
    app = await createTestApp({ superadminEmails: [] });
    const { user } = await signIn(app, { login: "vera" });
    expect((await me(user)).json().user).toMatchObject({ email: "vera@yourspace.test", role: "member" });
  });

  test("administrators always pass a second check", async () => {
    app = await createTestApp();
    const { user } = await signIn(app, { login: "admin", otp: "123456" });
    expect((await me(user)).json()).toMatchObject({ user: { role: "superadmin" }, session: { mfa: true } });

    const wrong = await signIn(app, { login: "admin", otp: "000000" });
    expect(wrong.response.statusCode).toBe(401);
    expect(wrong.user.jar.get("yourtask_session")).toBeUndefined();
  });

  test("administrator without a second factor in YourSpace is refused after step-up", async () => {
    app = await createTestApp();
    const { response, user } = await signIn(app, { login: "admin-no2fa" });
    // Заглушка показывает, что вторая проверка не настроена; пользователь возвращается в YourTask.
    expect(response.statusCode).toBe(403);
    const fields = hiddenFields(response.body);
    const back = await user.request("GET", `/api/v1/auth/callback?${new URLSearchParams(fields)}`);
    expect(location(back)).toBe("/login?error=mfa_required");
    expect(user.jar.get("yourtask_session")).toBeUndefined();
  });

  test("failed administrator step-up retains the complete local destination", async () => {
    app = await createTestApp();
    const returnTo = "/spaces/team?view=board#ticket-7";
    const { response, user } = await signIn(app, { login: "admin-no2fa", returnTo });
    const back = await user.request("GET", `/api/v1/auth/callback?${new URLSearchParams(hiddenFields(response.body))}`);
    expect(location(back)).toBe(`/login?${new URLSearchParams({ error: "mfa_required", returnTo })}`);
    expect(user.jar.get("yourtask_session")).toBeUndefined();
  });

  test("callback rejects a forged state, a missing login cookie and a replayed code", async () => {
    app = await createTestApp();
    const anonymous = client(app);
    const forged = await anonymous.request("GET", "/api/v1/auth/callback?code=x&state=y");
    expect(location(forged)).toBe("/login?error=login_expired");

    // Перехватываем код до callback и пытаемся использовать дважды.
    const user = client(app);
    let response = await user.request("GET", "/api/v1/auth/login");
    response = await user.request("GET", location(response));
    response = await user.form("/dev/yourspace/authorize", {
      ...hiddenFields(response.body),
      login: "anna",
      password: "yourspace",
    });
    const callback = location(response);
    const flowCookie = user.jar.get("yourtask_login") as string;
    expect((await user.request("GET", callback)).headers.location).toBe("/");
    const replay = await app.inject({ url: callback, headers: { cookie: `yourtask_login=${flowCookie}` } });
    expect(location(replay)).toBe("/login?error=login_expired");
  });

  test("returnTo cannot redirect outside the application", async () => {
    app = await createTestApp();
    for (const returnTo of [
      "//evil.test",
      "/api/v1/me",
      "https://evil.test",
      "/tickets/../api/v1/me",
      "/tickets/%2e%2e/api/v1/me",
      "/%61pi/v1/me",
      "/dev/yourspace",
      "/login",
      "/unknown-screen",
      "/tickets/%ZZ",
      "/tickets/AOS-1\r\nX-Test:yes",
    ]) {
      const { response } = await signIn(app, { returnTo });
      expect(location(response), returnTo).toBe("/");
    }
  });

  test.each(["yourspace", "external"] as const)(
    "%s sign-in preserves an allowed screen, filters and anchor",
    async (authProvider) => {
      app = await createTestApp({ authProvider });
      const returnTo =
        "/search?q=" + encodeURIComponent('title ~ "' + "long-filter-".repeat(55) + '"') + "&space=production#result-7";
      const { response, user } = await signIn(app, { login: "anna", returnTo });
      expect(response.statusCode).toBe(302);
      expect(location(response)).toBe(returnTo);
      expect((await me(user)).statusCode).toBe(200);
    },
  );

  test.each(["/spaces?x=1#x", "/spaces/?tag=a&tag=b#list", "/settings/planning?tab=people#workweek"])(
    "sign-in keeps the entire registered destination %s",
    async (returnTo) => {
      app = await createTestApp();
      const { response } = await signIn(app, { login: "anna", returnTo });
      expect(location(response)).toBe(returnTo);
    },
  );

  test("callback revalidates a stored return destination before redirecting", async () => {
    app = await createTestApp();
    const user = client(app);
    let response = await user.request("GET", "/api/v1/auth/login?returnTo=%2Ftickets%2FAOS-1");
    response = await user.request("GET", location(response));
    response = await user.form("/dev/yourspace/authorize", {
      ...hiddenFields(response.body),
      login: "anna",
      password: TEST_PASSWORD,
    });
    await app.db.prepare("UPDATE auth_flows SET return_to = '//evil.test'").run();
    const callback = await user.request("GET", location(response));
    expect(location(callback)).toBe("/");
    expect((await me(user)).statusCode).toBe(200);
  });

  test("an expired bound flow retains its safe screen for the next sign-in attempt", async () => {
    app = await createTestApp();
    const user = client(app);
    const returnTo = "/boards/team?q=priority%20%3D%20Urgent#ticket-7";
    let response = await user.request("GET", "/api/v1/auth/login?" + new URLSearchParams({ returnTo }));
    response = await user.request("GET", location(response));
    response = await user.form("/dev/yourspace/authorize", {
      ...hiddenFields(response.body),
      login: "anna",
      password: TEST_PASSWORD,
    });
    await app.db.prepare("UPDATE auth_flows SET expires_at = 1").run();
    const callback = await user.request("GET", location(response));
    expect(location(callback)).toBe("/login?" + new URLSearchParams({ error: "login_expired", returnTo }));
    const audit = (await app.db.prepare("SELECT detail FROM security_events WHERE action = 'auth.failure'").get()) as {
      detail: string;
    };
    expect(JSON.parse(audit.detail)).toEqual({ code: "login_expired", reason: "flow_expired" });
    expect((await me(user)).statusCode).toBe(401);
  });

  test("profile language is stored", async () => {
    app = await createTestApp();
    const { user } = await signIn(app);
    const response = await user.request("PATCH", "/api/v1/me", { locale: "en" }, await csrf(user));
    expect(response.statusCode).toBe(200);
    expect(response.json().user.locale).toBe("en");
    expect((await me(user)).json().user.locale).toBe("en");
    const invalid = await user.request("PATCH", "/api/v1/me", { locale: "de" }, await csrf(user));
    expect(invalid.json().code).toBe("validation_failed");
  });

  test("animation preference is stored per user", async () => {
    app = await createTestApp();
    const { user } = await signIn(app);
    expect((await me(user)).json().user.animationsEnabled).toBe(true);
    const response = await user.request("PATCH", "/api/v1/me", { animationsEnabled: false }, await csrf(user));
    expect(response.statusCode).toBe(200);
    expect(response.json().user.animationsEnabled).toBe(false);
    expect((await me(user)).json().user.animationsEnabled).toBe(false);
    const invalid = await user.request("PATCH", "/api/v1/me", { animationsEnabled: "off" }, await csrf(user));
    expect(invalid.json().code).toBe("validation_failed");
  });
});

test("secure sessions and login flows use cookie prefixes", async () => {
  app = await createTestApp({ secureCookies: true });
  const { response, user } = await signIn(app);
  expect(response.statusCode).toBe(302);
  expect(user.jar.get("__Host-yourtask_session")).toBeTruthy();
  expect(user.jar.get("yourtask_session")).toBeUndefined();
  expect(String(response.headers["set-cookie"])).toContain("__Secure-yourtask_login=");
  expect(String(response.headers["set-cookie"])).toContain("Secure");
  expect((await me(user)).statusCode).toBe(200);
  const logout = await user.request("POST", "/api/v1/auth/logout", undefined, await csrf(user));
  expect(String(logout.headers["set-cookie"])).toContain("__Host-yourtask_session=; Max-Age=0");
});

test("same-browser reauthentication rotates and revokes the old session", async () => {
  app = await createTestApp();
  const { user } = await signIn(app);
  const oldCookie = user.jar.header();
  const oldId = (await me(user)).json().session.id;
  const start = await user.request("GET", "/api/v1/auth/login");
  const form = await user.request("GET", location(start));
  const authorized = await user.form("/dev/yourspace/authorize", {
    ...hiddenFields(form.body),
    login: "anna",
    password: TEST_PASSWORD,
  });
  const callback = await user.request("GET", location(authorized));
  expect(callback.statusCode).toBe(302);
  expect((await me(user)).json().session.id).not.toBe(oldId);
  expect((await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: oldCookie } })).statusCode).toBe(401);
});
