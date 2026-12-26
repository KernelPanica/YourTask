import { spaceSessionDeadline } from "@yourworkspace/service/session-deadline";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { CSRF_HEADER, type LoginMethod, type SessionInfo } from "@yourtask/contracts";
import type { Orm } from "../db/index.js";
import { type sessions, users } from "../db/schema.js";
import { createSessionRepository } from "./installed-sessions.js";
import type { Identity } from "./provider.js";
import { AppError } from "../errors.js";

export const SESSION_COOKIE = "yourtask_session";
export function sessionCookieName(secure: boolean) {
  return secure ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}
const TOUCH_INTERVAL_MS = 60_000;

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;

export interface Auth {
  session: SessionRow;
  user: UserRow;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: Auth | null;
  }
}

export function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of request.headers.cookie?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface SessionRepository {
  insert(session: SessionRow): Promise<void>;
  find(tokenHash: string): Promise<SessionRow | undefined>;
  list(userId: string): Promise<SessionRow[]>;
  patch(id: string, values: Partial<SessionRow>): Promise<void>;
  revoke(userId: string, sessionId?: string, exceptSessionId?: string): Promise<number>;
  close(): Promise<void>;
}

export class SessionStore {
  constructor(
    private readonly orm: Orm,
    private readonly secretKey: string,
    private readonly ttlHours: number,
    private readonly idleMinutes = ttlHours * 60,
    private readonly repository: SessionRepository = createSessionRepository(orm),
    private readonly spaceAuthoritative = false,
  ) {}

  private hash(token: string) {
    return createHmac("sha256", this.secretKey).update(token).digest("base64url");
  }

  /** Ключ шифрования токенов YourSpace в сессиях — производный от секрета сервера. */
  private tokenKey() {
    return createHash("sha256").update(`${this.secretKey}:yourspace-token`).digest();
  }

