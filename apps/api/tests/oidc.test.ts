import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { OidcYourSpace } from "../src/auth/oidc-provider.js";
import { client, createTestApp, csrf, FakeCatalog, location, me } from "./helpers.js";

const issuer = "https://id.yourspace.example";

const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "ys-key-1";

/** id_token, подписанный ключом YourSpace (RS256), или чужим ключом — для проверки подписи. */
function jwt(claims: Record<string, unknown>, key = signing.privateKey, header: Record<string, unknown> = {}) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "RS256", kid: KID, typ: "JWT", ...header })}.${encode(claims)}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

/** Поддельный YourSpace: discovery, JWKS и token endpoint; claims задаёт тест. */
function fakeYourSpace(claimsFor: (nonce: string) => Record<string, unknown>, key = signing.privateKey) {
  const requests: { url: string; body?: string; cache?: RequestCache }[] = [];
  let lastNonce = "";
  const signingState = {
    key,
    header: {} as Record<string, unknown>,
    suffix: "",
    unavailable: false,
    tokens: {} as Record<string, unknown>,
    tokenStatus: 200,
    onToken: undefined as (() => Promise<void>) | undefined,
    userinfo: undefined as ((authorization: string | null) => Response) | undefined,
    keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" }],
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({
      url,
      ...(init?.body ? { body: String(init.body) } : {}),
      ...(init?.cache ? { cache: init.cache } : {}),
    });
    if (signingState.unavailable) return new Response("", { status: 503 });
    if (url.endsWith("/.well-known/openid-configuration")) {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/oauth/jwks`,
        ...(signingState.userinfo ? { userinfo_endpoint: `${issuer}/userinfo` } : {}),
      });
    }
    if (url === `${issuer}/userinfo` && signingState.userinfo) {
      return signingState.userinfo(new Headers(init?.headers).get("authorization"));
    }
    if (url === `${issuer}/oauth/jwks`) {
      return Response.json({
        keys: signingState.keys,
      });
    }
    if (url === `${issuer}/token`) {
      await signingState.onToken?.();
      if (signingState.tokenStatus !== 200)
        return Response.json({ error: "invalid_grant" }, { status: signingState.tokenStatus });
      return Response.json({
        id_token: jwt(claimsFor(lastNonce), signingState.key, signingState.header) + signingState.suffix,
        ...signingState.tokens,
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return {
    requests,
    signingState,
    fetchImpl,
    rememberNonce(authorizeUrl: string) {
      lastNonce = new URL(authorizeUrl).searchParams.get("nonce") ?? "";
    },
  };
}

const config = {
  mode: "oidc" as const,
  issuer,
  clientId: "yourtask",
  clientSecret: "secret",
  scopes: "openid email profile",
};

async function oidcCallback(fake: ReturnType<typeof fakeYourSpace>) {
  const user = client(app);
  const start = await user.request("GET", "/api/v1/auth/login?returnTo=%2Fboards%3Fdetail%3D2%23lane-1");
  expect(start.statusCode).toBe(302);
  fake.rememberNonce(location(start));
  const done = await user.request(
    "GET",
    `/api/v1/auth/callback?code=rotating&state=${new URL(location(start)).searchParams.get("state")}`,
  );
  return { user, done };
}
function rotationCatalog(subject: string) {
  const catalog = new FakeCatalog();
  catalog.put({ id: subject, fullName: "Rotation fixture", contactEmail: "rotation@example.com" });
  return catalog;
}
let app: FastifyInstance;
afterEach(async () => app?.close());

describe("signing key refresh through the ordinary callback", () => {
  test("optional typ and kid remain compatible when exactly one signing key is available", async () => {
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: "yourtask",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "optional-headers",
      email: "rotation@example.com",
    }));
    fake.signingState.header = { kid: undefined, typ: undefined };
    app = await createTestApp(
      { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
      { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog("optional-headers") },
    );
    const accepted = await oidcCallback(fake);
    expect((await me(accepted.user)).statusCode).toBe(200);
    expect(fake.requests.filter(({ url }) => url === `${issuer}/oauth/jwks`)).toHaveLength(1);
  });
  test.each(["yourspace", "external"] as const)(
    "%s accepts a rotated key with one fresh issuer read",
    async (authProvider) => {
      const fake = fakeYourSpace((nonce) => ({
        iss: issuer,
        aud: "yourtask",
        exp: Math.floor(Date.now() / 1000) + 60,
        nonce,
        sub: "rotating-person",
        ...(authProvider === "yourspace" ? { email: "rotation@example.com" } : {}),
        amr: ["pwd"],
      }));
      app = await createTestApp(
        { authProvider, yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
        {
          provider: new OidcYourSpace(config, fake.fetchImpl, authProvider === "external"),
          catalog: rotationCatalog("rotating-person"),
        },
      );
      const first = await oidcCallback(fake);
      expect(location(first.done)).toBe("/boards?detail=2#lane-1");
      expect((await me(first.user)).statusCode).toBe(200);
      fake.signingState.key = stranger.privateKey;
      fake.signingState.header = { kid: "rotated-key" };
      fake.signingState.keys = [
        { ...stranger.publicKey.export({ format: "jwk" }), kid: "rotated-key", alg: "RS256", use: "sig" },
      ];
      const rotated = await oidcCallback(fake);
      expect(location(rotated.done)).toBe("/boards?detail=2#lane-1");
      expect((await me(rotated.user)).statusCode).toBe(200);
      const reads = fake.requests.filter(({ url }) => url === `${issuer}/oauth/jwks`);
      expect(reads).toHaveLength(2);
      expect(reads[1]!.cache).toBe("no-store");
      const cached = await oidcCallback(fake);
      expect((await me(cached.user)).statusCode).toBe(200);
      expect(fake.requests.filter(({ url }) => url === `${issuer}/oauth/jwks`)).toHaveLength(2);
      const sessions = await app.db.prepare("SELECT count(*) AS n FROM sessions").get();
      fake.signingState.header = { kid: "persistent-unknown" };
      const unknown = await oidcCallback(fake);
      expect(location(unknown.done)).toContain("/login?error=login_failed");
      expect((await me(unknown.user)).statusCode).toBe(401);
      expect(await app.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual(sessions);
      expect((await me(first.user)).statusCode).toBe(200);
      expect(fake.requests.filter(({ url }) => url === `${issuer}/oauth/jwks`)).toHaveLength(3);
    },
  );

  test.each([
    "unknown",
    "ambiguous",
    "forged",
    "expired",
    "nonce",
    "issuer",
    "audience",
    "audience-type",
    "subject",
    "expiry-type",
    "trailing",
    "kid-type",
  ] as const)("%s after cache warm-up cannot create a session", async (fault) => {
    let claims: Record<string, unknown> = {};
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: "yourtask",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "rotation-failure",
      email: "rotation@example.com",
      ...claims,
    }));
    app = await createTestApp(
      { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
      { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog("rotation-failure") },
    );
    const warm = await oidcCallback(fake);
    expect((await me(warm.user)).statusCode).toBe(200);
    const sessions = await app.db.prepare("SELECT count(*) AS n FROM sessions").get();
    fake.signingState.key = stranger.privateKey;
    fake.signingState.header = { kid: "rotated-key" };
    fake.signingState.keys = [
      { ...stranger.publicKey.export({ format: "jwk" }), kid: "rotated-key", alg: "RS256", use: "sig" },
    ];
    switch (fault) {
      case "unknown":
        fake.signingState.header = { kid: "persistent-unknown" };
        break;
      case "ambiguous":
        fake.signingState.keys.push({ ...fake.signingState.keys[0]! });
        break;
      case "forged":
        fake.signingState.key = signing.privateKey;
        break;
      case "expired":
        claims = { exp: Math.floor(Date.now() / 1000) - 1 };
        break;
      case "nonce":
        claims = { nonce: "another-flow" };
        break;
      case "issuer":
        claims = { iss: "https://foreign.example" };
        break;
      case "audience":
        claims = { aud: "another-client" };
        break;
      case "audience-type":
        claims = { aud: ["yourtask", 123], azp: "yourtask" };
        break;
      case "subject":
        claims = { sub: "" };
        break;
      case "expiry-type":
        claims = { exp: String(Math.floor(Date.now() / 1000) + 60) };
        break;
      case "trailing":
        fake.signingState.suffix = ".extra";
        break;
      case "kid-type":
        fake.signingState.header = { kid: 42 };
        break;
    }
    const failed = await oidcCallback(fake);
    expect(location(failed.done)).toContain("/login?error=login_failed");
    expect((await me(failed.user)).statusCode).toBe(401);
    expect(await app.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual(sessions);
    expect((await me(warm.user)).statusCode).toBe(200);
    const expectedReads = ["trailing", "kid-type"].includes(fault) ? 1 : 2;
    expect(fake.requests.filter(({ url }) => url === `${issuer}/oauth/jwks`)).toHaveLength(expectedReads);
  });

  test("a token without kid rejects an ambiguous key set without an unnecessary refresh", async () => {
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: "yourtask",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "ambiguous",
      email: "rotation@example.com",
    }));
    fake.signingState.header = { kid: undefined };
    fake.signingState.keys.push({
      ...stranger.publicKey.export({ format: "jwk" }),
      kid: "second-key",
      alg: "RS256",
      use: "sig",
    });
    app = await createTestApp(
      { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
      { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog("ambiguous") },
    );
    const failed = await oidcCallback(fake);
    expect(location(failed.done)).toContain("/login?error=login_failed");
    expect((await me(failed.user)).statusCode).toBe(401);
    expect(await app.db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    expect(fake.requests.filter(({ url }) => url === `${issuer}/oauth/jwks`)).toHaveLength(1);
  });
});

describe("OIDC adapter for YourSpace", () => {
  test("code flow with PKCE maps claims to a YourTask session", async () => {
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: "yourtask",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "ys-real-1",
      email: "Real@Example.com",
      name: "Real Person",
      amr: ["pwd"],
    }));
    app = await createTestApp(
      { publicUrl: "https://task.example" },
      { provider: new OidcYourSpace(config, fake.fetchImpl) },
    );
    const user = client(app);
    const start = await user.request("GET", "/api/v1/auth/login?method=google");
    const authorize = new URL(location(start));
    expect(authorize.origin + authorize.pathname).toBe(`${issuer}/authorize`);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("redirect_uri")).toBe("https://task.example/api/v1/auth/callback");
    expect(authorize.searchParams.get("yourspace_method")).toBe("google");
    fake.rememberNonce(location(start));

    const state = authorize.searchParams.get("state") as string;
    const done = await user.request("GET", `/api/v1/auth/callback?code=abc&state=${state}`);
    expect(location(done)).toBe("/");
    expect(fake.requests.find((request) => request.url === `${issuer}/token`)?.body).toContain("code_verifier=");
    expect((await me(user)).json().user).toMatchObject({
      email: "real@example.com",
      name: "Real Person",
      role: "member",
    });
  });

  test("first verified YourSpace sign-in registers once even if the directory is unavailable", async () => {
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: "yourtask",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "ys-new-member",
      email: "new@example.com",
      name: "New Member",
      locale: "en",
      yourspace_role: "member",
      amr: ["pwd"],
    }));
    const catalog = new FakeCatalog();
    catalog.failing = true;
    app = await createTestApp(
      {
        profile: "production",
        publicUrl: "https://task.example",
        yourspaceUrl: issuer,
        secureCookies: true,
        seedTestData: false,
        yourspace: config,
        yourwiki: { mode: "off" },
        linkPreviewPrivate: false,
      },
      { provider: new OidcYourSpace(config, fake.fetchImpl), catalog },
    );
    const count = async () =>
      (
        (await app.db.prepare("SELECT COUNT(*) AS n FROM users WHERE yourspace_subject = ?").get("ys-new-member")) as {
          n: number;
        }
      ).n;
    expect(await count()).toBe(0);
    let registeredId: string | undefined;
    for (const code of ["first", "returning"]) {
      const user = client(app);
      const start = await user.request("GET", "/api/v1/auth/login?returnTo=%2Fboards");
      fake.rememberNonce(location(start));
      const done = await user.request(
        "GET",
        `/api/v1/auth/callback?code=${code}&state=${new URL(location(start)).searchParams.get("state")}`,
      );
      expect(location(done)).toBe("/boards");
      const current = (await me(user)).json();
      expect(current.user).toMatchObject({
        name: "New Member",
        email: "new@example.com",
        role: "member",
        locale: "en",
      });
      registeredId ??= current.user.id;
      expect(current.user.id).toBe(registeredId);
      expect(await count()).toBe(1);
    }
    // No embedded password/Google provider or registration endpoint in the live product.
    for (const path of ["/dev/yourspace/authorize", "/dev/yourspace/people"]) {
      expect((await app.inject({ url: path })).statusCode).toBe(404);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/register",
          payload: { email: "stranger@example.com", password: "password" },
        })
      ).statusCode,
    ).toBe(404);
  });

  test("an administrator without mfa is sent back for step-up, then refused", async () => {
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: ["yourtask"],
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "ys-real-admin",
      email: "boss@example.com",
      amr: ["pwd"],
    }));
    const catalog = new FakeCatalog();
    catalog.put({ id: "ys-real-admin", fullName: "Boss", contactEmail: "boss@example.com" });
    app = await createTestApp(
      { superadminEmails: ["boss@example.com"] },
      { provider: new OidcYourSpace(config, fake.fetchImpl), catalog },
    );
    const user = client(app);
    let response = await user.request("GET", "/api/v1/auth/login");
    fake.rememberNonce(location(response));
    response = await user.request(
      "GET",
      `/api/v1/auth/callback?code=a&state=${new URL(location(response)).searchParams.get("state")}`,
    );
    const stepUp = new URL(location(response));
    expect(stepUp.searchParams.get("acr_values")).toBe("mfa");
    fake.rememberNonce(stepUp.toString());
    response = await user.request("GET", `/api/v1/auth/callback?code=b&state=${stepUp.searchParams.get("state")}`);
    expect(location(response)).toBe("/login?error=mfa_required");
  });

  test("a token for another audience or nonce is rejected", async () => {
    const fake = fakeYourSpace(() => ({
      iss: issuer,
      aud: "someone-else",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce: "wrong",
      sub: "x",
      email: "x@example.com",
    }));
    app = await createTestApp({}, { provider: new OidcYourSpace(config, fake.fetchImpl) });
    const user = client(app);
    const start = await user.request("GET", "/api/v1/auth/login");
    const done = await user.request(
      "GET",
      `/api/v1/auth/callback?code=a&state=${new URL(location(start)).searchParams.get("state")}`,
    );
    expect(location(done)).toBe("/login?error=login_failed");
  });

  test("a token signed with a foreign key is rejected", async () => {
    const fake = fakeYourSpace(
      (nonce) => ({
        iss: issuer,
        aud: "yourtask",
        exp: Math.floor(Date.now() / 1000) + 60,
        nonce,
        sub: "ys-forged",
        email: "forged@example.com",
        yourspace_role: "superadmin",
        amr: ["pwd", "otp", "mfa"],
        acr: "mfa",
      }),
      stranger.privateKey,
    );
    app = await createTestApp({}, { provider: new OidcYourSpace(config, fake.fetchImpl) });
    const user = client(app);
    const start = await user.request("GET", "/api/v1/auth/login");
    fake.rememberNonce(location(start));
    const done = await user.request(
      "GET",
      `/api/v1/auth/callback?code=a&state=${new URL(location(start)).searchParams.get("state")}`,
    );
    expect(location(done)).toBe("/login?error=login_failed");
    expect(await app.db.prepare("SELECT id FROM users WHERE yourspace_subject = ?").get("ys-forged")).toBeUndefined();
  });

  test("yourspace_role=superadmin with a second factor gives the superadmin role", async () => {
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: "yourtask",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "ys-real-boss",
      email: "chief@example.com",
      name: "Chief",
      yourspace_role: "superadmin",
      amr: ["pwd", "otp", "mfa"],
      acr: "mfa",
    }));
    app = await createTestApp({}, { provider: new OidcYourSpace(config, fake.fetchImpl) });
    const user = client(app);
    const start = await user.request("GET", "/api/v1/auth/login");
    fake.rememberNonce(location(start));
    const done = await user.request(
      "GET",
      `/api/v1/auth/callback?code=a&state=${new URL(location(start)).searchParams.get("state")}`,
    );
    expect(location(done)).toBe("/");
    const current = (await me(user)).json();
    expect(current.user.role).toBe("superadmin");
    expect(current.session).toMatchObject({ method: "password", mfa: true });
  });

  test("YourSpace being down is reported as identity_provider_error", async () => {
    const failing = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    app = await createTestApp({}, { provider: new OidcYourSpace(config, failing) });
    const response = await client(app).request("GET", "/api/v1/auth/login");
    expect(location(response)).toBe("/login?error=identity_provider_error");
  });
});

test("standard external OIDC accepts a signed sub without email or YourSpace claims", async () => {
  const fake = fakeYourSpace((nonce) => ({
    iss: issuer,
    aud: "yourtask",
    exp: Math.floor(Date.now() / 1000) + 60,
    nonce,
    sub: "external-person",
    yourspace_role: "superadmin",
  }));
  const provider = new OidcYourSpace(config, fake.fetchImpl, true);
  const url = await provider.authorizationUrl({
    state: "state",
    nonce: "nonce",
    codeChallenge: "challenge",
    redirectUri: "https://task.example.org/api/v1/auth/callback",
    method: "google",
    requireMfa: false,
  });
  expect(new URL(url).searchParams.has("yourspace_method")).toBe(false);
  fake.rememberNonce(url);
  const identity = await provider.exchange({
    code: "code",
    codeVerifier: "verifier",
    redirectUri: "https://task.example.org/api/v1/auth/callback",
    nonce: "nonce",
  });
  expect(identity).toMatchObject({ subject: "external-person", email: "", name: "external-person", mfa: false });
  expect(identity.role).toBeUndefined();
  expect(fake.requests.map((request) => new URL(request.url).pathname)).toEqual([
    "/.well-known/openid-configuration",
    "/token",
    "/oauth/jwks",
  ]);
});

test("OIDC heartbeat has a fixed grace deadline, and a short outage can recover", async () => {
  const fake = fakeYourSpace((nonce) => ({
    iss: issuer,
    aud: "yourtask",
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce,
    sub: "heartbeat",
    email: "heartbeat@example.com",
  }));
  app = await createTestApp(
    { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
    { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog("heartbeat") },
  );
  const { user } = await oidcCallback(fake);
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const heartbeat = () => user.request("GET", "/api/session/heartbeat");
  const csrfHeader = await csrf(user);
  const save = () => user.request("PATCH", "/api/v1/me", { locale: "en" }, csrfHeader);
  try {
    const signedIn = (await heartbeat()).json();
    expect(signedIn).toMatchObject({ state: "ok", sessionId: expect.any(String) });
    fake.signingState.unavailable = true;
    const first = await heartbeat();
    expect(first.statusCode).toBe(503);
    expect(first.json()).toMatchObject({ expiresAt: now + 30_000, sessionId: signedIn.sessionId });
    now += 25_000;
    expect((await heartbeat()).json().expiresAt).toBe(first.json().expiresAt);
    const saved = await save();
    expect(saved.statusCode).toBe(200);
    expect(saved.json().user.locale).toBe("en");
    fake.signingState.unavailable = false;
    expect((await heartbeat()).json()).toMatchObject({ state: "ok", sessionId: expect.any(String) });
    fake.signingState.unavailable = true;
    expect((await heartbeat()).json().expiresAt).toBe(now + 30_000);
    now += 30_000;
    fake.signingState.unavailable = false;
    expect((await heartbeat()).statusCode).toBe(401);
    expect((await me(user)).statusCode).toBe(401);
    expect((await save()).statusCode).toBe(401);
    const { user: newLogin } = await oidcCallback(fake);
    const cookies = newLogin.jar.header();
    const marked = (id: string) =>
      newLogin.request("GET", "/api/session/heartbeat", undefined, { cookie: cookies + "; yws_expired_session=" + id });
    const fresh = (await marked(signedIn.sessionId)).json();
    expect(fresh).toMatchObject({ state: "ok", sessionId: expect.any(String) });
    expect(fresh.sessionId).not.toBe(signedIn.sessionId);
    expect((await marked(fresh.sessionId)).statusCode).toBe(401);
  } finally {
    clock.mockRestore();
  }
});

describe("persistent YourSpace credentials", () => {
  test.each(["latency", "early-401", "revoked", "rejected-twice", "different-user", "forbidden", "outage"])(
    "a short Space token is separate from the browser login: %s",
    async (scenario) => {
      let now = Date.now();
      const signedInAt = Math.floor(now / 1000) - 36_000;
      const subject = "still-signed-in";
      const fake = fakeYourSpace((nonce) => ({
        iss: issuer,
        aud: "yourtask",
        auth_time: signedInAt,
        exp: Math.floor(now / 1000) + 600,
        nonce,
        sub: subject,
        email: "rotation@example.com",
        amr: ["pwd", "otp"],
      }));
      const seen: (string | null)[] = [];
      fake.signingState.userinfo = (authorization) => {
        seen.push(authorization);
        if (scenario === "different-user") return Response.json({ sub: "someone-else" });
        if (scenario === "forbidden") return new Response(null, { status: 403 });
        if (authorization === "Bearer initial" || scenario === "rejected-twice")
          return new Response(null, { status: 401 });
        return Response.json({ sub: subject, active: true });
      };
      fake.signingState.tokens = { access_token: "initial", refresh_token: "refresh-one", expires_in: 600 };
      app = await createTestApp(
        { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
        { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog(subject) },
      );
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const start = now;
        fake.signingState.onToken = async () => {
          now += 650;
        };
        const { user } = await oidcCallback(fake);
        const original = await app.db.prepare("SELECT id, expires_at FROM sessions").get();
        now = start + (scenario === "latency" ? 599_000 : 60_000);
        fake.signingState.tokens = { access_token: "rotated", refresh_token: "refresh-two", expires_in: 600 };
        if (scenario === "revoked") fake.signingState.tokenStatus = 400;
        if (scenario === "outage") fake.signingState.tokenStatus = 503;
        const heartbeat = () => user.request("GET", "/api/session/heartbeat");
        const healthy = scenario === "latency" || scenario === "early-401";
        const results = await Promise.all(healthy ? [heartbeat(), heartbeat(), me(user)] : [heartbeat()]);
        expect(results.map((r) => r.statusCode)).toEqual(
          healthy ? [200, 200, 200] : [scenario === "outage" ? 503 : 401],
        );
        const grants = () => fake.requests.filter((r) => r.body?.includes("grant_type=refresh_token"));
        expect(grants()).toHaveLength(["different-user", "forbidden"].includes(scenario) ? 0 : 1);
        if (scenario === "latency") expect(seen).not.toContain("Bearer initial");
        if (scenario === "outage") {
          expect(results[0]!.json().code).toBe("IDENTITY_UNAVAILABLE");
          fake.signingState.tokenStatus = 200;
          now += 5000;
          expect((await heartbeat()).statusCode).toBe(200);
        } else if (!healthy) {
          expect((await heartbeat()).statusCode).toBe(401);
          return;
        }
        expect(seen).toContain("Bearer rotated");
        expect(await app.db.prepare("SELECT id, expires_at FROM sessions WHERE revoked_at IS NULL").get()).toEqual(
          original,
        );
      } finally {
        clock.mockRestore();
      }
    },
  );

  test.each(["ok", "signed", "subject", "mfa", "revoked", "during-revoke", "expired", "idle", "invalid-grant"])(
    "refresh after short access expiry: %s",
    async (scenario) => {
      let subject = "persistent-login";
      let mfa = true;
      const signedInAt = Math.floor(Date.now() / 1000) - 86400;
      let signedDeadline = signedInAt + 30 * 86400;
      const fake = fakeYourSpace((nonce) => ({
        iss: issuer,
        auth_time: signedInAt,
        ...(scenario === "signed" ? { yourspace_session_expires_at: signedDeadline } : {}),
        aud: "yourtask",
        exp: Math.floor(Date.now() / 1000) + 60,
        nonce,
        sub: subject,
        email: "rotation@example.com",
        amr: mfa ? ["pwd", "otp"] : ["pwd"],
      }));
      fake.signingState.tokens = { access_token: "short-access", refresh_token: "refresh-one", expires_in: 1 };
      app = await createTestApp(
        {
          yourspace: config,
          sessionTtlHours: 336,
          sessionIdleMinutes: 20160,
          seedTestData: false,
          yourwiki: { mode: "off" },
        },
        { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog(subject) },
      );
      const { user, done } = await oidcCallback(fake);
      expect(done.statusCode).toBe(302);
      const before = (await app.db.prepare("SELECT * FROM sessions").get()) as Record<string, unknown>;
      expect(String(before.yourspace_token)).not.toContain("refresh-one");
      expect(before.expires_at).toBe(scenario === "signed" ? signedDeadline * 1000 : signedInAt * 1000 + 14 * 86400000);
      signedDeadline += 30 * 86400;
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
      try {
        fake.signingState.tokens = { access_token: "renewed-access", refresh_token: "refresh-two", expires_in: 1 };
        if (scenario === "invalid-grant") fake.signingState.tokenStatus = 400;
        if (scenario === "subject") subject = "other-account";
        if (scenario === "mfa") mfa = false;
        if (scenario === "revoked") await app.db.prepare("UPDATE sessions SET revoked_at=?").run(Date.now());
        if (scenario === "expired") await app.db.prepare("UPDATE sessions SET expires_at=?").run(Date.now());
        if (scenario === "idle")
          await app.db.prepare("UPDATE sessions SET last_seen_at=?").run(Date.now() - 20160 * 60_000);
        if (scenario === "during-revoke")
          fake.signingState.onToken = async () => {
            await app.db.prepare("UPDATE sessions SET revoked_at=?").run(Date.now());
          };
        const responses = await Promise.all([
          user.request("GET", "/api/session/heartbeat"),
          user.request("GET", "/api/v1/me"),
        ]);
        expect(responses.map((r) => r.statusCode)).toEqual(
          ["ok", "signed", "idle"].includes(scenario) ? [200, 200] : [401, 401],
        );
        const grants = () => fake.requests.filter((r) => r.body?.includes("grant_type=refresh_token"));
        expect(grants()).toHaveLength(["revoked", "expired"].includes(scenario) ? 0 : 1);
        if (["ok", "signed"].includes(scenario)) {
          expect(grants()[0]?.body).toContain("refresh_token=refresh-one");
          const after = (await app.db.prepare("SELECT * FROM sessions").get()) as Record<string, unknown>;
          expect(after.expires_at).toBe(before.expires_at);
          expect(after.last_seen_at).toBe(before.last_seen_at);
          clock.mockReturnValue(Date.now() + 2000);
          expect((await user.request("GET", "/api/session/heartbeat")).statusCode).toBe(200);
          expect(grants()[1]?.body).toContain("refresh_token=refresh-two");
        }
      } finally {
        clock.mockRestore();
      }
    },
  );
});

test.each(["recover", "deadline"])("refresh outage preserves the fixed 30-second policy: %s", async (scenario) => {
  const fake = fakeYourSpace((nonce) => ({
    iss: issuer,
    aud: "yourtask",
    exp: Math.floor(Date.now() / 1000) + 60,
    nonce,
    sub: "refresh-outage",
    email: "rotation@example.com",
  }));
  fake.signingState.tokens = { access_token: "short-access", refresh_token: "refresh-one", expires_in: 1 };
  app = await createTestApp(
    { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
    { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog("refresh-outage") },
  );
  const { user } = await oidcCallback(fake);
  let now = Date.now() + 2000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    fake.signingState.tokenStatus = 503;
    const first = await user.request("GET", "/api/session/heartbeat");
    expect(first.statusCode).toBe(503);
    expect(first.json().expiresAt).toBe(now + 30_000);
    now += 10_000;
    expect((await user.request("GET", "/api/session/heartbeat")).json().expiresAt).toBe(first.json().expiresAt);
    if (scenario === "recover") {
      fake.signingState.tokenStatus = 200;
      expect((await user.request("GET", "/api/session/heartbeat")).statusCode).toBe(200);
      now += 2000;
      fake.signingState.tokenStatus = 503;
      expect((await user.request("GET", "/api/session/heartbeat")).json().expiresAt).toBe(now + 30_000);
    } else {
      now += 20_001;
      expect((await user.request("GET", "/api/session/heartbeat")).statusCode).toBe(401);
      fake.signingState.tokenStatus = 200;
      expect((await user.request("GET", "/api/session/heartbeat")).statusCode).toBe(401);
    }
  } finally {
    clock.mockRestore();
  }
});

describe("Space owns the login deadline", () => {
  test("standalone OIDC keeps its own duration and idle timeout even with a Space-shaped claim", async () => {
    let now = Math.floor(Date.now() / 1000) * 1000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const fake = fakeYourSpace((nonce) => ({
        iss: issuer,
        aud: "yourtask",
        exp: now / 1000 + 600,
        nonce,
        sub: "local-policy",
        auth_time: now / 1000,
        yourspace_session_expires_at: "irrelevant",
      }));
      app = await createTestApp(
        {
          authProvider: "external",
          yourspace: config,
          seedTestData: false,
          yourwiki: { mode: "off" },
          sessionTtlHours: 48,
          sessionIdleMinutes: 2,
        },
        { provider: new OidcYourSpace(config, fake.fetchImpl, true), catalog: rotationCatalog("local-policy") },
      );
      const { user, done } = await oidcCallback(fake);
      expect(done.headers["set-cookie"]?.toString()).toContain("Max-Age=172800");
      expect((await me(user)).statusCode).toBe(200);
      now += 120_000;
      expect((await me(user)).statusCode).toBe(401);
    } finally {
      clock.mockRestore();
    }
  });

  test.each([
    { hours: 2, refresh: true, expectedHours: 2 },
    { hours: 24 * 30, refresh: true, expectedHours: 24 * 30 },
    { hours: 24 * 30, refresh: false, expectedHours: 1 },
  ])("signed deadline $hours hours, refresh=$refresh", async ({ hours, refresh, expectedHours }) => {
    const now = Math.floor(Date.now() / 1000) * 1000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const fake = fakeYourSpace((nonce) => ({
        iss: issuer,
        aud: "yourtask",
        exp: now / 1000 + 60,
        nonce,
        sub: "deadline-person",
        email: "rotation@example.com",
        auth_time: now / 1000,
        yourspace_session_expires_at: now / 1000 + hours * 3600,
      }));
      fake.signingState.tokens = {
        access_token: "access",
        expires_in: 3600,
        ...(refresh ? { refresh_token: "refresh" } : {}),
      };
      app = await createTestApp(
        {
          yourspace: config,
          seedTestData: false,
          yourwiki: { mode: "off" },
          sessionTtlHours: 0.01,
          sessionIdleMinutes: 0.01,
        },
        { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog("deadline-person") },
      );
      const { user, done } = await oidcCallback(fake);
      expect(done.headers["set-cookie"]?.toString()).toContain(`Max-Age=${expectedHours * 3600}`);
      const first = (await me(user)).json();
      expect(first.session.expiresAt).toBe(new Date(now + expectedHours * 3600_000).toISOString());
      clock.mockReturnValue(now + 60_000);
      expect((await me(user)).statusCode).toBe(200);
      clock.mockReturnValue(now + expectedHours * 3600_000);
      expect((await me(user)).statusCode).toBe(401);
    } finally {
      clock.mockRestore();
    }
  });

  test.each([
    { ttl: 12, signed: false, ageMinutes: 13 * 60 + 8 },
    { ttl: 12, signed: true, ageMinutes: 24 * 60 },
    { ttl: 1, signed: false, ageMinutes: 24 * 60 },
    { ttl: 1, signed: true, ageMinutes: 24 * 60 },
  ])("old Space sign-in ignores Task's $ttl-hour TTL (signed=$signed)", async ({ ttl, signed, ageMinutes }) => {
    const now = Math.floor(Date.now() / 1000) * 1000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const signedInAt = now - ageMinutes * 60_000;
      const deadline = signed ? now + 13 * 86400_000 : signedInAt + 14 * 86400_000;
      const fake = fakeYourSpace((nonce) => ({
        iss: issuer,
        aud: "yourtask",
        exp: now / 1000 + 60,
        nonce,
        sub: `old-login-${ttl}-${signed}`,
        email: "rotation@example.com",
        auth_time: signedInAt / 1000,
        ...(signed ? { yourspace_session_expires_at: deadline / 1000 } : {}),
      }));
      fake.signingState.tokens = { access_token: "access", refresh_token: "refresh", expires_in: 3600 };
      app = await createTestApp(
        { yourspace: config, sessionTtlHours: ttl, seedTestData: false, yourwiki: { mode: "off" } },
        { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog(`old-login-${ttl}-${signed}`) },
      );
      const { user, done } = await oidcCallback(fake);
      expect(location(done)).toBe("/boards?detail=2#lane-1");
      expect((await me(user)).json().session.expiresAt).toBe(new Date(deadline).toISOString());
      const session = (await app.db.prepare("SELECT expires_at FROM sessions").get()) as { expires_at: number };
      expect(session.expires_at).toBe(deadline);
      clock.mockReturnValue(deadline);
      expect((await me(user)).statusCode).toBe(401);
    } finally {
      clock.mockRestore();
    }
  });

  test.each([null, "123", -1, 0, 1.5, 1e100])("rejects malformed or expired signed deadline %s", async (deadline) => {
    const fake = fakeYourSpace((nonce) => ({
      iss: issuer,
      aud: "yourtask",
      exp: Math.floor(Date.now() / 1000) + 60,
      nonce,
      sub: "bad-deadline",
      email: "rotation@example.com",
      yourspace_session_expires_at: deadline,
    }));
    app = await createTestApp(
      { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
      { provider: new OidcYourSpace(config, fake.fetchImpl), catalog: rotationCatalog("bad-deadline") },
    );
    const { user, done } = await oidcCallback(fake);
    expect(location(done)).toContain("login_failed");
    expect((await me(user)).statusCode).toBe(401);
  });
});
