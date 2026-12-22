import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  BOT_NOTIFICATION_SCOPE,
  NOTIFICATION_KINDS,
  type BotNotificationCredential,
  type BotNotificationPage,
} from "@yourtask/contracts";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import type { Database, Orm } from "../db/index.js";
import { users } from "../db/schema.js";
import { personRefSchema } from "../directory/common.js";
import { AppError, problemResponses } from "../errors.js";
import { notifier } from "../notifications/service.js";
import { recordSecurityEvent } from "../security/audit.js";

export const BOT_NOTIFICATION_FEED = "/api/v1/integrations/bot/notifications";
export const BOT_NOTIFICATION_CREDENTIALS = "/api/v1/me/bot-notification-credentials";
const CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const PAGE_LIMIT = 100;

type LinkedViewer = UserRow & { yourspaceSubject: string };

function linked(viewer: UserRow | undefined): viewer is LinkedViewer {
  return viewer?.deactivatedAt === null && Boolean(viewer.yourspaceSubject?.trim());
}

function credentialOwner(request: FastifyRequest): LinkedViewer {
  const auth = requireAuth(request);
  if (!linked(auth.user)) {
    throw new AppError(403, "yourspace_link_required", "Sign in with your linked YourSpace account");
  }
  return auth.user;
}

const credentialSchema = {
  type: "object",
  required: ["token", "scope", "expiresAt"],
  properties: {
    token: { type: "string" },
    scope: { type: "string", const: BOT_NOTIFICATION_SCOPE },
    expiresAt: { type: "string", format: "date-time" },
  },
} as const;

const nullableText = { type: ["string", "null"] } as const;
const notificationTicketSchema = {
  type: "object",
  required: ["id", "key", "title", "available"],
  properties: { id: { type: "string" }, key: nullableText, title: nullableText, available: { type: "boolean" } },
} as const;
const notificationSchema = {
  type: "object",
  required: ["id", "kind", "actor", "tickets", "entries", "batch", "live", "batchId", "createdAt", "updatedAt", "read"],
  properties: {
    id: { type: "string" },
    kind: { type: "string", enum: NOTIFICATION_KINDS },
    actor: { anyOf: [personRefSchema, { type: "null" }] },
    tickets: { type: "array", items: notificationTicketSchema },
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["ticket", "from", "to", "excerpt", "commentId"],
        properties: {
          ticket: notificationTicketSchema,
          feature: notificationTicketSchema,
          child: notificationTicketSchema,
          from: nullableText,
          to: nullableText,
          excerpt: nullableText,
          commentId: nullableText,
        },
      },
    },
    batch: { type: "boolean" },
    live: { type: "boolean" },
    batchId: nullableText,
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    read: { type: "boolean" },
  },
} as const;

