import { catalogueCapabilities } from "../access/type-editor.js";
import { recordSecurityEvent } from "../security/audit.js";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { LOCALES, isTaskLoginScreen, type ErrorCode, type LoginMethod, type Me } from "@yourtask/contracts";
import { safeLoginReturn } from "@yourworkspace/client/return-path";
import type { AppConfig } from "../config.js";
import type { Database, Orm } from "../db/index.js";
import { authFlows, users } from "../db/schema.js";
import { AppError, problemResponses } from "../errors.js";
import { provisionUser, setAnimationsEnabled, setLocale, toUser } from "../users/service.js";
import type { CatalogSync } from "../catalog/sync.js";
import { IdentityProviderError, type IdentityProvider } from "./provider.js";
import {
  clearSessionCookie,
  readCookie,
  requireSuperadmin,
  requireAuth,
  sessionCookie,
  type Auth,
  type SessionStore,
} from "./sessions.js";

interface AuthRouteOptions {
  db: Database;
  config: AppConfig;
  orm: Orm;
  provider: IdentityProvider;
  sessions: SessionStore;
  catalog: CatalogSync;
}

const FLOW_COOKIE = "yourtask_login";
const FLOW_TTL_MS = 10 * 60_000;
const CALLBACK_PATH = "/api/v1/auth/callback";
type LoginExpiryReason =
  | "flow_cookie_missing"
  | "flow_state_mismatch"
  | "flow_missing"
  | "flow_expired"
  | "session_deadline_elapsed";

const userSchema = {
  type: "object",
  required: ["id", "email", "name", "role", "locale"],
  properties: {
    id: { type: "string" },
    email: { type: ["string", "null"] },
    name: { type: "string" },
    role: { type: "string", enum: ["superadmin", "member"] },
    locale: { type: "string", enum: LOCALES },
    animationsEnabled: { type: "boolean" },
  },
} as const;

const meSchema = {
  type: "object",
  required: ["user", "csrfToken", "session", "canAdminister", "canEditTicketTypes"],
  properties: {
    user: userSchema,
    accentAccount: { type: "string" },
    hasWorkspaceAccess: { type: "boolean" },
    canAdminister: { type: "boolean" },
    ticketKeyPrefix: { type: "string" },
    canEditTicketTypes: { type: "boolean" },
    csrfToken: { type: "string", description: "Send it in the x-yourtask-csrf header with every mutation." },
    session: {
      type: "object",
      required: ["id", "method", "mfa", "expiresAt"],
      properties: {
        id: { type: "string" },
        method: { type: "string", enum: ["password", "google"] },
        mfa: { type: "boolean" },
        expiresAt: { type: "string", format: "date-time" },
      },
    },
  },
} as const;

const sessionInfoSchema = {
  type: "object",
  required: ["id", "current", "method", "mfa", "userAgent", "ip", "createdAt", "lastSeenAt", "expiresAt"],
  properties: {
    id: { type: "string" },
    current: { type: "boolean" },
    method: { type: "string", enum: ["password", "google"] },
    mfa: { type: "boolean" },
    userAgent: { type: ["string", "null"] },
    ip: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    lastSeenAt: { type: "string", format: "date-time" },
    expiresAt: { type: "string", format: "date-time" },
  },
} as const;