  private seal(token: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.tokenKey(), iv);
    const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url")).join(".");
  }

  private readonly renewals = new Map<string, Promise<boolean>>();

  private credentials(session: SessionRow): { access: string; refresh?: string; nonce?: string } | null {
    if (!session.yourspaceToken) return null;
    try {
      const [iv, tag, data] = session.yourspaceToken.split(".").map((part) => Buffer.from(part, "base64url"));
      const decipher = createDecipheriv("aes-256-gcm", this.tokenKey(), iv as Buffer);
      decipher.setAuthTag(tag as Buffer);
      const text = Buffer.concat([decipher.update(data as Buffer), decipher.final()]).toString("utf8");
      return text.startsWith("{") ? JSON.parse(text) : { access: text };
    } catch {
      return null;
    }
  }

  async renew(
    session: SessionRow,
    refresh: (token: string, nonce: string) => Promise<Identity>,
    rejected = false,
  ): Promise<boolean> {
    const pending = this.renewals.get(session.id);
    if (pending) return pending;
    const work = (async () => {
      const current = await this.repository.find(session.tokenHash);
      const now = Date.now();
      if (
        !current ||
        current.revokedAt !== null ||
        current.expiresAt <= now ||
        (!this.spaceAuthoritative && now - current.lastSeenAt >= this.idleMinutes * 60_000) ||
        // A late 401 for a previous token must not consume the next rotating refresh token.
        (this.yourspaceToken(current) && (!rejected || current.yourspaceToken !== session.yourspaceToken))
      )
        return false;
      const tokens = this.credentials(current);
      if (!tokens?.refresh || !tokens.nonce) return false;
      const identity = await refresh(tokens.refresh, tokens.nonce);
      await this.repository.patch(current.id, {
        yourspaceToken: this.seal(
          JSON.stringify({
            access: identity.accessToken,
            refresh: identity.refreshToken ?? tokens.refresh,
            nonce: tokens.nonce,
          }),
        ),
        yourspaceTokenExpiresAt: identity.accessTokenExpiresAt ?? null,
      });
      return true;
    })();
    this.renewals.set(session.id, work);
    try {
      return await work;
    } finally {
      this.renewals.delete(session.id);
    }
  }

  /** Токен доступа YourSpace этой сессии, пока он не истёк; иначе null. */
  yourspaceToken(session: SessionRow): string | null {
    if (!session.yourspaceToken || !session.yourspaceTokenExpiresAt || session.yourspaceTokenExpiresAt <= Date.now())
      return null;
    return this.credentials(session)?.access ?? null;
  }

  deadlineFor(
    identity: Pick<Identity, "authenticatedAt" | "sessionExpiresAt" | "accessTokenExpiresAt" | "refreshToken">,
    now = Date.now(),
  ): number {
    if (!this.spaceAuthoritative) return Math.min(identity.authenticatedAt ?? now, now) + this.ttlHours * 3_600_000;
    return spaceSessionDeadline({
      now,
      authenticatedAt: identity.authenticatedAt,
      sessionExpiresAt: identity.sessionExpiresAt,
      accessExpiresAt: identity.accessTokenExpiresAt,
      canRefresh: Boolean(identity.refreshToken),
    });
  }

  async create(input: {
    userId: string;
    authenticatedAt?: number | undefined;
    sessionExpiresAt?: number | undefined;
    method: LoginMethod;
    mfa: boolean;
    userAgent?: string | undefined;
    ip?: string;
    yourspaceToken?: string | undefined;
    yourspaceRefreshToken?: string | undefined;
    tokenNonce?: string | undefined;
    yourspaceTokenExpiresAt?: number | undefined;
  }) {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    const expiresAt = this.deadlineFor(
      { ...input, accessTokenExpiresAt: input.yourspaceTokenExpiresAt, refreshToken: input.yourspaceRefreshToken },
      now,
    );
    if (expiresAt <= now) throw new AppError(401, "login_expired", "Sign in again with YourSpace");
    const record: SessionRow = {
      revokedAt: null,
      id: randomBytes(16).toString("hex"),
      userId: input.userId,
      tokenHash: this.hash(token),
      csrfToken: randomBytes(32).toString("base64url"),
      method: input.method,
      mfa: input.mfa,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      ip: input.ip ?? null,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      yourspaceToken: input.yourspaceToken
        ? this.seal(
            input.yourspaceRefreshToken
              ? JSON.stringify({
                  access: input.yourspaceToken,
                  refresh: input.yourspaceRefreshToken,
                  nonce: input.tokenNonce,
                })
              : input.yourspaceToken,
          )
        : null,
      yourspaceTokenExpiresAt: input.yourspaceToken ? (input.yourspaceTokenExpiresAt ?? null) : null,
    };
    await this.repository.insert(record);
    return { token, maxAgeSeconds: Math.floor((expiresAt - now) / 1000) };
  }

  /** Активная сессия по токену из cookie или null (отозванные и истёкшие — не активны). */
  async resolve(token: string | undefined, touch = true): Promise<Auth | null> {
    if (!token) return null;
    const session = await this.repository.find(this.hash(token));
    const user = session ? await this.orm.select().from(users).where(eq(users.id, session.userId)).get() : undefined;
    const row = session && user ? { session, user } : undefined;
    const now = Date.now();
    if (!row || row.session.revokedAt !== null || row.session.expiresAt <= now) return null;
    // Old Redis records carrying a different viewing identity must sign in again.
    if ("lensKind" in row.session && row.session.lensKind) return null;
    if (!this.spaceAuthoritative && now - row.session.lastSeenAt >= this.idleMinutes * 60_000) {
      await this.revoke(row.user.id, row.session.id);
      return null;
    }
    // Деактивированный в каталоге человек не входит, даже если сессию не успели отозвать (R-2.2).
    if (row.user.deactivatedAt !== null) return null;
    const touchInterval = this.spaceAuthoritative
      ? TOUCH_INTERVAL_MS
      : Math.min(TOUCH_INTERVAL_MS, (this.idleMinutes * 60_000) / 2);
    if (touch && now - row.session.lastSeenAt >= touchInterval) {
      await this.repository.patch(row.session.id, { lastSeenAt: now });
      row.session.lastSeenAt = now;
    }
    return { session: row.session, user: row.user };
  }

  async identityTokens(userId: string): Promise<string[]> {
    const now = Date.now();
    return (await this.repository.list(userId))
      .filter(
        (session) =>
          session.revokedAt === null &&
          session.expiresAt > now &&
          (this.spaceAuthoritative || now - session.lastSeenAt < this.idleMinutes * 60_000),
      )
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .flatMap((session) => {
        const token = this.yourspaceToken(session);
        return token ? [token] : [];
      });
  }

  async list(userId: string, currentId: string): Promise<SessionInfo[]> {
    return (await this.repository.list(userId))
      .filter(
        (session) =>
          session.expiresAt > Date.now() &&
          (this.spaceAuthoritative || Date.now() - session.lastSeenAt < this.idleMinutes * 60_000),
      )
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map((session) => ({
        id: session.id,
        current: session.id === currentId,
        method: session.method,
        mfa: session.mfa,
        userAgent: session.userAgent,
        ip: session.ip,
        createdAt: new Date(session.createdAt).toISOString(),
        lastSeenAt: new Date(session.lastSeenAt).toISOString(),
        expiresAt: new Date(session.expiresAt).toISOString(),
      }));
  }

  async revoke(userId: string, sessionId: string): Promise<boolean> {
    return (await this.repository.revoke(userId, sessionId)) > 0;
  }

  async revokeAll(userId: string, exceptSessionId?: string): Promise<number> {
    return await this.repository.revoke(userId, undefined, exceptSessionId);
  }
}

/** Требует вход; для изменяющих запросов дополнительно проверяет CSRF-заголовок. */
export function requireAuth(request: FastifyRequest): Auth {
  const auth = request.auth;
  if (!auth) throw new AppError(401, "unauthenticated", "Sign in with your YourSpace account");
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const header = request.headers[CSRF_HEADER];
    if (typeof header !== "string" || !safeEqual(header, auth.session.csrfToken)) {
      throw new AppError(403, "csrf_invalid", `Send the ${CSRF_HEADER} header from GET /api/v1/me`);
    }
  }
  return auth;
}

/** Администратор с подтверждённой второй проверкой в этой сессии (R-2.1, docs/adr/0003). */
export function requireSuperadmin(request: FastifyRequest): Auth {
  const auth = requireAuth(request);
  if (auth.user.role !== "superadmin") throw new AppError(403, "forbidden", "Superadmin role required");
  if (!auth.session.mfa) throw new AppError(403, "mfa_required", "Sign in again with a second factor");
  return auth;
}

export function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean) {
  return `${sessionCookieName(secure)}=${token}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean) {
  return `${sessionCookieName(secure)}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
