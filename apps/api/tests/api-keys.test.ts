import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, createTestApp, csrf, me, signIn, type Client } from "./helpers.js";
import { apiKeyCssPath } from "../src/sdk-api-key-management.js";
import { productApiKeys } from "../src/api-keys/service.js";
import type { Database } from "../src/db/index.js";
import { OidcYourSpace } from "../src/auth/oidc-provider.js";
let app: FastifyInstance;
afterEach(async () => app?.close());
const future = "2100-05-01T10:30";
async function issue(user: Client, fields: Record<string, string> = {}) {
  const page = await user.request("GET", "/API");
  const csrfToken = /name="csrfToken" value="([^"]+)"/.exec(page.body)?.[1] ?? "";
  return user.form("/API", { action: "issue", label: "Team <report>", expiresAt: future, csrfToken, ...fields });
}
function secret(body: string) {
  const result = /value="(ytt_[A-Za-z0-9_-]{43})"/.exec(body)?.[1];
  expect(result).toBeTruthy();
  return result!;
}
async function ticket(user: Client) {
  const spaces = (await user.request("GET", "/api/v1/spaces")).json().items;
  const types = (await user.request("GET", "/api/v1/ticket-types")).json().items;
  const result = await user.request(
    "POST",
    "/api/v1/tickets",
    {
      spaceId: spaces.find((s: { slug: string }) => s.slug === "production").id,
      typeId: types.find((t: { key: string }) => t.key === "task").id,
      title: "API fixture",
    },
    await csrf(user),
  );
  expect(result.statusCode).toBe(201);
  return result.json();
}
const read = (token: string, key: string) =>
  app.inject({ url: "/api/v1/external/tickets/" + key, headers: { authorization: "Bearer " + token } });

test("local /API issues one-time scoped credentials, reads real ticket summaries and revokes them", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  for (const path of ["/API", "/api", "/API/", "/api/"]) {
    const page = await admin.request("GET", path);
    expect(page.statusCode).toBe(200);
    expect(page.headers.location).toBeUndefined();
    expect(page.body).toContain("Ключи API");
    expect(page.body).toContain("tickets:read");
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.headers["referrer-policy"]).toBe("same-origin");
  }
  const css = await app.inject({ url: apiKeyCssPath });
  expect(css.statusCode).toBe(200);
  expect(css.headers["content-type"]).toContain("text/css");
  const created = await issue(admin);
  expect(created.statusCode).toBe(200);
  const token = secret(created.body);
  expect(created.body).toContain("Team &lt;report&gt;");
  expect(created.headers["referrer-policy"]).toBe("same-origin");
  const row = app.db.prepare("SELECT * FROM product_api_keys").get() as {
    id: string;
    token_hash: string;
    expires_at: number;
  };
  expect(row.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
  expect(row.expires_at).toBe(Date.parse(future + "Z"));
  expect(JSON.stringify(row)).not.toContain(token);
  expect((await admin.request("GET", "/API")).body).not.toContain(token);
  const target = await ticket(admin);
  const result = await read(token, target.key);
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({
    key: target.key,
    title: target.title,
    typeId: target.typeId,
    statusId: target.statusId,
  });
  expect((await app.inject({ url: "/api/v1/me", headers: { authorization: "Bearer " + token } })).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        method: "PATCH",
        url: "/api/v1/tickets/" + target.key,
        headers: { authorization: "Bearer " + token },
        payload: { version: target.version, title: "forged" },
      })
    ).statusCode,
  ).toBe(401);
  const csrfToken = (await me(admin)).json().csrfToken;
  expect((await admin.form("/API", { action: "revoke", id: row.id, csrfToken })).statusCode).toBe(303);
  expect((await read(token, target.key)).statusCode).toBe(401);
  const audit = JSON.stringify(
    app.db.prepare("SELECT action,detail FROM security_events WHERE action LIKE 'api_key.%'").all(),
  );
  expect(audit).toContain("api_key.issue");
  expect(audit).toContain("api_key.revoke");
  expect(audit).not.toContain(token);
});