function hash(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

/** Только относительные пути внутри приложения — защита от открытого редиректа. */
function safeReturnTo(value: unknown): string {
  return safeLoginReturn(value, isTaskLoginScreen);
}

export async function toMe(auth: Auth, db: Database, ticketKeyPrefix?: string): Promise<Me> {
  return {
    ...(ticketKeyPrefix ? { ticketKeyPrefix } : {}),
    user: toUser(auth.user),
    accentAccount: auth.user.yourspaceSubject || `local:${auth.user.id}`,
    ...(await catalogueCapabilities(db, auth)),
    csrfToken: auth.session.csrfToken,
    session: {
      id: auth.session.id,
      method: auth.session.method,
      mfa: auth.session.mfa,
      expiresAt: new Date(auth.session.expiresAt).toISOString(),
    },
  };
}

export const authRoutes: FastifyPluginAsync<AuthRouteOptions> = async (
  app,
  { db, config, orm, provider, sessions, catalog },
) => {
  const redirectUri = provider.kind === "dev" ? CALLBACK_PATH : `${config.publicUrl}${CALLBACK_PATH}`;
  const flowCookieName = config.secureCookies ? `__Secure-${FLOW_COOKIE}` : FLOW_COOKIE;
  const flowCookie = (value: string, maxAge: number) =>
    `${flowCookieName}=${value}; Max-Age=${maxAge}; Path=/api/v1/auth; HttpOnly; SameSite=Lax${config.secureCookies ? "; Secure" : ""}`;

  async function startFlow(reply: FastifyReply, method: LoginMethod, returnTo: string, requireMfa: boolean) {
    returnTo = safeReturnTo(returnTo);
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const codeVerifier = randomBytes(48).toString("base64url");
    const now = Date.now();
    await orm.delete(authFlows).where(lt(authFlows.expiresAt, now)).run();
    await orm
      .insert(authFlows)
      .values({
        stateHash: hash(state),
        nonce,
        codeVerifier,
        method,
        requireMfa,
        returnTo,
        createdAt: now,
        expiresAt: now + FLOW_TTL_MS,
      })
      .run();
    let location: string;
    try {
      location = await provider.authorizationUrl({
        state,
        nonce,
        codeChallenge: hash(codeVerifier),
        redirectUri,
        method,
        requireMfa,
      });
    } catch (error) {
      reply.log.error({ err: error }, "YourSpace authorization URL failed");
      return await failLogin(reply, "identity_provider_error", returnTo);
    }
    return reply.header("Set-Cookie", flowCookie(state, FLOW_TTL_MS / 1000)).redirect(location, 302);
  }

  async function failLogin(reply: FastifyReply, code: ErrorCode, returnTo = "/", reason?: LoginExpiryReason) {
    // Keep callback parameters and credentials out of both the audit log and the redirect.
    await recordSecurityEvent(db, { id: null, name: "Sign-in" }, "auth.failure", { code, reason });
    const params = new URLSearchParams({ error: code });
    const next = safeReturnTo(returnTo);
    if (next !== "/") params.set("returnTo", next);
    return reply.header("Set-Cookie", flowCookie("", 0)).redirect(`/login?${params}`, 302);
  }

  app.get(
    "/api/v1/auth/config",
    {
      schema: {
        tags: ["auth"],
        summary: "Public sign-in provider type",
        response: {
          200: {
            type: "object",
            required: ["provider"],
            properties: {
              provider: { type: "string", enum: ["yourspace", "external"] },
            },
          },
        },
      },
    },
    async () => ({ provider: config.authProvider }),
  );

  app.get(
    "/api/v1/auth/login",
    {
      schema: {
        tags: ["auth"],
        summary: "Start sign-in with a YourSpace account",
        description:
          "Browser navigation endpoint. Redirects to YourSpace (login and password, or the linked Google account). " +
          "YourTask never receives or stores the password.",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            method: { type: "string", enum: ["password", "google"], default: "password" },
            returnTo: { type: "string" },
          },
        },
        response: { 302: { type: "null", description: "Redirect to YourSpace" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const query = request.query as { method: LoginMethod; returnTo?: string };
      return startFlow(reply, query.method, safeReturnTo(query.returnTo), false);
    },
  );

  app.get(
    CALLBACK_PATH,
    {
      schema: {
        tags: ["auth"],
        summary: "YourSpace redirects back here",
        description:
          "Exchanges the one-time code (PKCE), provisions the user, enforces the administrator second factor, " +
          "creates a session and redirects to the app. Failures redirect to /login?error=<code>.",
        querystring: {
          type: "object",
          properties: { code: { type: "string" }, state: { type: "string" }, error: { type: "string" } },
        },
        response: { 302: { type: "null" } },
      },
    },
    async (request, reply) => {
      const { code, state, error } = request.query as { code?: string; state?: string; error?: string };
      const cookieState = readCookie(request, flowCookieName);
      if (!cookieState) return await failLogin(reply, "login_expired", "/", "flow_cookie_missing");
      if (!state || cookieState !== state) return await failLogin(reply, "login_expired", "/", "flow_state_mismatch");

      const flow = await orm
        .select()
        .from(authFlows)
        .where(eq(authFlows.stateHash, hash(state)))
        .get();
      await orm
        .delete(authFlows)
        .where(eq(authFlows.stateHash, hash(state)))
        .run();
      if (!flow) return await failLogin(reply, "login_expired", "/", "flow_missing");
      if (flow.expiresAt <= Date.now()) return await failLogin(reply, "login_expired", flow.returnTo, "flow_expired");
      if (error)
        return await failLogin(reply, error === "mfa_unavailable" ? "mfa_required" : "login_failed", flow.returnTo);
      if (!code) return await failLogin(reply, "login_failed", flow.returnTo);

      let identity;
      try {
        identity = await provider.exchange({ code, codeVerifier: flow.codeVerifier, redirectUri, nonce: flow.nonce });
      } catch (exchangeError) {
        if (exchangeError instanceof IdentityProviderError && exchangeError.rejected) {
          request.log.info({ reason: exchangeError.message }, "YourSpace sign-in rejected");
          return await failLogin(reply, "login_failed", flow.returnTo);
        }
        request.log.error({ err: exchangeError }, "YourSpace code exchange failed");
        return await failLogin(reply, "identity_provider_error", flow.returnTo);
      }

      try {
        // Свежий профиль из каталога: новый участник входит сразу, деактивированный — нет.
        if (config.authProvider === "yourspace") await catalog.refresh(identity.subject);
      } catch (catalogError) {
        request.log.warn({ err: catalogError }, "Catalog refresh before sign-in failed");
      }

      let user;
      try {
        user = await provisionUser(orm, identity, config.superadminEmails, {
          issuer: config.yourspace.mode === "oidc" ? config.yourspace.issuer : "urn:yourtask:development",
          external: config.authProvider === "external",
          bootstrapSubject: config.bootstrapAdminSubject,
        });
      } catch (provisionError) {
        if (provisionError instanceof AppError) {
          request.log.warn({ subject: identity.subject, code: provisionError.code }, provisionError.message);
          return await failLogin(reply, provisionError.code, flow.returnTo);
        }
        throw provisionError;
      }
      if (user.deactivatedAt !== null) {
        request.log.warn({ userId: user.id }, "Sign-in of a deactivated person was refused");
        return await failLogin(reply, "account_deactivated", flow.returnTo);
      }
      if ((user.role === "superadmin" || config.bootstrapAdminSubject === identity.subject) && !identity.mfa) {
        // Администратору нужна вторая проверка: просим YourSpace о step-up один раз.
        if (!flow.requireMfa) return startFlow(reply, flow.method, flow.returnTo, true);
        request.log.warn({ userId: user.id }, "Superadmin sign-in without a second factor was refused");
        return await failLogin(reply, "mfa_required", flow.returnTo);
      }

      if (sessions.deadlineFor(identity) <= Date.now() + 1000)
        return await failLogin(reply, "login_expired", flow.returnTo, "session_deadline_elapsed");
      if (request.auth) await sessions.revoke(request.auth.user.id, request.auth.session.id);
      const session = await sessions.create({
        userId: user.id,
        authenticatedAt: identity.authenticatedAt,
        sessionExpiresAt: identity.sessionExpiresAt,
        method: identity.method,
        mfa: identity.mfa,
        userAgent: request.headers["user-agent"],
        ip: request.ip,
        yourspaceRefreshToken: config.authProvider === "yourspace" ? identity.refreshToken : undefined,
        tokenNonce: identity.tokenNonce,
        yourspaceToken: identity.accessToken,
        yourspaceTokenExpiresAt: identity.accessTokenExpiresAt,
      });
      await recordSecurityEvent(db, user, "auth.sign_in", { method: identity.method, mfa: identity.mfa });
      request.log.info({ userId: user.id, method: identity.method, mfa: identity.mfa }, "Signed in");
      return reply
        .header("Set-Cookie", [
          sessionCookie(session.token, session.maxAgeSeconds, config.secureCookies),
          flowCookie("", 0),
        ])
        .redirect(safeReturnTo(flow.returnTo), 302);
    },
  );

  app.post(
    "/api/v1/auth/logout",
    {
      schema: {
        tags: ["auth"],
        summary: "Sign out (revokes the current session)",
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      await sessions.revoke(auth.user.id, auth.session.id);
      await recordSecurityEvent(db, auth.user, "session.logout", { sessionId: auth.session.id });
      return reply.header("Set-Cookie", clearSessionCookie(config.secureCookies)).code(204).send();
    },
  );

  app.get(
    "/api/v1/me",
    {
      schema: {
        tags: ["me"],
        summary: "Current user, session and CSRF token",
        response: { 200: meSchema, ...problemResponses },
      },
    },
    async (request) => await toMe(requireAuth(request), db, config.ticketKeyPrefix),
  );

  app.patch(
    "/api/v1/me",
    {
      schema: {
        tags: ["me"],
        summary: "Update profile preferences",
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            locale: { type: "string", enum: LOCALES },
            animationsEnabled: { type: "boolean" },
          },
        },
        response: { 200: meSchema, ...problemResponses },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      const { locale, animationsEnabled } = request.body as {
        locale?: (typeof LOCALES)[number];
        animationsEnabled?: boolean;
      };
      let user = auth.user;
      if (locale !== undefined) user = await setLocale(orm, user.id, locale);
      if (animationsEnabled !== undefined) {
        user = await setAnimationsEnabled(orm, user.id, animationsEnabled);
      }
      return await toMe({ ...auth, user }, db, config.ticketKeyPrefix);
    },
  );

  app.get(
    "/api/v1/me/sessions",
    {
      schema: {
        tags: ["me"],
        summary: "Active sessions of the current user",
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: { items: { type: "array", items: sessionInfoSchema } },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      return { items: await sessions.list(auth.user.id, auth.session.id) };
    },
  );

  app.delete(
    "/api/v1/me/sessions/:sessionId",
    {
      schema: {
        tags: ["me"],
        summary: "Revoke one of my sessions",
        params: {
          type: "object",
          required: ["sessionId"],
          properties: { sessionId: { type: "string", maxLength: 64 } },
        },
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const { sessionId } = request.params as { sessionId: string };
      if (!(await sessions.revoke(auth.user.id, sessionId))) throw new AppError(404, "not_found", "Session not found");
      await recordSecurityEvent(db, auth.user, "session.revoke", { sessionId });
      if (sessionId === auth.session.id) reply.header("Set-Cookie", clearSessionCookie(config.secureCookies));
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/v1/me/sessions/revoke-all",
    {
      schema: {
        tags: ["me"],
        summary: "Revoke all my sessions, including the current one",
        response: {
          200: { type: "object", required: ["revoked"], properties: { revoked: { type: "integer" } } },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const revoked = await sessions.revokeAll(auth.user.id);
      await recordSecurityEvent(db, auth.user, "session.revoke_all", { revoked });
      reply.header("Set-Cookie", clearSessionCookie(config.secureCookies));
      return { revoked };
    },
  );

  app.post(
    "/api/v1/me/sessions/revoke-others",
    {
      schema: {
        tags: ["me"],
        summary: "Revoke all my sessions except the current one",
        response: {
          200: { type: "object", required: ["revoked"], properties: { revoked: { type: "integer" } } },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      const revoked = await sessions.revokeAll(auth.user.id, auth.session.id);
      await recordSecurityEvent(db, auth.user, "session.revoke_others", { revoked });
      return { revoked };
    },
  );

  app.post(
    "/api/v1/admin/users/:userId/sessions/revoke",
    {
      schema: {
        tags: ["admin"],
        summary: "Revoke every session of a user (administrator, second factor required)",
        params: { type: "object", required: ["userId"], properties: { userId: { type: "string", maxLength: 64 } } },
        response: {
          200: { type: "object", required: ["revoked"], properties: { revoked: { type: "integer" } } },
          ...problemResponses,
        },
      },
    },
    async (request: FastifyRequest) => {
      const auth = requireSuperadmin(request);
      const { userId } = request.params as { userId: string };
      const target = await orm
        .select()
        .from(users)
        .where(auth.user.isTest ? eq(users.id, userId) : and(eq(users.id, userId), eq(users.isTest, false)))
        .get();
      if (!target) throw new AppError(404, "not_found", "User not found");
      const revoked = await sessions.revokeAll(target.id);
      await recordSecurityEvent(db, auth.user, "session.admin_revoke", { targetId: target.id, revoked });
      request.log.info({ adminId: auth.user.id, userId: target.id, revoked }, "Sessions revoked by administrator");
      return { revoked };
    },
  );
};