export const botNotificationRoutes: FastifyPluginAsync<{ db: Database; orm: Orm; secretKey: string }> = async (
  app,
  { db, orm, secretKey },
) => {
  const service = notifier(db);
  const tags = ["integrations"];
  const hashToken = (token: string) =>
    createHmac("sha256", secretKey).update("bot-notification-token:").update(token).digest("base64url");

  function cursorSignature(viewer: LinkedViewer, revision: number) {
    return createHmac("sha256", secretKey)
      .update(JSON.stringify(["bot-notification-cursor-v1", viewer.id, viewer.yourspaceSubject, revision]))
      .digest()
      .subarray(0, 16)
      .toString("base64url");
  }

  function parseCursor(viewer: LinkedViewer, cursor: string | undefined): number {
    if (cursor === undefined) return 0;
    const match = /^v1\.(0|[1-9]\d{0,15})\.([\w-]{22})$/.exec(cursor);
    const revision = Number(match?.[1]);
    if (
      !match ||
      !Number.isSafeInteger(revision) ||
      !timingSafeEqual(Buffer.from(match[2]!), Buffer.from(cursorSignature(viewer, revision)))
    ) {
      throw new AppError(400, "invalid_cursor", "Use the nextCursor from this account's notification feed");
    }
    return revision;
  }

  const issue = db.transaction(async (viewer: LinkedViewer): Promise<BotNotificationCredential> => {
    const token = `ytn_${randomBytes(32).toString("base64url")}`;
    const now = Date.now();
    const expiry = now + CREDENTIAL_TTL_MS;
    await db
      .prepare(
        `INSERT INTO bot_notification_credentials (user_id, subject, token_hash, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET subject = excluded.subject, token_hash = excluded.token_hash,
         created_at = excluded.created_at, expires_at = excluded.expires_at`,
      )
      .run(viewer.id, viewer.yourspaceSubject, hashToken(token), now, expiry);
    await recordSecurityEvent(db, viewer, "integration.bot_notifications.issue", { scope: BOT_NOTIFICATION_SCOPE });
    return { token, scope: BOT_NOTIFICATION_SCOPE, expiresAt: new Date(expiry).toISOString() };
  });

  const revoke = db.transaction(async (viewer: LinkedViewer) => {
    if ((await db.prepare("DELETE FROM bot_notification_credentials WHERE user_id = ?").run(viewer.id)).changes) {
      await recordSecurityEvent(db, viewer, "integration.bot_notifications.revoke", { scope: BOT_NOTIFICATION_SCOPE });
    }
  });

  async function readViewer(authorization: string | undefined): Promise<LinkedViewer | undefined> {
    const token = /^Bearer (ytn_[\w-]{43})$/i.exec(authorization ?? "")?.[1];
    if (!token) return undefined;
    const key = (await db
      .prepare("SELECT user_id, subject FROM bot_notification_credentials WHERE token_hash = ? AND expires_at > ?")
      .get(hashToken(token), Date.now())) as { user_id: string; subject: string } | undefined;
    if (!key) return undefined;
    const viewer = await orm.select().from(users).where(eq(users.id, key.user_id)).get();
    if (linked(viewer) && viewer.yourspaceSubject === key.subject) return viewer;
    return undefined;
  }

  app.post(
    BOT_NOTIFICATION_CREDENTIALS,
    {
      schema: {
        tags,
        summary: "Issue or rotate your personal notification credential; the secret is returned once",
        response: { 201: credentialSchema, ...problemResponses },
      },
    },
    async (request, reply) => reply.code(201).send(await issue(credentialOwner(request))),
  );

  app.delete(
    BOT_NOTIFICATION_CREDENTIALS,
    {
      schema: {
        tags,
        summary: "Revoke your personal notification credential",
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      await revoke(credentialOwner(request));
      return reply.code(204).send();
    },
  );

  app.get<{ Querystring: { cursor?: string; limit: number } }>(
    BOT_NOTIFICATION_FEED,
    {
      preValidation: async (request) => {
        if (Object.keys(request.query).some((key) => key !== "cursor" && key !== "limit")) {
          throw new AppError(400, "validation_failed", "The feed only accepts cursor and limit");
        }
      },
      schema: {
        tags,
        summary: "Read the authenticated YourSpace account's notification changes",
        security: [{ botNotificationCredential: [] }],
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            cursor: { type: "string", minLength: 1, maxLength: 64 },
            limit: { type: "integer", minimum: 1, maximum: PAGE_LIMIT, default: PAGE_LIMIT },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["subject", "items", "nextCursor", "hasMore"],
            properties: {
              subject: { type: "string", description: "Stable YourSpace OIDC subject of the credential owner" },
              items: { type: "array", items: notificationSchema },
              nextCursor: { type: "string" },
              hasMore: { type: "boolean" },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      const viewer = await readViewer(request.headers.authorization);
      if (!viewer) {
        reply.header("WWW-Authenticate", 'Bearer realm="YourTask notifications"');
        throw new AppError(401, "unauthenticated", "A valid personal notification credential is required");
      }
      const { cursor, limit } = request.query;
      const { items, revision, hasMore } = await service.listChanges(
        viewer.id,
        viewer,
        parseCursor(viewer, cursor),
        limit,
      );
      const page: BotNotificationPage = {
        subject: viewer.yourspaceSubject,
        items,
        nextCursor: `v1.${revision}.${cursorSignature(viewer, revision)}`,
        hasMore,
      };
      return page;
    },
  );
};
