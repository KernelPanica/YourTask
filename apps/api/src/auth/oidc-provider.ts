import { readSpaceSessionDeadline, spaceSessionClaim } from "@yourworkspace/service/session-deadline";
import { sessionActivityHeaders } from "@yourworkspace/client/session-heartbeat";
import { createPublicKey, verify, type JsonWebKeyInput } from "node:crypto";
import { isLocale } from "@yourtask/contracts";
import type { YourSpaceConfig } from "../config.js";
import { withSigningKeyRefresh } from "@yourworkspace/service/signing-keys";
import {
  externalSubjectStatus,
  identityCheckIsFresh,
  yourSpaceSubjectStatus,
} from "@yourworkspace/service/identity-freshness";
import {
  IdentityProviderError,
  type AuthorizationRequest,
  type CodeExchange,
  type Identity,
  type IdentityProvider,
} from "./provider.js";

/**
 * Вход аккаунтом YourSpace по OpenID Connect (docs/adr/0003). Протокол — `docs/connect-a-product.md`
 * в репозитории YourSpace:
 * - `yourspace_method=google` сразу ведёт на вход через Google;
 * - `acr_values=mfa` требует вторую проверку; она подтверждается `acr=mfa` или `amr` с `mfa`/`otp`;
 * - `amr` содержит `pwd` или `google` — чем человек вошёл;
 * - `yourspace_role` — общая роль (superadmin, admin, member).
 *
 * Подпись id_token (RS256) проверяется ключами из `jwks_uri`; кроме неё — iss, aud, exp и nonce.
 */
type OidcConfig = Extract<YourSpaceConfig, { mode: "oidc" }>;

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

type Jwk = JsonWebKeyInput["key"] & { kid?: string; alg?: string; use?: string; kty?: string };

const MFA_AMR = new Set(["mfa", "otp", "hwk", "swk", "totp"]);
const FEDERATED_AMR = new Set(["google", "fed"]);
const oidcRequest = () => ({ redirect: "error" as const, signal: AbortSignal.timeout(10_000) });

function safeEndpoint(address: string, issuer: string): boolean {
  try {
    const url = new URL(address);
    const identity = new URL(issuer);
    if (url.username || url.password || url.hash) return false;
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        url.origin === identity.origin &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    );
  } catch {
    return false;
  }
}

function decodePart(part: string | undefined): Record<string, unknown> {
  if (!part) throw new IdentityProviderError("id_token is malformed", true);
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new IdentityProviderError("id_token is malformed", true);
    return value as Record<string, unknown>;
  } catch {
    throw new IdentityProviderError("id_token is malformed", true);
  }
}

export class OidcYourSpace implements IdentityProvider {
  readonly kind = "oidc" as const;
  private discovery: Promise<Discovery> | undefined;
  private keys: { fetchedAt: number; keys: Jwk[] } | undefined;

  constructor(
    private readonly config: OidcConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly external = false,
  ) {}

  private async metadata(): Promise<Discovery> {
    this.discovery ??= (async () => {
      const response = await this.fetchImpl(
        `${this.config.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`,
        oidcRequest(),
      );
      if (!response.ok) throw new IdentityProviderError(`Discovery failed with ${response.status}`, false);
      const body = (await response.json()) as Partial<Discovery>;
      if (
        !body.authorization_endpoint ||
        !body.token_endpoint ||
        !body.jwks_uri ||
        body.issuer !== this.config.issuer ||
        ![body.authorization_endpoint, body.token_endpoint, body.jwks_uri].every(
          (address) => typeof address === "string" && safeEndpoint(address, this.config.issuer),
        )
      ) {
        throw new IdentityProviderError("Discovery document is invalid", false);
      }
      return body as Discovery;
    })().catch((error: unknown) => {
      this.discovery = undefined;
      throw error instanceof IdentityProviderError ? error : new IdentityProviderError(String(error), false);
    });
    return this.discovery;
  }

  private async signingKeys(forceRefresh: boolean): Promise<Jwk[]> {
    // Ключи кэшируем на 5 минут; незнакомый kid — повод перечитать (ротация ключа).
    if (!forceRefresh && this.keys && Date.now() - this.keys.fetchedAt < 300_000) return this.keys.keys;
    const { jwks_uri } = await this.metadata();
    let response: Response;
    try {
      response = await this.fetchImpl(jwks_uri, { ...oidcRequest(), cache: forceRefresh ? "no-store" : "default" });
    } catch (error) {
      throw new IdentityProviderError(`JWKS request failed: ${String(error)}`, false);
    }
    if (!response.ok) throw new IdentityProviderError(`JWKS returned ${response.status}`, false);
    const body = (await response.json()) as { keys?: Jwk[] };
    this.keys = { fetchedAt: Date.now(), keys: Array.isArray(body.keys) ? body.keys : [] };
    return this.keys.keys;
  }

