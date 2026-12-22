import { generateKeyPairSync, sign } from "node:crypto";
import { expect, test, vi } from "vitest";
import { OidcYourSpace } from "../src/auth/oidc-provider.js";
import { client, createTestApp, csrf, FakeCatalog, location, me } from "./helpers.js";

test.each(["member", "admin", undefined])(
  "signed role %s removes stale privileges during a catalog outage",
  async (currentRole) => {
    const issuer = "https://id.yourspace.example";
    const config = {
      mode: "oidc" as const,
      issuer,
      clientId: "yourtask",
      clientSecret: "secret",
      scopes: "openid email profile",
    };
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let nonce = "";
    let role: string | undefined = "superadmin";
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration"))
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        });
      if (url === `${issuer}/jwks`)
        return Response.json({
          keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" }],
        });
      if (url === `${issuer}/token`) {
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const body = `${encode({ alg: "RS256", kid: "test" })}.${encode({ iss: issuer, aud: "yourtask", exp: Math.floor(Date.now() / 1000) + 60, nonce, sub: "demoted", email: "demoted@example.com", yourspace_role: role, amr: ["pwd", "otp", "mfa"], acr: "mfa" })}`;
        return Response.json({
          id_token: `${body}.${sign("RSA-SHA256", Buffer.from(body), keys.privateKey).toString("base64url")}`,
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const catalog = new FakeCatalog();
    catalog.put({ id: "demoted", contactEmail: "demoted@example.com", role: "superadmin" });
    const app = await createTestApp(
      { yourspace: config, seedTestData: false, yourwiki: { mode: "off" } },
      { provider: new OidcYourSpace(config, fetchImpl), catalog },
    );
    async function login() {
      const user = client(app);
      const start = await user.request("GET", "/api/v1/auth/login");
      expect(start.statusCode).toBe(302);
      const authorize = new URL(location(start));
      nonce = authorize.searchParams.get("nonce")!;
      const callback = await user.request(
        "GET",
        `/api/v1/auth/callback?code=fixture&state=${authorize.searchParams.get("state")}`,
      );
      expect(location(callback)).toBe("/");
      return user;
    }
    try {
      const oldSession = await login();
      expect((await me(oldSession)).json().user.role).toBe("superadmin");
      expect((await oldSession.request("GET", "/api/v1/admin/operations")).statusCode).toBe(200);
      expect((await oldSession.request("GET", "/api/v1/admin/backup")).statusCode).toBe(200);
      const previous = (await me(oldSession)).json();
      const refresh = vi.spyOn(catalog, "profile");
      role = currentRole;
      catalog.failing = true;
      const newSession = await login();
      expect(refresh).toHaveBeenCalledWith("demoted");
      await expect(refresh.mock.results[0]!.value).rejects.toThrow("YourSpace is down");
      const current = (await me(newSession)).json();
      expect(current.user.id).toBe(previous.user.id);
      expect(current.session.id).not.toBe(previous.session.id);
      for (const browser of [newSession, oldSession]) {
        expect((await me(browser)).json()).toMatchObject({ user: { role: "member" }, session: { mfa: true } });
        for (const path of ["/api/v1/admin/operations", "/api/v1/admin/backup"]) {
          expect((await browser.request("GET", path)).statusCode).toBe(403);
        }
        const revoke = await browser.request(
          "POST",
          "/api/v1/admin/users/fixture-user/sessions/revoke",
          undefined,
          await csrf(browser),
        );
        expect(revoke.statusCode).toBe(403);
        expect(revoke.json().code).toBe("forbidden");
      }
    } finally {
      await app.close();
    }
  },
);