test("management rejects anonymous/member, missing CSRF, bad origins, invalid dates and duplicate fields", async () => {
  app = await createTestApp();
  const member = (await signIn(app, { login: "anna" })).user,
    admin = (await signIn(app, { login: "admin" })).user;
  const guest = await app.inject({ url: "/API" });
  expect(guest.statusCode).toBe(303);
  expect(guest.headers.location).toBe("/login?returnTo=%2FAPI");
  expect((await app.inject({ method: "POST", url: "/API", payload: { action: "issue" } })).statusCode).toBe(401);
  expect((await member.request("GET", "/API")).statusCode).toBe(403);
  expect((await member.form("/API", { action: "issue" })).statusCode).toBe(403);
  expect((await issue(admin, { csrfToken: "" })).statusCode).toBe(403);
  for (const expiresAt of ["", "not-a-date", "2000-01-01T12:00", "2100-02-30T12:00"])
    expect((await issue(admin, { expiresAt })).statusCode).toBe(400);
  expect((await issue(admin, { label: "" })).statusCode).toBe(400);
  const csrfToken = (await me(admin)).json().csrfToken;
  expect(
    (
      await admin.request(
        "POST",
        "/API",
        new URLSearchParams({ action: "issue", label: "x", expiresAt: future, csrfToken }).toString(),
        { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await admin.request("POST", "/API", `action=issue&action=revoke&csrfToken=${csrfToken}`, {
        "content-type": "application/x-www-form-urlencoded",
      })
    ).statusCode,
  ).toBe(400);
  expect(app.db.prepare("SELECT count(*) AS n FROM product_api_keys").get()).toEqual({ n: 0 });
  const sessionId = (await me(admin)).json().session.id;
  app.db.prepare("UPDATE sessions SET lens_kind='profile',lens_id='profile-superadmin' WHERE id=?").run(sessionId);
  expect((await admin.request("GET", "/API")).statusCode).toBe(403);
  app.db.prepare("UPDATE sessions SET lens_kind=NULL,lens_id=NULL,mfa=0 WHERE id=?").run(sessionId);
  expect((await admin.request("GET", "/API")).statusCode).toBe(403);
});

test("expired, foreign-audience, wrong-scope, ineligible-owner and deleted-ticket requests fail closed", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user,
    target = await ticket(admin);
  const token = secret((await issue(admin)).body),
    row = app.db.prepare("SELECT id,owner_id FROM product_api_keys").get() as { id: string; owner_id: string };
  app.db.prepare("UPDATE product_api_keys SET operations='[\"tickets:write\"]'").run();
  expect((await read(token, target.key)).statusCode).toBe(401);
  app.db.prepare("UPDATE product_api_keys SET operations='[\"tickets:read\"]',audience='yourwiki'").run();
  expect((await read(token, target.key)).statusCode).toBe(401);
  app.db.prepare("UPDATE product_api_keys SET audience='yourtask',expires_at=?").run(Date.now() - 1);
  expect((await read(token, target.key)).statusCode).toBe(401);
  app.db.prepare("UPDATE product_api_keys SET expires_at=?").run(Date.parse(future + "Z"));
  app.db.prepare("UPDATE tickets SET deleted_at=? WHERE key=?").run(Date.now(), target.key);
  expect((await read(token, target.key)).statusCode).toBe(404);
  app.db.prepare("UPDATE users SET role='member' WHERE id=?").run(row.owner_id);
  app.db.prepare("UPDATE users SET role='superadmin' WHERE id=?").run(row.owner_id);
  expect((await read(token, target.key)).statusCode).toBe(401);
  const deactivatedToken = secret((await issue(admin)).body);
  app.db.prepare("UPDATE users SET deactivated_at=? WHERE id=?").run(Date.now(), row.owner_id);
  expect((await read(deactivatedToken, target.key)).statusCode).toBe(401);
  app.db.prepare("UPDATE users SET deactivated_at=NULL WHERE id=?").run(row.owner_id);
  expect((await read(deactivatedToken, target.key)).statusCode).toBe(401);
});

test("a standard external OIDC bootstrap administrator manages local keys without YourSpace", async () => {
  const issuer = "https://external.example",
    key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let nonce = "",
    externalAdmin = true,
    statusUnavailable = false;
  const statusUrl = "https://identity-status.example/check";
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === statusUrl) {
      expect(init?.method).toBe("POST");
      expect(init?.body?.toString()).toBe("sub=external-admin");
      return statusUnavailable
        ? new Response("", { status: 503 })
        : Response.json({ sub: "external-admin", active: true, admin: externalAdmin });
    }
    if (url.endsWith("/userinfo")) return Response.json({ sub: "external-admin", admin: externalAdmin });
    if (url.endsWith("/.well-known/openid-configuration"))
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/jwks",
        userinfo_endpoint: issuer + "/userinfo",
      });
    if (url.endsWith("/jwks"))
      return Response.json({
        keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "k", alg: "RS256", use: "sig" }],
      });
    if (url.endsWith("/token")) {
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url"),
        body =
          encode({ alg: "RS256", kid: "k" }) +
          "." +
          encode({
            iss: issuer,
            aud: "task-client",
            sub: "external-admin",
            exp: Math.floor(Date.now() / 1000) + 60,
            nonce,
            amr: ["pwd", "otp"],
          });
      return Response.json({
        id_token: body + "." + sign("RSA-SHA256", Buffer.from(body), key.privateKey).toString("base64url"),
        access_token: "external-access-token",
        expires_in: 60,
      });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const yourspace = {
    mode: "oidc" as const,
    issuer,
    clientId: "task-client",
    clientSecret: "fixture",
    scopes: "openid profile",
    statusUrl,
  };
  app = await createTestApp(
    {
      authProvider: "external",
      bootstrapAdminSubject: "external-admin",
      yourspace,
      seedTestData: true,
      yourwiki: { mode: "off" },
    },
    { provider: new OidcYourSpace(yourspace, fetcher, true) },
  );
  const admin = client(app),
    start = await admin.request("GET", "/api/v1/auth/login?returnTo=%2FAPI"),
    destination = new URL(String(start.headers.location));
  nonce = destination.searchParams.get("nonce")!;
  const callback = await admin.request(
    "GET",
    "/api/v1/auth/callback?code=fixture&state=" + destination.searchParams.get("state"),
  );
  expect(callback.statusCode).toBe(302);
  expect(callback.headers.location).toBe("/API");
  expect((await me(admin)).json().user.role).toBe("superadmin");
  const issued = await issue(admin);
  expect(issued.statusCode).toBe(200);
  const token = secret(issued.body),
    target = await ticket(admin);
  const cookie = await csrf(admin);
  expect((await admin.request("POST", "/api/v1/auth/logout", undefined, cookie)).statusCode).toBe(204);
  const startTime = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(startTime);
  try {
    expect((await read(token, target.key)).statusCode).toBe(200);
    statusUnavailable = true;
    clock.mockReturnValue(startTime + 29_999);
    expect((await read(token, target.key)).statusCode).toBe(200);
    clock.mockReturnValue(startTime + 30_000);
    expect((await read(token, target.key)).statusCode).toBe(503);
    statusUnavailable = false;
    externalAdmin = false;
    expect((await read(token, target.key)).statusCode).toBe(401);
  } finally {
    clock.mockRestore();
  }
});

