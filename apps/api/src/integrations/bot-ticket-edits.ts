import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  BOT_TICKET_CLIENT,
  BOT_TICKET_FIELDS,
  BOT_TICKET_PREVIEW_SCOPE,
  PRIORITIES,
  type BotTicketCredential,
  type BotTicketDiff,
  type BotTicketFields,
  type BotTicketOperation,
  type BotTicketPlan,
  type BotTicketPreview,
} from "@yourtask/contracts";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import type { Database, Orm } from "../db/index.js";
import { users } from "../db/schema.js";
import { nameSchema } from "../directory/common.js";
import { AppError, problemResponses } from "../errors.js";
import { ticketsChanged } from "../events.js";
import { recordSecurityEvent } from "../security/audit.js";
import { ticketService } from "../tickets/service.js";

export const BOT_TICKET_CREDENTIALS = "/api/v1/me/bot-ticket-credentials";
export const BOT_TICKET_BROWSER_PLANS = "/api/v1/me/bot-ticket-plans";
export const BOT_TICKET_PLANS = "/api/v1/integrations/bot/ticket-plans";
export const BOT_TICKET_OPERATIONS = "/api/v1/integrations/bot/ticket-operations";
export const BOT_TICKET_CONTEXT = "/api/v1/integrations/bot/tickets";
const CREDENTIAL_TTL = 30 * 24 * 60 * 60 * 1000;
const PLAN_TTL = 15 * 60 * 1000;
const PREVIEW_AUDIENCE = "urn:yourtask:ys-ai-telegram:ticket-preview";
const EXECUTION_AUDIENCE = "urn:yourtask:ys-ai-telegram:ticket-execution";

type Viewer = UserRow & { yourspaceSubject: string };
type Credential = { id: string; user_id: string; subject: string; client: string; expires_at: number };
type PlanRow = {
  id: string;
  user_id: string;
  subject: string;
  client: string;
  credential_id: string;
  ticket_id: string;
  ticket_key: string;
  expected_version: number;
  diff: string;
  revision: string;
  undo_of: string | null;
  expires_at: number;
  confirmed_at: number | null;
  confirmed_revision: string | null;
  applied_version: number | null;
  idempotency_hash: string | null;
};
type PreviewInput = { ticketKey: string; expectedVersion: number; changes: BotTicketFields };

function linked(viewer: UserRow | undefined): viewer is Viewer {
  return viewer?.deactivatedAt === null && Boolean(viewer.yourspaceSubject?.trim());
}

function sessionViewer(request: FastifyRequest): Viewer {
  const auth = requireAuth(request);
  if (!linked(auth.user)) throw new AppError(403, "yourspace_link_required", "Use your linked YourSpace account");
  return auth.user;
}

function onlyKeys(input: unknown, fields: readonly string[]) {
  // Reject unsupported fields before Fastify can remove them from the request.
  if (input && typeof input === "object" && Object.keys(input).some((key) => !fields.includes(key)))
    throw new AppError(400, "validation_failed", "The request contains unsupported fields");
}

const tokenText = { type: "string" } as const;
const timestamp = { type: "string", format: "date-time" } as const;
const versionSchema = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
const clientSchema = { type: "string", const: BOT_TICKET_CLIENT } as const;
const kindSchema = { type: "string", enum: ["edit", "undo"] } as const;
const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;
const operationSchema = {
  type: "object",
  required: ["operationId", "ticketKey", "version", "kind"],
  properties: { operationId: tokenText, ticketKey: tokenText, version: versionSchema, kind: kindSchema },
} as const;
const planSchema = {
  type: "object",
  required: [
    "id",
    "revision",
    "subject",
    "client",
    "kind",
    "ticketKey",
    "expectedVersion",
    "diff",
    "status",
    "expiresAt",
  ],
  properties: {
    id: tokenText,
    revision: tokenText,
    subject: tokenText,
    client: clientSchema,
    kind: kindSchema,
    ticketKey: tokenText,
    expectedVersion: versionSchema,
    diff: {
      type: "array",
      items: {
        type: "object",
        required: ["field", "before", "after"],
        properties: { field: { type: "string", enum: BOT_TICKET_FIELDS }, before: tokenText, after: tokenText },
      },
    },
    status: { type: "string", enum: ["pending", "confirmed", "applied", "expired"] },
    expiresAt: timestamp,
    operation: operationSchema,
  },
} as const;
const previewSchema = {
  type: "object",
  required: ["plan", "executionToken", "confirmationPath"],
  properties: { plan: planSchema, executionToken: tokenText, confirmationPath: tokenText },
} as const;
const credentialSchema = {
  type: "object",
  required: ["token", "scope", "client", "expiresAt"],
  properties: {
    token: tokenText,
    scope: { type: "string", const: BOT_TICKET_PREVIEW_SCOPE },
    client: clientSchema,
    expiresAt: timestamp,
  },
} as const;

