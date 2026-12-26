import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, createTestApp, csrf, me, signIn, type Client } from "./helpers.js";
import { apiKeyCssPath } from "@yourworkspace/service/api-key-management";
import { productApiKeys } from "../src/api-keys/service.js";
import { importLegacySpacePolicies } from "../src/access/upgrade.js";
import type { Database } from "../src/db/index.js";
import { OidcYourSpace } from "../src/auth/oidc-provider.js";
let app: FastifyInstance;
afterEach(async () => app?.close());
const future = "2100-05-01T10:30";
async function issue(user: Client, fields: Record<string, string> = {}) {
  const page = await user.request("GET", "/API");
  const csrfToken = /name="csrfToken" value="([^"]+)"/.exec(page.body)?.[1] ?? "";
  return user.form("/API", {
    action: "issue",
    label: "Team <report>",
    expiresAt: future,
    csrfToken,
    "grant.tickets:read": "1",
    "grant.space.space-production": "1",
    "grant.field.title": "1",
    "grant.field.statusId": "1",
    "grant.field.typeId": "1",
    ...fields,
  });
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
  const row = (await app.db.prepare("SELECT * FROM product_api_keys").get()) as {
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
    await app.db.prepare("SELECT action,detail FROM security_events WHERE action LIKE 'api_key.%'").all(),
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
  for (const expiresAt of ["not-a-date", "2000-01-01T12:00", "2100-02-30T12:00"])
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
  expect(await app.db.prepare("SELECT count(*) AS n FROM product_api_keys").get()).toEqual({ n: 0 });
  const sessionId = (await me(admin)).json().session.id;
  expect(
    (await admin.request("PUT", "/api/v1/me/lens", { kind: "profile", id: "profile-superadmin" }, await csrf(admin)))
      .statusCode,
  ).toBe(404);
  await app.db.prepare("UPDATE sessions SET mfa=0 WHERE id=?").run(sessionId);
  expect((await admin.request("GET", "/API")).statusCode).toBe(403);
});

test("expired, foreign-audience, wrong-scope, ineligible-owner and deleted-ticket requests fail closed", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user,
    target = await ticket(admin);
  const token = secret((await issue(admin)).body),
    row = (await app.db.prepare("SELECT id,owner_id FROM product_api_keys").get()) as { id: string; owner_id: string };
  await app.db.prepare("UPDATE product_api_keys SET operations='[\"tickets:write\"]'").run();
  expect((await read(token, target.key)).statusCode).toBe(401);
  await app.db.prepare("UPDATE product_api_keys SET operations='[\"tickets:read\"]',audience='yourwiki'").run();
  expect((await read(token, target.key)).statusCode).toBe(401);
  await app.db.prepare("UPDATE product_api_keys SET audience='yourtask',expires_at=?").run(Date.now() - 1);
  expect((await read(token, target.key)).statusCode).toBe(401);
  await app.db.prepare("UPDATE product_api_keys SET expires_at=?").run(Date.parse(future + "Z"));
  await app.db.prepare("UPDATE tickets SET deleted_at=? WHERE key=?").run(Date.now(), target.key);
  expect((await read(token, target.key)).statusCode).toBe(404);
  await app.db.prepare("UPDATE users SET role='member' WHERE id=?").run(row.owner_id);
  await app.db.prepare("UPDATE users SET role='superadmin' WHERE id=?").run(row.owner_id);
  expect((await read(token, target.key)).statusCode).toBe(401);
  const deactivatedToken = secret((await issue(admin)).body);
  await app.db.prepare("UPDATE users SET deactivated_at=? WHERE id=?").run(Date.now(), row.owner_id);
  expect((await read(deactivatedToken, target.key)).statusCode).toBe(401);
  await app.db.prepare("UPDATE users SET deactivated_at=NULL WHERE id=?").run(row.owner_id);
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
      schema = ((await app.db.prepare("SELECT current_schema() AS name").get()) as { name: string }).name;
    const url = new URL(process.env.TEST_POSTGRES_SUITE_URL!);
    url.searchParams.set("options", "-csearch_path=" + schema + ",public");
    const { PostgresSliceDatabase } = await import("../../../tools/database-postgres/client.mjs");
    let connection = new PostgresSliceDatabase(url.href);
    await connection.close();
    connection = new PostgresSliceDatabase(url.href);
    try {
      const service = productApiKeys(connection as unknown as Database);
      expect((await service.ticket(token, target.key)).key).toBe(target.key);
      const row = (await app.db.prepare("SELECT id,owner_id FROM product_api_keys").get()) as {
        id: string;
        owner_id: string;
      };
      await service.revoke({ id: row.owner_id, name: "Admin" }, row.id);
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
    await app.db.exec(
      "CREATE TRIGGER reject_api_key_audit BEFORE INSERT ON security_events WHEN NEW.action='api_key.issue' BEGIN SELECT RAISE(ABORT,'audit failure'); END",
    );
    expect((await issue(admin)).statusCode).toBe(500);
    expect(await app.db.prepare("SELECT count(*) AS n FROM product_api_keys").get()).toEqual({ n: 0 });
    await app.db.exec("DROP TRIGGER reject_api_key_audit");
    const token = secret((await issue(admin)).body),
      target = await ticket(admin);
    const row = (await app.db.prepare("SELECT id FROM product_api_keys").get()) as { id: string };
    await app.db.exec(
      "CREATE TRIGGER reject_api_key_audit BEFORE INSERT ON security_events WHEN NEW.action='api_key.revoke' BEGIN SELECT RAISE(ABORT,'audit failure'); END",
    );
    expect(
      (await admin.form("/API", { action: "revoke", id: row.id, csrfToken: (await me(admin)).json().csrfToken }))
        .statusCode,
    ).toBe(500);
    expect((await read(token, target.key)).statusCode).toBe(200);
  },
);