test.skipIf(!!process.env.TEST_POSTGRES_SUITE_URL)("local API keys survive an ordinary SQLite reopen", async () => {
  const root = mkdtempSync(join(tmpdir(), "task-keys-"));
  try {
    const databasePath = join(root, "task.db");
    app = await createTestApp({ databasePath });
    const admin = (await signIn(app, { login: "admin" })).user;
    const token = secret((await issue(admin)).body),
      target = await ticket(admin);
    await app.close();
    app = await createTestApp({ databasePath });
    expect((await read(token, target.key)).statusCode).toBe(200);
    const next = (await signIn(app, { login: "admin" })).user;
    expect((await next.request("GET", "/API")).body).toContain("Team &lt;report&gt;");
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.TEST_POSTGRES_SUITE_URL)(
  "PostgreSQL keys survive connection reopen and revocation propagates",
  async () => {
    app = await createTestApp();
    const admin = (await signIn(app, { login: "admin" })).user,
      target = await ticket(admin);
    const token = secret((await issue(admin)).body),
      schema = (app.db.prepare("SELECT current_schema() AS name").get() as { name: string }).name;
    const url = new URL(process.env.TEST_POSTGRES_SUITE_URL!);
    url.searchParams.set("options", "-csearch_path=" + schema + ",public");
    const { PostgresSliceDatabase } = await import("../../../tools/database-postgres/client.mjs");
    let connection = new PostgresSliceDatabase(url.href);
    await connection.close();
    connection = new PostgresSliceDatabase(url.href);
    try {
      const service = productApiKeys(connection as unknown as Database);
      expect(service.ticket(token, target.key).key).toBe(target.key);
      const row = app.db.prepare("SELECT id,owner_id FROM product_api_keys").get() as { id: string; owner_id: string };
      service.revoke({ id: row.owner_id, name: "Admin" }, row.id);
      expect((await read(token, target.key)).statusCode).toBe(401);
    } finally {
      await connection.close();
    }
  },
);

test.skipIf(!!process.env.TEST_POSTGRES_SUITE_URL)(
  "key issuance and revocation roll back when audit storage fails",
  async () => {
    app = await createTestApp();
    const admin = (await signIn(app, { login: "admin" })).user;
    app.db.exec(
      "CREATE TRIGGER reject_api_key_audit BEFORE INSERT ON security_events WHEN NEW.action='api_key.issue' BEGIN SELECT RAISE(ABORT,'audit failure'); END",
    );
    expect((await issue(admin)).statusCode).toBe(500);
    expect(app.db.prepare("SELECT count(*) AS n FROM product_api_keys").get()).toEqual({ n: 0 });
    app.db.exec("DROP TRIGGER reject_api_key_audit");
    const token = secret((await issue(admin)).body),
      target = await ticket(admin);
    const row = app.db.prepare("SELECT id FROM product_api_keys").get() as { id: string };
    app.db.exec(
      "CREATE TRIGGER reject_api_key_audit BEFORE INSERT ON security_events WHEN NEW.action='api_key.revoke' BEGIN SELECT RAISE(ABORT,'audit failure'); END",
    );
    expect(
      (await admin.form("/API", { action: "revoke", id: row.id, csrfToken: (await me(admin)).json().csrfToken }))
        .statusCode,
    ).toBe(500);
    expect((await read(token, target.key)).statusCode).toBe(200);
  },
);
