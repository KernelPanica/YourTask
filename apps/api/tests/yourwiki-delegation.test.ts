import { IdentityProviderError } from "../src/auth/provider.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { OidcYourSpace } from "../src/auth/oidc-provider.js";
import { SignInAgainError, WikiSecondFactorError, YourWikiApi } from "../src/integrations/yourwiki.js";
import { loadConfig } from "../src/config.js";

const issuer = "https://space.example";
const config = { mode: "oidc" as const, issuer, clientId: "yourtask", clientSecret: "secret", scopes: "openid" };
const tokenResponse = {
  access_token: "delegated-wiki-token",
  issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
  token_type: "Bearer",
  expires_in: 60,
  scope: "wiki:documents",
};
function space(overrides: Record<string, unknown> = {}, endpoint = `${issuer}/oauth/token`, status = 200) {
  const fetcher = vi.fn(async (_input: unknown, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json({ ...tokenResponse, ...overrides }, { status })
      : Response.json({
          issuer,
          token_endpoint: endpoint,
          authorization_endpoint: `${issuer}/oauth/authorize`,
          jwks_uri: `${issuer}/oauth/jwks`,
        }),
  );
  return { fetcher, provider: new OidcYourSpace(config, fetcher as typeof fetch) };
}
afterEach(() => vi.unstubAllGlobals());

describe("Wiki token exchange", () => {
  test("uses the session token, fixed audience and scope, and Basic client auth for every operation", async () => {
    const { provider, fetcher } = space();
    await provider.wikiAccessToken("alice-session");
    await provider.wikiAccessToken("bob-session");
    const posts = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(2);
    for (const [index, [url, init]] of posts.entries()) {
      expect(url).toBe(`${issuer}/oauth/token`);
      expect(init).toMatchObject({ redirect: "error", cache: "no-store" });
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Basic ${Buffer.from("yourtask:secret").toString("base64")}`,
      );
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
        subject_token: index === 0 ? "alice-session" : "bob-session",
        audience: "yourwiki",
        scope: "wiki:documents",
      });
    }
  });
  test.each([
    { access_token: "" },
    { access_token: "bad\ntoken" },
    { token_type: "MAC" },
    { issued_token_type: "id_token" },
    { scope: "admin" },
    { expires_in: 61 },
    { expires_in: 0 },
    { expires_in: 0.5 },
    { expires_in: "60" },
  ])("rejects malformed or overprivileged response %j", async (invalid) => {
    await expect(space(invalid).provider.wikiAccessToken("session")).rejects.toMatchObject({ rejected: false });
  });
  test("rejects a token endpoint on another origin before sending a session token", async () => {
    const { provider, fetcher } = space({}, "https://other.example/oauth/token");
    await expect(provider.wikiAccessToken("session")).rejects.toThrow(/trusted issuer/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  test("denies missing session tokens, provider failures and rejected exchanges", async () => {
    const { provider, fetcher } = space();
    await expect(provider.wikiAccessToken("")).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(space({}, undefined, 401).provider.wikiAccessToken("session")).rejects.toThrow();
    fetcher.mockRejectedValueOnce(new Error("network down"));
    await expect(provider.wikiAccessToken("session")).rejects.toThrow();
  });
});

test("Wiki calls use a new delegated token and internal API origin, retaining public link ownership", async () => {
  const fetcher = vi.fn(async () => Response.json({ id: "doc", state: "available" }));
  vi.stubGlobal("fetch", fetcher);
  const exchange = vi.fn(async (token: string) => `delegated-${token}`);
  const wiki = new YourWikiApi("https://wiki.example", 3000, {
    apiUrl: "http://127.0.0.1:8080",
    accessToken: exchange,
  });
  expect(wiki.owns("https://wiki.example/documents/doc")).toBe(true);
  expect(wiki.owns("http://127.0.0.1:8080/documents/doc")).toBe(false);
  await wiki.document("doc", { token: "alice", subject: "a" });
  await wiki.resolve("https://wiki.example/documents/doc", { token: "bob", subject: "b" });
  await wiki.document("doc", { token: "alice", subject: "a" });
  expect(exchange.mock.calls.map(([token]) => token)).toEqual(["alice", "bob", "alice"]);
  expect(fetcher.mock.calls[0]).toEqual([
    "http://127.0.0.1:8080/api/internal/integrations/documents/doc",
    expect.objectContaining({
      redirect: "error",
      cache: "no-store",
      headers: expect.objectContaining({ authorization: "Bearer delegated-alice" }),
    }),
  ]);
  exchange.mockRejectedValueOnce(new IdentityProviderError("denied", true));
  await expect(wiki.document("doc", { token: "alice", subject: "a" })).rejects.toThrow(SignInAgainError);
  await expect(wiki.document("doc", { token: null, subject: "a" })).rejects.toThrow(SignInAgainError);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("config separates stable public Wiki URL and internal API URL with OIDC client yourtask", () => {
  const env = {
    NODE_ENV: "test",
    YOURTASK_YOURSPACE_MODE: "oidc",
    YOURTASK_YOURSPACE_ISSUER: issuer,
    YOURTASK_YOURSPACE_CLIENT_ID: "yourtask",
    YOURTASK_YOURSPACE_CLIENT_SECRET: "secret",
    YOURTASK_YOURWIKI_MODE: "api",
    YOURTASK_YOURWIKI_URL: "https://wiki.example",
    YOURTASK_YOURWIKI_API_URL: "http://127.0.0.1:8080",
  };
  expect(loadConfig(env).yourwiki).toEqual({
    mode: "api",
    url: "https://wiki.example",
    apiUrl: "http://127.0.0.1:8080",
  });
  expect(() => loadConfig({ ...env, YOURTASK_YOURSPACE_CLIENT_ID: "other" })).toThrow(/yourtask/);
  expect(() => loadConfig({ ...env, YOURTASK_YOURWIKI_API_URL: "http://internal.example" })).toThrow(/HTTPS/);
  expect(() => loadConfig({ ...env, YOURTASK_YOURWIKI_API_URL: "https://user:pass@wiki.example" })).toThrow(/password/);
});

test("a specific Wiki MFA requirement is distinguishable from unavailable search", async () => {
  const send = vi.fn(
    async () =>
      new Response(null, {
        status: 401,
        headers: { "www-authenticate": 'Bearer error="insufficient_user_authentication", acr_values="mfa"' },
      }),
  );
  vi.stubGlobal("fetch", send);
  const wiki = new YourWikiApi("https://wiki.example", 3000, { accessToken: async () => "delegated" });
  await expect(wiki.search("document", { token: "ordinary", subject: "a" })).rejects.toBeInstanceOf(
    WikiSecondFactorError,
  );
  expect(send).toHaveBeenCalledTimes(1);
});

test("Wiki rejections never retry with the ordinary session token", async () => {
  const fetcher = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const wiki = new YourWikiApi("https://wiki.example", 3000, { accessToken: async () => "delegated" });
  await expect(wiki.document("doc", { token: "ordinary", subject: "a" })).rejects.toMatchObject({
    status: 502,
    code: "integration_unavailable",
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const unconfigured = new YourWikiApi("https://wiki.example");
  await expect(unconfigured.document("doc", { token: "ordinary", subject: "a" })).rejects.toMatchObject({
    status: 502,
    code: "integration_unavailable",
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test.each([new Error("network down"), new IdentityProviderError("provider unavailable", false)])(
  "delegation outage never asks a valid session to sign in again: %s",
  async (failure) => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const wiki = new YourWikiApi("https://wiki.example", 3000, {
      accessToken: async () => {
        throw failure;
      },
    });
    await expect(wiki.document("doc", { token: "valid-session", subject: "a" })).rejects.toMatchObject({
      status: 502,
      code: "integration_unavailable",
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  ["invalid_grant", 400, true],
  ["invalid_token", 401, true],
  ["invalid_client", 401, false],
  ["invalid_request", 400, false],
  ["server_error", 503, false],
] as const)("Wiki exchange error %s is classified without a false session expiry", async (error, status, rejected) => {
  await expect(space({ error }, undefined, status).provider.wikiAccessToken("session")).rejects.toMatchObject({
    rejected,
  });
});