test("selected spaces and fields restrict external reads; old tokens do not expand", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const target = await ticket(admin);
  const form = {
    action: "issue",
    label: "Status only",
    "grant.tickets:read": "1",
    expiresAt: future,
    csrfToken: (await me(admin)).json().csrfToken,
  };
  const issueScoped = (options: Record<string, string>) => admin.form("/API", { ...form, ...options });
  expect((await issueScoped({})).statusCode).toBe(400);
  expect((await issueScoped({ "grant.space.missing": "1" })).statusCode).toBe(400);
  expect((await issueScoped({ "grant.space.space-production": "1", "grant.field.description": "1" })).statusCode).toBe(
    400,
  );
  const other = secret((await issueScoped({ "grant.space.space-core": "1" })).body);
  expect((await read(other, target.key)).statusCode).toBe(404);
  const result = await issueScoped({ "grant.space.space-production": "1", "grant.field.statusId": "1" });
  const scoped = secret(result.body);
  expect((await read(scoped, target.key)).json()).toEqual({ key: target.key, statusId: target.statusId });
  const onlyKey = secret((await issueScoped({ "grant.space.space-production": "1" })).body);
  expect((await read(onlyKey, target.key)).json()).toEqual({ key: target.key });
  await app.db
    .prepare("UPDATE product_api_keys SET operations=? WHERE token_hash=?")
    .run('["tickets:read"]', createHash("sha256").update(onlyKey).digest("hex"));
  // A raw legacy record has no implicit runtime scope. Simulate the upgrade
  // transaction of an installation with one old and two explicitly scoped keys.
  expect((await read(onlyKey, target.key)).statusCode).toBe(404);
  await app.db.prepare("UPDATE spaces SET access_policy='direct' WHERE id='space-direction'").run();
  await app.db.prepare("UPDATE access_bootstrap SET key_scopes_imported_at=NULL").run();
  await importLegacySpacePolicies(app.db, {});
  const savedOps = async () =>
    JSON.parse(
      (
        (await app.db
          .prepare("SELECT operations FROM product_api_keys WHERE token_hash=?")
          .get(createHash("sha256").update(onlyKey).digest("hex"))) as { operations: string }
      ).operations,
    ) as string[];
  const original = await savedOps();
  expect(original).toContain("space.space-production");
  expect(original).not.toContain("space.space-direction");
  expect((await read(onlyKey, target.key)).json()).toEqual({
    key: target.key,
    statusId: target.statusId,
    title: target.title,
    typeId: target.typeId,
  });
  await app.db
    .prepare("INSERT INTO spaces(id,slug,name,created_at,updated_at) VALUES('space-future','future','Future',1,1)")
    .run();
  await app.db.prepare("UPDATE spaces SET access_policy='open' WHERE id='space-direction'").run();
  await importLegacySpacePolicies(app.db, {});
  expect(await savedOps()).toEqual(original);
  expect((await read(scoped, target.key)).json()).toEqual({ key: target.key, statusId: target.statusId });
  await app.db.prepare("UPDATE tickets SET space_id='space-future' WHERE key=?").run(target.key);
  expect((await read(onlyKey, target.key)).statusCode).toBe(404);
  await app.db.prepare("UPDATE tickets SET space_id='space-direction' WHERE key=?").run(target.key);
  expect((await read(onlyKey, target.key)).statusCode).toBe(404);
  await app.db.prepare("UPDATE spaces SET access_policy='direct' WHERE id='space-core'").run();
  await app.db.prepare("UPDATE tickets SET space_id='space-production' WHERE key=?").run(target.key);
  expect((await read(onlyKey, target.key)).statusCode).toBe(200);
  await app.db.prepare("UPDATE spaces SET access_policy='direct' WHERE id='space-production'").run();
  expect((await read(onlyKey, target.key)).statusCode).toBe(404);
  expect((await admin.request("GET", "/API")).body).not.toContain(scoped);
});