  private async verifySignature(token: string) {
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))
      throw new IdentityProviderError("id_token is malformed", true);
    const [encodedHeader, encodedPayload, encodedSignature] = token.split(".");
    const header = decodePart(encodedHeader);
    if (header.alg !== "RS256" || !encodedSignature) throw new IdentityProviderError("id_token must be RS256", true);
    if (header.kid !== undefined && typeof header.kid !== "string")
      throw new IdentityProviderError("id_token key id is invalid", true);
    const jwk = await withSigningKeyRefresh(
      header.kid,
      (fresh) => this.signingKeys(fresh),
      (key) =>
        Boolean(
          key &&
            typeof key === "object" &&
            key.kty === "RSA" &&
            (!key.use || key.use === "sig") &&
            (!key.alg || key.alg === "RS256") &&
            (header.kid === undefined || key.kid === header.kid),
        ),
    );
    if (!jwk) throw new IdentityProviderError("No YourSpace key for this id_token", true);
    let valid = false;
    try {
      valid = verify(
        "RSA-SHA256",
        Buffer.from(`${encodedHeader}.${encodedPayload}`),
        createPublicKey({ key: jwk, format: "jwk" }),
        Buffer.from(encodedSignature, "base64url"),
      );
    } catch {
      /* Invalid key material or signature cannot authenticate a user. */
    }
    if (!valid) throw new IdentityProviderError("id_token signature is invalid", true);
  }

  /** Short-lived Wiki delegation; never store or share the exchanged token. */
  async wikiAccessToken(subjectToken: string): Promise<string> {
    if (!subjectToken) throw new IdentityProviderError("Wiki delegation requires a session token", true);
    if (this.config.clientId !== "yourtask")
      throw new IdentityProviderError("Wiki delegation requires the yourtask client", false);
    const { token_endpoint } = await this.metadata();
    if (new URL(token_endpoint).origin !== new URL(this.config.issuer).origin) {
      throw new IdentityProviderError("Wiki token endpoint must belong to the trusted issuer", false);
    }
    try {
      const response = await this.fetchImpl(token_endpoint, {
        ...oidcRequest(),
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          Authorization: `Basic ${Buffer.from(
            `${encodeURIComponent(this.config.clientId)}:${encodeURIComponent(this.config.clientSecret)}`,
          ).toString("base64")}`,
        },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
          subject_token: subjectToken,
          audience: "yourwiki",
          scope: "wiki:documents",
        }),
      });
      if (!response.ok) {
        const details = (await response.json().catch(() => null)) as { error?: unknown } | null;
        const rejected =
          response.status < 500 && (details?.error === "invalid_grant" || details?.error === "invalid_token");
        throw new IdentityProviderError("Wiki token exchange was rejected", rejected);
      }
      const token = (await response.json()) as Record<string, unknown>;
      if (
        typeof token.access_token !== "string" ||
        !token.access_token.trim() ||
        /\s/.test(token.access_token) ||
        token.issued_token_type !== "urn:ietf:params:oauth:token-type:access_token" ||
        token.token_type !== "Bearer" ||
        token.scope !== "wiki:documents" ||
        !Number.isInteger(token.expires_in) ||
        (token.expires_in as number) <= 0 ||
        (token.expires_in as number) > 60
      )
        throw new IdentityProviderError("Wiki token exchange response is invalid", false);
      return token.access_token;
    } catch (error) {
      if (error instanceof IdentityProviderError) throw error;
      throw new IdentityProviderError("Wiki token exchange failed", false);
    }
  }

  async authorizationUrl(request: AuthorizationRequest): Promise<string> {
    const { authorization_endpoint } = await this.metadata();
    const url = new URL(authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.config.clientId,
      redirect_uri: request.redirectUri,
      scope: this.config.scopes,
      state: request.state,
      nonce: request.nonce,
      code_challenge: request.codeChallenge,
      code_challenge_method: "S256",
    }).toString();
    if (!this.external && request.method === "google") url.searchParams.set("yourspace_method", "google");
    if (request.requireMfa) {
      url.searchParams.set("acr_values", "mfa");
      url.searchParams.set("prompt", "login");
    }
    return url.toString();
  }

  async checkAvailability(
    accessToken: string | null,
    subject?: string,
    active = false,
  ): Promise<boolean | "token-rejected"> {
    const userinfo = (await this.metadata()).userinfo_endpoint;
    const issuer = this.config.issuer.replace(/\/+$/, "");
    const hasUserinfo = userinfo && safeEndpoint(userinfo, this.config.issuer);
    const response = await this.fetchImpl(hasUserinfo ? userinfo : `${issuer}/.well-known/openid-configuration`, {
      redirect: "error",
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
      headers: {
        "cache-control": "no-cache",
        ...(hasUserinfo && accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...(active && !this.external && hasUserinfo && accessToken ? sessionActivityHeaders : {}),
      },
    });
    if (hasUserinfo && response.status === 401 && accessToken && !this.external) return "token-rejected";
    if (hasUserinfo && (response.status === 401 || response.status === 403)) return accessToken === null;
    if (!response.ok) throw new IdentityProviderError("The issuer is unavailable", false);
    if (hasUserinfo && accessToken && subject) {
      const info = (await response.json()) as Record<string, unknown> | null;
      if (!info || typeof info.sub !== "string") throw new IdentityProviderError("UserInfo is unavailable", false);
      return info.sub === subject && info.active !== false && info.yourspace_status !== "left";
    }
    return true;
  }

  async userinfoAdmin(token: string, subject: string) {
    const startedAt = Date.now();
    const endpoint = (await this.metadata()).userinfo_endpoint;
    if (!endpoint || !safeEndpoint(endpoint, this.config.issuer))
      throw new IdentityProviderError("Issuer has no usable UserInfo endpoint", false);
    try {
      const response = await this.fetchImpl(endpoint, {
        ...oidcRequest(),
        cache: "no-store",
        headers: { authorization: `Bearer ${token}`, "cache-control": "no-cache" },
      });
      if (response.status === 401 || response.status === 403)
        throw new IdentityProviderError("Issuer rejected the active credentials", true);
      if (!response.ok) throw new IdentityProviderError("UserInfo is unavailable", false);
      const info = (await response.json()) as Record<string, unknown> | null;
      if (!identityCheckIsFresh(startedAt) || !info || typeof info.sub !== "string")
        throw new IdentityProviderError("Unusable UserInfo response", false);
      if (info.sub !== subject || info.active === false || info.yourspace_status === "left")
        throw new IdentityProviderError("Account is inactive or mismatched", true);
      return typeof info.admin === "boolean" ? info.admin : undefined;
    } catch (error) {
      if (error instanceof IdentityProviderError) throw error;
      throw new IdentityProviderError("UserInfo is unavailable", false);
    }
  }

  externalStatus(subject: string) {
    const { statusUrl, clientId, clientSecret } = this.config;
    return statusUrl ? externalSubjectStatus(this.fetchImpl, statusUrl, clientId, clientSecret, subject) : undefined;
  }

  directoryStatus(subject: string) {
    return yourSpaceSubjectStatus(
      this.fetchImpl,
      this.config.issuer,
      this.config.clientId,
      this.config.clientSecret,
      subject,
    );
  }

  async exchange({ code, codeVerifier, redirectUri, nonce }: CodeExchange): Promise<Identity> {
    const { token_endpoint } = await this.metadata();
    const requestedAt = Date.now();
    let response: Response;
    try {
      response = await this.fetchImpl(token_endpoint, {
        ...oidcRequest(),
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(
            `${encodeURIComponent(this.config.clientId)}:${encodeURIComponent(this.config.clientSecret)}`,
          ).toString("base64")}`,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      });
    } catch (error) {
      throw new IdentityProviderError(`Token request failed: ${String(error)}`, false);
    }
    if (response.status >= 500) throw new IdentityProviderError(`Token endpoint returned ${response.status}`, false);
    if (!response.ok) throw new IdentityProviderError("Authorization code was rejected", true);

    return this.tokenIdentity(await response.json(), nonce, requestedAt);
  }

  async refresh(refreshToken: string, nonce: string, subject: string, requireMfa: boolean): Promise<Identity> {
    if (this.external) throw new IdentityProviderError("External refresh is disabled", true);
    const { token_endpoint } = await this.metadata();
    const requestedAt = Date.now();
    let response: Response;
    try {
      response = await this.fetchImpl(token_endpoint, {
        ...oidcRequest(),
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(`${encodeURIComponent(this.config.clientId)}:${encodeURIComponent(this.config.clientSecret)}`).toString("base64")}`,
        },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      });
    } catch {
      throw new IdentityProviderError("Refresh endpoint unavailable", false);
    }
    if (!response.ok) throw new IdentityProviderError("Refresh rejected", response.status < 500);
    const tokens = (await response.json()) as Record<string, unknown>;
    if (
      typeof tokens.access_token !== "string" ||
      !tokens.access_token.trim() ||
      typeof tokens.expires_in !== "number" ||
      !Number.isFinite(tokens.expires_in) ||
      tokens.expires_in <= 0
    )
      throw new IdentityProviderError("Refresh credentials are invalid", true);
    const identity = await this.tokenIdentity(tokens, nonce, requestedAt, true);
    if (identity.subject !== subject || (requireMfa && !identity.mfa) || !identity.accessToken)
      throw new IdentityProviderError("Refresh identity mismatch", true);
    return identity;
  }

  private async tokenIdentity(
    value: unknown,
    nonce: string,
    requestedAt: number,
    refreshing = false,
  ): Promise<Identity> {
    const tokens = value as {
      id_token?: unknown;
      access_token?: unknown;
      expires_in?: unknown;
      refresh_token?: unknown;
    };
    if (typeof tokens.id_token !== "string") throw new IdentityProviderError("id_token is missing", true);
    await this.verifySignature(tokens.id_token);
    const claims = decodePart(tokens.id_token.split(".")[1]);

    const audience =
      typeof claims.aud === "string"
        ? [claims.aud]
        : Array.isArray(claims.aud) && claims.aud.every((item) => typeof item === "string")
          ? claims.aud
          : [];
    if (claims.iss !== this.config.issuer) throw new IdentityProviderError("id_token issuer mismatch", true);
    if (
      !audience.includes(this.config.clientId) ||
      ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== this.config.clientId)
    ) {
      throw new IdentityProviderError("id_token audience mismatch", true);
    }
    const now = Date.now() / 1000;
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp <= now) {
      throw new IdentityProviderError("id_token expired", true);
    }
    if (
      claims.nbf !== undefined &&
      (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf > now)
    ) {
      throw new IdentityProviderError("id_token is not yet valid", true);
    }
    if ((!refreshing || claims.nonce !== undefined) && claims.nonce !== nonce)
      throw new IdentityProviderError("id_token nonce mismatch", true);
    if (typeof claims.sub !== "string" || !claims.sub || (!this.external && typeof claims.email !== "string")) {
      throw new IdentityProviderError("id_token lacks sub or email", true);
    }

    let sessionExpiresAt: number | undefined;
    if (!this.external) {
      try {
        sessionExpiresAt = readSpaceSessionDeadline(claims[spaceSessionClaim]);
      } catch {
        throw new IdentityProviderError("id_token session deadline is invalid or expired", true);
      }
    }
    const amr = Array.isArray(claims.amr) ? claims.amr.filter((item): item is string => typeof item === "string") : [];
    const locale = typeof claims.locale === "string" ? claims.locale.slice(0, 2) : undefined;
    const role = claims.yourspace_role;
    // Space starts the access-token clock before signing and sending the response.
    // Leave room for an in-flight UserInfo request, without shortening the browser login.
    const lifetime = typeof tokens.expires_in === "number" ? tokens.expires_in * 1000 : 3_600_000;
    const renewable =
      !this.external && (refreshing || (typeof tokens.refresh_token === "string" && !!tokens.refresh_token));
    const renewBefore = renewable ? Math.min(5_000, Math.floor(lifetime / 10)) : 0;
    return {
      refreshToken:
        !this.external && typeof tokens.refresh_token === "string" && tokens.refresh_token
          ? tokens.refresh_token
          : undefined,
      tokenNonce: nonce,
      sessionExpiresAt,
      authenticatedAt:
        typeof claims.auth_time === "number" && Number.isSafeInteger(claims.auth_time * 1000)
          ? claims.auth_time * 1000
          : undefined,
      subject: claims.sub,
      email: typeof claims.email === "string" ? claims.email.toLowerCase() : "",
      name:
        typeof claims.name === "string" && claims.name
          ? claims.name
          : typeof claims.email === "string"
            ? claims.email
            : claims.sub,
      locale: isLocale(locale) ? locale : undefined,
      method: amr.some((item) => FEDERATED_AMR.has(item)) ? "google" : "password",
      mfa: claims.acr === "mfa" || amr.some((item) => MFA_AMR.has(item)),
      accessToken: typeof tokens.access_token === "string" ? tokens.access_token : undefined,
      accessTokenExpiresAt: requestedAt + lifetime - renewBefore,
      role: !this.external && (role === "superadmin" || role === "admin" || role === "member") ? role : undefined,
    };
  }
}
