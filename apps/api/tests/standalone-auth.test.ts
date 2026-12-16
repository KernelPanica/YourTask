import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, client, csrf, location, me } from "./helpers.js";
import { loadConfig } from "../src/config.js";
import { migrate, openDatabase, orm } from "../src/db/index.js";
import { provisionUser } from "../src/users/service.js";
import { users } from "../src/db/schema.js";
import { productDirectory } from "../src/products.js";
import type { Identity } from "../src/auth/provider.js";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});
const issuer = "https://identity.example.org";
const identity: Identity = {
  subject: "person-1",
  email: "same@example.org",
  name: "Person",
  method: "password",
  mfa: true,
};
const options = { issuer, external: true, bootstrapSubject: "person-1" };

test("external production configuration needs no YourSpace URLs or credentials", () => {
  const config = loadConfig({
    NODE_ENV: "production",
    YOURTASK_SECRET_KEY: "x".repeat(40),
    YOURTASK_PUBLIC_URL: "https://task.example.org",
    YOURTASK_AUTH_PROVIDER: "external",
    YOURTASK_OIDC_ISSUER: issuer,
    YOURTASK_OIDC_CLIENT_ID: "task-client",
    YOURTASK_OIDC_CLIENT_SECRET: "secret",
  });
  expect(config.yourspaceUrl).toBe("");
  expect(config.yourspace).toMatchObject({ mode: "oidc", issuer, clientId: "task-client" });
});

test("issuer/sub identity keeps rights and never links by email or foreign role", () => {
  const db = openDatabase(":memory:");
  try {
    migrate(db);
    const store = orm(db);
    const first = provisionUser(store, identity, [], options);
    expect(first.role).toBe("superadmin");
    const returning = provisionUser(store, { ...identity, email: "changed@example.org" }, [], {
      ...options,
      bootstrapSubject: "",
    });
    expect(returning.id).toBe(first.id);
    expect(returning.role).toBe("superadmin");
    const otherIssuer = provisionUser(store, { ...identity, role: "superadmin" }, [identity.email], {
      ...options,
      issuer: "https://another.example.org",
      bootstrapSubject: "",
    });
    expect(otherIssuer.id).not.toBe(first.id);
    expect(otherIssuer.role).toBe("member");
    const otherSubject = provisionUser(store, { ...identity, subject: "person-2" }, [], options);
    expect(otherSubject.id).not.toBe(first.id);
    expect(otherSubject.role).toBe("member");
    expect(
      provisionUser(store, { ...identity, subject: "first-without-mfa", mfa: false }, [], {
        ...options,
        bootstrapSubject: "first-without-mfa",
      }).role,
    ).toBe("member");
    expect(store.select().from(users).all()).toHaveLength(4);
  } finally {
    db.close();
  }
});

test("external callback creates a session without catalog or product API calls", async () => {
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network permitted"));
  try {
    app = await createTestApp(
      {
        authProvider: "external",
        bootstrapAdminSubject: "person-1",
        seedTestData: false,
        yourspaceUrl: "",
        yourspace: { mode: "oidc", issuer, clientId: "task", clientSecret: "secret", scopes: "openid" },
      },
      {
        provider: {
          kind: "oidc",
          authorizationUrl: async (request) => `${issuer}/authorize?state=${request.state}`,
          exchange: async () => identity,
        },
      },
    );
    expect((await app.inject("/api/v1/auth/config")).json()).toEqual({ provider: "external" });
    const user = client(app);
    const login = await user.request("GET", "/api/v1/auth/login");
    const state = new URL(location(login)).searchParams.get("state");
    const callback = await user.request("GET", `/api/v1/auth/callback?code=test&state=${state}`);
    expect(callback.statusCode).toBe(302);
    expect((await me(user)).json().user.role).toBe("superadmin");
    const directory = productDirectory({ yourspaceUrl: "", publicUrl: "https://task.example.org" });
    expect((await directory.list()).map((item) => item.id)).toEqual(["yourtask"]);
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("independent external OIDC sign-ins coexist and one can revoke the other", async () => {
  app = await createTestApp(
    {
      authProvider: "external",
      seedTestData: false,
      yourspaceUrl: "",
      yourspace: { mode: "oidc", issuer, clientId: "task", clientSecret: "secret", scopes: "openid" },
    },
    {
      provider: {
        kind: "oidc",
        authorizationUrl: async (request) => `${issuer}/authorize?state=${request.state}`,
        exchange: async () => identity,
      },
    },
  );
  const laptop = client(app),
    phone = client(app);
  const agents = [
    "Mozilla/5.0 (X11; Linux x86_64; rv:134.0) Gecko/20100101 Firefox/134.0",
    "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
  ];
  for (const [index, device] of [laptop, phone].entries()) {
    const login = await device.request("GET", "/api/v1/auth/login");
    const state = new URL(location(login)).searchParams.get("state");
    expect(
      (
        await device.request("GET", `/api/v1/auth/callback?code=test&state=${state}`, undefined, {
          "user-agent": agents[index]!,
        })
      ).statusCode,
    ).toBe(302);
  }
  const first = (await me(laptop)).json(),
    second = (await me(phone)).json();
  expect(first.user.id).toBe(second.user.id);
  expect(first.session.id).not.toBe(second.session.id);
  expect(first.csrfToken).not.toBe(second.csrfToken);
  const list = (await laptop.request("GET", "/api/v1/me/sessions")).json().items;
  expect(list).toHaveLength(2);
  expect(list).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: first.session.id, userAgent: agents[0] }),
      expect.objectContaining({ id: second.session.id, userAgent: agents[1] }),
    ]),
  );
  expect((await phone.request("GET", "/api/v1/me/sessions")).json().items).toHaveLength(2);
  expect(
    (await laptop.request("DELETE", `/api/v1/me/sessions/${second.session.id}`, undefined, await csrf(laptop)))
      .statusCode,
  ).toBe(204);
  expect((await me(phone)).statusCode).toBe(401);
  expect((await me(laptop)).statusCode).toBe(200);
});