export const botTicketEditRoutes: FastifyPluginAsync<{
  db: Database;
  orm: Orm;
  secretKey: string;
  keyPrefix: string;
}> = async (app, { db, orm, secretKey, keyPrefix }) => {
  const tickets = ticketService(db, keyPrefix);
  const tags = ["integrations"];
  const previewAuth = [{ botTicketPreview: [] }];
  const executionAuth = [{ botTicketExecution: [] }];
  const hash = (use: string, value: string) =>
    createHmac("sha256", secretKey).update(use).update(":").update(value).digest("base64url");
  const issueToken = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
  const getUser = async (id: string) => await orm.select().from(users).where(eq(users.id, id)).get();
  const getCredential = db.prepare(
    "SELECT id,user_id,subject,client,expires_at FROM bot_ticket_credentials WHERE id=? AND user_id=? AND subject=? AND client=? AND expires_at>?",
  );
  const getPlan = db.prepare("SELECT * FROM bot_ticket_plans WHERE id=?");
  const active = async (row: PlanRow, now: number) =>
    Boolean(await getCredential.get(row.credential_id, row.user_id, row.subject, BOT_TICKET_CLIENT, now));
  const conflict = (message: string) => new AppError(409, "conflict", message);
  const unauthorized = () => new AppError(401, "unauthenticated", "A valid bot ticket credential is required");
  const missing = () => new AppError(404, "not_found", "Ticket plan not found");
  function bearer(request: FastifyRequest, prefix: "ytp" | "yte") {
    const match = /^Bearer ((ytp|yte)_[\w-]{43})$/i.exec(request.headers.authorization ?? "");
    if (!match || match[2] !== prefix) throw unauthorized();
    return match[1]!;
  }

  async function previewViewer(request: FastifyRequest) {
    const token = bearer(request, "ytp");
    const credential = (await db
      .prepare(
        "SELECT id,user_id,subject,client,expires_at FROM bot_ticket_credentials WHERE token_hash=? AND client=? AND expires_at>?",
      )
      .get(hash(PREVIEW_AUDIENCE, token), BOT_TICKET_CLIENT, Date.now())) as Credential | undefined;
    const viewer = credential && (await getUser(credential.user_id));
    if (!credential || !linked(viewer) || viewer.yourspaceSubject !== credential.subject) throw unauthorized();
    return { viewer, credential };
  }

  function diffOf(row: PlanRow): BotTicketDiff[] {
    return JSON.parse(row.diff) as BotTicketDiff[];
  }

  function receipt(row: PlanRow, version: number): BotTicketOperation {
    return { operationId: row.id, ticketKey: row.ticket_key, version, kind: row.undo_of ? "undo" : "edit" };
  }

  async function toPlan(row: PlanRow, now = Date.now()): Promise<BotTicketPlan> {
    return {
      id: row.id,
      revision: row.revision,
      subject: row.subject,
      client: BOT_TICKET_CLIENT,
      kind: row.undo_of ? "undo" : "edit",
      ticketKey: row.ticket_key,
      expectedVersion: row.expected_version,
      diff: diffOf(row),
      status:
        row.applied_version !== null
          ? "applied"
          : row.expires_at <= now || !(await active(row, now))
            ? "expired"
            : row.confirmed_at === null
              ? "pending"
              : "confirmed",
      expiresAt: new Date(row.expires_at).toISOString(),
      ...(row.applied_version === null ? {} : { operation: receipt(row, row.applied_version) }),
    };
  }

  async function ownedPlan(id: string, viewer: Viewer) {
    const row = (await getPlan.get(id)) as PlanRow | undefined;
    if (
      !row ||
      row.user_id !== viewer.id ||
      row.subject !== viewer.yourspaceSubject ||
      row.client !== BOT_TICKET_CLIENT
    )
      throw missing();
    return row;
  }

  async function checkReadable(viewer: Viewer, row: PlanRow) {
    const { row: ticket, acc } = await tickets.load(viewer, row.ticket_id);
    if (ticket.id !== row.ticket_id) throw missing();
    const masked = await tickets.access.maskedFields(acc.profiles);
    if (diffOf(row).some(({ field }) => masked.has(field))) {
      throw new AppError(403, "forbidden", "The plan contains fields you cannot see");
    }
  }

  function planChanges(row: PlanRow): BotTicketFields {
    return Object.fromEntries(diffOf(row).map(({ field, after }) => [field, after]));
  }

  async function checkedEdit(viewer: Viewer, key: string, version: number, patch: BotTicketFields) {
    try {
      return await tickets.previewBotEdit(viewer, key, version, patch);
    } catch (error) {
      // The ordinary PATCH conflict includes the whole ticket. Preview grants cover only the edit workflow.
      if (error instanceof AppError && error.code === "version_conflict") {
        const current = error.extensions?.current as { key: string; version: number };
        throw new AppError(409, error.code, error.message, undefined, {
          current: { key: current.key, version: current.version },
        });
      }
      throw error;
    }
  }

  async function revalidate(viewer: Viewer, row: PlanRow) {
    const current = await checkedEdit(viewer, row.ticket_id, row.expected_version, planChanges(row));
    if (
      current.ticketId !== row.ticket_id ||
      current.ticketKey !== row.ticket_key ||
      JSON.stringify(current.diff) !== row.diff
    )
      throw conflict("The ticket no longer matches the confirmed plan");
  }

  const issue = db.transaction(async (viewer: Viewer): Promise<BotTicketCredential> => {
    const token = issueToken("ytp");
    const expiry = Date.now() + CREDENTIAL_TTL;
    await db
      .prepare(
        `INSERT INTO bot_ticket_credentials (id,user_id,subject,client,token_hash,expires_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET id=excluded.id,subject=excluded.subject,client=excluded.client,
          token_hash=excluded.token_hash,expires_at=excluded.expires_at`,
      )
      .run(randomUUID(), viewer.id, viewer.yourspaceSubject, BOT_TICKET_CLIENT, hash(PREVIEW_AUDIENCE, token), expiry);
    await recordSecurityEvent(db, viewer, "integration.bot_tickets.issue", {
      scope: BOT_TICKET_PREVIEW_SCOPE,
      client: BOT_TICKET_CLIENT,
    });
    return {
      token,
      scope: BOT_TICKET_PREVIEW_SCOPE,
      client: BOT_TICKET_CLIENT,
      expiresAt: new Date(expiry).toISOString(),
    };
  });

  const revoke = db.transaction(async (viewer: Viewer) => {
    if ((await db.prepare("DELETE FROM bot_ticket_credentials WHERE user_id=?").run(viewer.id)).changes) {
      await recordSecurityEvent(db, viewer, "integration.bot_tickets.revoke", { client: BOT_TICKET_CLIENT });
    }
  });

  async function createPlan(
    viewer: Viewer,
    credential: Credential,
    input: PreviewInput,
    undoOf: string | null,
  ): Promise<BotTicketPreview> {
    const checked = await checkedEdit(viewer, input.ticketKey, input.expectedVersion, input.changes);
    if (!checked.diff.length) throw new AppError(400, "validation_failed", "The plan has no changes");
    const id = randomUUID();
    const executionToken = issueToken("yte");
    const expiresAt = Math.min(credential.expires_at, Date.now() + PLAN_TTL);
    const diff = JSON.stringify(checked.diff);
    const revision = createHash("sha256")
      .update(
        JSON.stringify([
          id,
          viewer.id,
          viewer.yourspaceSubject,
          BOT_TICKET_CLIENT,
          credential.id,
          checked.ticketId,
          checked.ticketKey,
          input.expectedVersion,
          checked.diff,
          undoOf,
          expiresAt,
        ]),
      )
      .digest("base64url");
    await db
      .prepare(
        `INSERT INTO bot_ticket_plans (id,user_id,subject,client,credential_id,ticket_id,ticket_key,
        expected_version,diff,revision,undo_of,execution_hash,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        viewer.id,
        viewer.yourspaceSubject,
        BOT_TICKET_CLIENT,
        credential.id,
        checked.ticketId,
        checked.ticketKey,
        input.expectedVersion,
        diff,
        revision,
        undoOf,
        hash(EXECUTION_AUDIENCE, executionToken),
        expiresAt,
      );
    const row = (await getPlan.get(id)) as PlanRow;
    return { plan: await toPlan(row), executionToken, confirmationPath: `/integrations/ys-ai/ticket-plans/${id}` };
  }

  const confirm = db.transaction(async (viewer: Viewer, id: string, revision: string): Promise<BotTicketPlan> => {
    const row = await ownedPlan(id, viewer);
    if (row.revision !== revision) throw conflict("The revision does not match the stored plan");
    const now = Date.now();
    if (row.applied_version !== null || row.expires_at <= now || !(await active(row, now)))
      throw conflict("This plan cannot be confirmed");
    await revalidate(viewer, row);
    if (row.confirmed_at === null) {
      await db
        .prepare("UPDATE bot_ticket_plans SET confirmed_at=?,confirmed_revision=? WHERE id=?")
        .run(now, revision, row.id);
      await recordSecurityEvent(db, viewer, "integration.bot_tickets.confirm", {
        client: BOT_TICKET_CLIENT,
        planId: row.id,
      });
    }
    return await toPlan({ ...row, confirmed_at: row.confirmed_at ?? now, confirmed_revision: revision }, now);
  });

  const apply = db.transaction(async (id: string, token: string, key: string) => {
    const now = Date.now();
    const row = (await db
      .prepare("SELECT * FROM bot_ticket_plans WHERE id=? AND execution_hash=?")
      .get(id, hash(EXECUTION_AUDIENCE, token))) as PlanRow | undefined;
    if (!row || row.expires_at <= now || !(await active(row, now))) throw unauthorized();
    const viewer = await getUser(row.user_id);
    if (!linked(viewer) || viewer.yourspaceSubject !== row.subject || row.client !== BOT_TICKET_CLIENT)
      throw unauthorized();
    if (row.confirmed_revision !== row.revision) throw conflict("The plan must be confirmed in YourTask first");
    const idempotencyHash = hash("bot-ticket-idempotency", key);
    if (row.applied_version !== null) {
      if (row.idempotency_hash !== idempotencyHash) throw conflict("The plan was already applied with another key");
      await checkReadable(viewer, row);
      return { operation: receipt(row, row.applied_version), actorId: null };
    }
    if (
      await db
        .prepare("SELECT 1 FROM bot_ticket_plans WHERE user_id=? AND client=? AND idempotency_hash=?")
        .get(viewer.id, BOT_TICKET_CLIENT, idempotencyHash)
    )
      throw conflict("This idempotency key was already used for another plan");
    if (
      row.undo_of &&
      (await db
        .prepare("SELECT 1 FROM bot_ticket_plans WHERE undo_of=? AND applied_version IS NOT NULL")
        .get(row.undo_of))
    )
      throw conflict("The original operation was already undone");
    await revalidate(viewer, row);
    const ticket = await tickets.update(viewer, row.ticket_id, { version: row.expected_version, ...planChanges(row) });
    await db
      .prepare("UPDATE bot_ticket_plans SET applied_version=?,idempotency_hash=? WHERE id=?")
      .run(ticket.version, idempotencyHash, row.id);
    await recordSecurityEvent(db, viewer, "integration.bot_tickets.apply", {
      client: BOT_TICKET_CLIENT,
      planId: row.id,
      undoOf: row.undo_of,
    });
    return { operation: receipt(row, ticket.version), actorId: viewer.id };
  });

  app.post(
    BOT_TICKET_CREDENTIALS,
    {
      schema: {
        tags,
        summary: "Issue or rotate your own Bot ticket preview key",
        response: { 201: credentialSchema, ...problemResponses },
      },
    },
    async (request, reply) => reply.code(201).send(await issue.immediate(sessionViewer(request))),
  );

  app.delete(
    BOT_TICKET_CREDENTIALS,
    {
      schema: {
        tags,
        summary: "Revoke your Bot ticket preview key and outstanding execution grants",
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      await revoke.immediate(sessionViewer(request));
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { key: string } }>(
    `${BOT_TICKET_CONTEXT}/:key`,
    {
      schema: {
        tags,
        security: previewAuth,
        summary: "Read a ticket's expected version for an edit preview",
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string", minLength: 1, maxLength: 64 } },
        },
        response: {
          200: {
            type: "object",
            required: ["ticketKey", "version"],
            properties: { ticketKey: tokenText, version: versionSchema },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const { viewer } = await previewViewer(request);
      const { row, acc } = await tickets.load(viewer, request.params.key);
      tickets.requireRight(acc, "edit");
      return { ticketKey: row.key, version: row.version };
    },
  );

  app.post<{ Body: PreviewInput }>(
    BOT_TICKET_PLANS,
    {
      preValidation: async (request) => {
        onlyKeys(request.body, ["ticketKey", "expectedVersion", "changes"]);
        onlyKeys(request.body?.changes, BOT_TICKET_FIELDS);
      },
      schema: {
        tags,
        security: previewAuth,
        summary: "Create an immutable ticket edit preview without saving the ticket",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["ticketKey", "expectedVersion", "changes"],
          properties: {
            ticketKey: { type: "string", minLength: 1, maxLength: 64 },
            expectedVersion: versionSchema,
            changes: {
              type: "object",
              additionalProperties: false,
              minProperties: 1,
              properties: {
                title: { ...nameSchema, maxLength: 500 },
                description: { type: "string", maxLength: 100_000 },
                priority: { type: "string", enum: PRIORITIES },
              },
            },
          },
        },
        response: { 201: previewSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const preview = await db
        .transaction(async () => {
          const { viewer, credential } = await previewViewer(request);
          return await createPlan(viewer, credential, request.body, null);
        })
        .immediate();
      return reply.code(201).send(preview);
    },
  );

  app.get<{ Params: { id: string } }>(
    `${BOT_TICKET_PLANS}/:id`,
    {
      schema: {
        tags,
        security: previewAuth,
        summary: "Read a plan from your own account",
        params: idParams,
        response: { 200: planSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { viewer } = await previewViewer(request);
      const row = await ownedPlan(request.params.id, viewer);
      await checkReadable(viewer, row);
      return await toPlan(row);
    },
  );

  app.get<{ Params: { id: string } }>(
    `${BOT_TICKET_BROWSER_PLANS}/:id`,
    {
      schema: {
        tags,
        summary: "Review your own immutable plan in the browser",
        params: idParams,
        response: { 200: planSchema, ...problemResponses },
      },
    },
    async (request) => {
      const viewer = sessionViewer(request);
      const row = await ownedPlan(request.params.id, viewer);
      await checkReadable(viewer, row);
      return await toPlan(row);
    },
  );

  app.post<{ Params: { id: string }; Body: { revision: string } }>(
    `${BOT_TICKET_BROWSER_PLANS}/:id/confirm`,
    {
      preValidation: async (request) => onlyKeys(request.body, ["revision"]),
      schema: {
        tags,
        summary: "Confirm your own plan revision using a browser session and CSRF",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["revision"],
          properties: { revision: { type: "string", minLength: 1, maxLength: 64 } },
        },
        response: { 200: planSchema, ...problemResponses },
      },
    },
    async (request) => await confirm.immediate(sessionViewer(request), request.params.id, request.body.revision),
  );

  app.post<{ Params: { id: string } }>(
    `${BOT_TICKET_PLANS}/:id/apply`,
    {
      schema: {
        tags,
        security: executionAuth,
        summary: "Apply exactly one confirmed plan with its execution grant and idempotency key",
        params: idParams,
        headers: {
          type: "object",
          required: ["idempotency-key"],
          properties: { "idempotency-key": { type: "string", pattern: "^[A-Za-z0-9._:-]{1,128}$" } },
        },
        response: { 200: operationSchema, ...problemResponses },
      },
    },
    async (request) => {
      if (request.body !== undefined) throw new AppError(400, "validation_failed", "Apply accepts no request body");
      const { operation, actorId } = await apply.immediate(
        request.params.id,
        bearer(request, "yte"),
        request.headers["idempotency-key"] as string,
      );
      if (actorId) ticketsChanged(db, actorId);
      return operation;
    },
  );

  app.post<{ Params: { id: string } }>(
    `${BOT_TICKET_OPERATIONS}/:id/undo/preview`,
    {
      schema: {
        tags,
        security: previewAuth,
        summary: "Create a separately confirmable plan to undo your own operation",
        params: idParams,
        response: { 201: previewSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const preview = await db
        .transaction(async () => {
          const { viewer, credential } = await previewViewer(request);
          const row = await ownedPlan(request.params.id, viewer);
          if (row.applied_version === null || row.undo_of) throw conflict("Only an applied edit can be undone");
          return await createPlan(
            viewer,
            credential,
            {
              ticketKey: row.ticket_id,
              expectedVersion: row.applied_version,
              changes: Object.fromEntries(diffOf(row).map(({ field, before }) => [field, before])),
            },
            row.id,
          );
        })
        .immediate();
      return reply.code(201).send(preview);
    },
  );
};