test("restricted spaces are excluded from API key selection and legacy reads", async () => {
  vi.stubEnv("YOURTASK_SUPERADMIN_SPACE_IDS", "space-production");
  try {
    app = await createTestApp();
    const admin = (await signIn(app, { login: "admin" })).user;
    const target = await ticket(admin);
    expect((await admin.request("GET", "/API")).body).not.toContain("grant.space.space-production");
    expect((await issue(admin)).statusCode).toBe(400);
    const token = secret(
      (
        await admin.form("/API", {
          action: "issue",
          label: "Core",
          "grant.tickets:read": "1",
          expiresAt: future,
          csrfToken: (await me(admin)).json().csrfToken,
          "grant.space.space-core": "1",
        })
      ).body,
    );
    await app.db.prepare("UPDATE product_api_keys SET operations=?").run('["tickets:read"]');
    expect((await read(token, target.key)).statusCode).toBe(404);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("owned keys update in place with unbounded expiry and immediately changed operations", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const target = await ticket(admin);
  const token = secret((await issue(admin)).body);
  const row = (await app.db
    .prepare('SELECT id,owner_id AS "ownerId",token_hash AS "hash" FROM product_api_keys')
    .get()) as { id: string; ownerId: string; hash: string };
  const before = (await app.db
    .prepare("SELECT operations,expires_at AS expiry FROM product_api_keys WHERE id=?")
    .get(row.id)) as { operations: string; expiry: number };
  const original = JSON.parse(before.operations) as string[];
  const grantFields = Object.fromEntries(original.map((op) => ["grant." + op, "1"]));
  expect(
    (
      await admin.form("/API", {
        action: "update",
        id: row.id,
        label: "Renamed only",
        expiresAt: future,
        csrfToken: (await me(admin)).json().csrfToken,
        ...grantFields,
      })
    ).statusCode,
  ).toBe(303);
  expect(
    await app.db.prepare("SELECT operations,expires_at AS expiry FROM product_api_keys WHERE id=?").get(row.id),
  ).toEqual(before);
  const form = {
    action: "update",
    id: row.id,
    label: "List timestamps",
    expiresAt: "",
    csrfToken: (await me(admin)).json().csrfToken,
    "grant.tickets:list": "1",
    "grant.space.space-production": "1",
    "grant.field.updatedAt": "1",
  };
  expect((await admin.form("/API", form)).statusCode).toBe(303);
  expect((await read(token, target.key)).statusCode).toBe(401);
  const list = await app.inject({ url: "/api/v1/external/tickets", headers: { authorization: "Bearer " + token } });
  expect(list.statusCode).toBe(200);
  expect(list.json().items).toContainEqual({ key: target.key, updatedAt: expect.any(Number) });
  expect(
    list.json().items.every((item: Record<string, unknown>) => Object.keys(item).sort().join() === "key,updatedAt"),
  ).toBe(true);
  expect(
    await app.db.prepare('SELECT token_hash AS "hash",expires_at AS "expiry" FROM product_api_keys').get(),
  ).toEqual({ hash: row.hash, expiry: 8640000000000000 });
  const service = productApiKeys(app.db);
  expect((await service.list(row.ownerId))[0]?.selected).toContain("tickets:list");
  expect((await service.list("other-owner"))[0]?.selected).toBeUndefined();
  const another = (await app.db.prepare("SELECT id FROM users WHERE id<>? LIMIT 1").get(row.ownerId)) as { id: string };
  await app.db.prepare("UPDATE users SET role='superadmin',deactivated_at=NULL WHERE id=?").run(another.id);
  expect((await service.list(another.id))[0]?.selected).toBeUndefined();
  await expect(
    service.update({ id: another.id, name: "Other admin" }, row.id, "Stolen", "", [
      "tickets:list",
      "space.space-production",
    ]),
  ).rejects.toMatchObject({ status: 404 });

  await expect(
    service.update({ id: "other-owner", name: "Other" }, row.id, "Stolen", "", [
      "tickets:list",
      "space.space-production",
    ]),
  ).rejects.toMatchObject({ status: 403 });
  expect((await admin.form("/API", { ...form, "grant.space.missing": "1" })).statusCode).toBe(400);
  await app.db.prepare("UPDATE spaces SET access_policy='direct' WHERE id='space-production'").run();
  expect(
    (await app.inject({ url: "/api/v1/external/tickets", headers: { authorization: "Bearer " + token } })).json(),
  ).toEqual({ items: [] });
  expect((await admin.form("/API", form)).statusCode).toBe(400);
  expect((await admin.form("/API", { action: "revoke", id: row.id, csrfToken: form.csrfToken })).statusCode).toBe(303);
  expect((await admin.form("/API", form)).statusCode).toBe(400);
  expect(
    (await app.inject({ url: "/api/v1/external/tickets", headers: { authorization: "Bearer " + token } })).statusCode,
  ).toBe(401);
});

test("list uses a fixed SQL budget and audits every returned ticket without exposing hidden rows", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const token = secret((await issue(admin, { "grant.tickets:list": "1" })).body);
  const service = productApiKeys(app.db);
  async function count() {
    const spy = vi.spyOn(app.db, "prepare");
    try {
      const { items } = await service.ticketList(token);
      return { items, statements: spy.mock.calls.length };
    } finally {
      spy.mockRestore();
    }
  }
  const created = await ticket(admin);
  const first = await count();
  expect(first.items).toContainEqual(await service.ticket(token, created.key));
  const batch = app.db
    .prepare(`INSERT INTO tickets(id,number,key,space_id,type_id,status_id,title,created_at,updated_at,status_changed_at)
    VALUES(?,?,?,'space-production','type-task','status-task-backlog','List fixture',1,1,1)`);
  await app.db.transaction(async () => {
    for (let n = 0; n < 103; n++) await batch.run("scoped-" + n, 50000 + n, "EXT-" + (50000 + n));
  })();
  await app.db.prepare("UPDATE tickets SET deleted_at=2 WHERE id='scoped-0'").run();
  await app.db.prepare("UPDATE tickets SET purged_at=2 WHERE id='scoped-1'").run();
  const reads = async () =>
    (
      (await app.db.prepare("SELECT count(*) AS n FROM security_events WHERE action='api_key.read'").get()) as {
        n: number;
      }
    ).n;
  const before = await reads();
  const many = await count();
  expect(many.items).toHaveLength(100);
  expect(many.items.some((item) => item.key === "EXT-50000" || item.key === "EXT-50001")).toBe(false);
  expect((await reads()) - before).toBe(100);
  expect(many.statements).toBe(first.statements);
  expect(many.statements).toBeLessThanOrEqual(8);
});

test("bot connections disclose only separate scope and expiry metadata", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const user = (await me(admin)).json().user;
  const expiry = Date.now() + 86400000;
  await app.db
    .prepare(
      "INSERT INTO bot_notification_credentials(user_id,subject,token_hash,created_at,expires_at) VALUES(?,?,?,?,?)",
    )
    .run(user.id, "private-bot-subject", "private-notification-hash", Date.now(), expiry);
  await app.db
    .prepare("INSERT INTO bot_ticket_credentials(id,user_id,subject,client,token_hash,expires_at) VALUES(?,?,?,?,?,?)")
    .run("private-bot-id", user.id, "private-bot-subject", "yourtask-bot", "private-ticket-hash", expiry);
  const service = productApiKeys(app.db);
  const connections = await service.connections();
  expect(connections).toHaveLength(2);
  expect(connections.map((c) => c.permissions).join()).toContain("notifications:read");
  expect(connections.map((c) => c.permissions).join()).toContain("tickets:preview");
  const page = await admin.request("GET", "/API");
  expect(page.statusCode).toBe(200);
  expect(page.body).toContain("notifications:read");
  expect(page.body).toContain("tickets:preview");
  expect(page.body).not.toContain("private-");
  expect(page.body).not.toContain(user.id);
  expect(await app.db.prepare("SELECT count(*) AS n FROM bot_ticket_credentials").get()).toEqual({ n: 1 });
});

test("explicit blank expiry issues an unbounded key without adding list or date grants", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const target = await ticket(admin);
  const token = secret((await issue(admin, { expiresAt: "" })).body);
  expect((await read(token, target.key)).json()).toEqual({
    key: target.key,
    title: target.title,
    typeId: target.typeId,
    statusId: target.statusId,
  });
  expect(
    (await app.inject({ url: "/api/v1/external/tickets", headers: { authorization: "Bearer " + token } })).statusCode,
  ).toBe(401);
  const row = (await app.db.prepare('SELECT owner_id AS "ownerId" FROM product_api_keys').get()) as { ownerId: string };
  expect((await productApiKeys(app.db).list(row.ownerId))[0]?.expiresAt).toBeNull();
});
