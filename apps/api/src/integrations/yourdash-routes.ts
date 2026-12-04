import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { readDelegationPublicKey, yourDashViewerSubject, yourDashWorkViewerSubject } from "../auth/delegation.js";
import { eq } from "drizzle-orm";
import { orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import { isAbsenceType } from "../tickets/absence.js";
import { projectTicketHistory } from "../tickets/comments.js";
import { ticketService } from "../tickets/service.js";
import { tqlService } from "../tickets/tql.js";
import { AppError, problemResponses } from "../errors.js";
import { listYourDashPeople } from "./yourdash-people.js";

const group = {
  type: "object",
  required: ["id", "name"],
  properties: { id: { type: "string" }, name: { type: "string" } },
} as const;

const person = {
  type: "object",
  required: ["id", "subject", "name", "wipLimit", "teams", "guilds"],
  properties: {
    id: { type: "string" },
    subject: { type: "string" },
    name: { type: "string" },
    wipLimit: { type: ["integer", "null"] },
    teams: { type: "array", items: group },
    guilds: { type: "array", items: group },
  },
} as const;

export const yourDashRoutes: FastifyPluginAsync<{ db: Database; publicKey: string; keyPrefix: string }> = async (
  app,
  { db, publicKey, keyPrefix },
) => {
  const key = publicKey ? readDelegationPublicKey(publicKey) : null;
  app.get(
    "/api/v1/integrations/yourdash/people",
    {
      schema: {
        tags: ["integrations"],
        summary: "People in the YourDash viewer's managed feature teams and guilds",
        security: [{ yourDashDelegation: [] }],
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: person } } },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!key) throw new AppError(503, "integration_unavailable", "YourDash delegation is not configured");
      const subject = yourDashViewerSubject(request.headers.authorization, key);
      if (!subject) {
        reply.header("WWW-Authenticate", 'Bearer realm="YourDash"');
        throw new AppError(401, "unauthenticated", "A valid YourDash delegation assertion is required");
      }
      const result = listYourDashPeople(db, subject);
      if (!result) throw new AppError(403, "forbidden", "Viewer is not available in YourTask");
      return result;
    },
  );
  const tickets = ticketService(db, keyPrefix);
  const tql = tqlService(db, tickets);
  const directory = orm(db);

  function workViewer(request: FastifyRequest, reply: FastifyReply) {
    reply.header("Cache-Control", "no-store");
    if (!key) throw new AppError(503, "integration_unavailable", "YourDash delegation is not configured");
    const subject = yourDashWorkViewerSubject(request.headers.authorization, key);
    if (!subject) {
      reply.header("WWW-Authenticate", 'Bearer realm="YourDash"');
      throw new AppError(401, "unauthenticated", "A valid YourDash work delegation assertion is required");
    }
    const viewer = directory.select().from(users).where(eq(users.yourspaceSubject, subject)).get();
    if (!viewer || viewer.isTest || viewer.deactivatedAt !== null)
      throw new AppError(403, "forbidden", "Viewer is not available in YourTask");
    return viewer;
  }

  const loose = { type: "object", additionalProperties: true } as const;
  const response = { 200: loose, ...problemResponses };
  const security = [{ yourDashDelegation: [] }];
  app.get<{ Querystring: { q: string; spaceId?: string; limit?: number; offset?: number } }>(
    "/api/v1/integrations/yourdash/tickets",
    {
      schema: {
        tags: ["integrations"],
        summary: "TQL ticket results with the delegated YourDash viewer’s YourTask permissions",
        security,
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["q"],
          properties: {
            q: { type: "string", maxLength: 4000 },
            spaceId: { type: "string", maxLength: 64 },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
        response,
      },
    },
    (request, reply) => tql.search(workViewer(request, reply), request.query),
  );

  const params = {
    type: "object",
    required: ["key"],
    properties: { key: { type: "string", maxLength: 64 } },
  } as const;
  app.get<{ Params: { key: string } }>(
    "/api/v1/integrations/yourdash/tickets/:key",
    {
      schema: {
        tags: ["integrations"],
        summary: "Ticket details for the delegated viewer",
        params,
        security,
        response,
      },
    },
    (request, reply) => tickets.get(workViewer(request, reply), request.params.key),
  );
  app.get<{ Params: { key: string } }>(
    "/api/v1/integrations/yourdash/tickets/:key/history",
    {
      schema: {
        tags: ["integrations"],
        summary: "Ticket change history for the delegated viewer",
        params,
        security,
        response,
      },
    },
    (request, reply) => projectTicketHistory(db, tickets, workViewer(request, reply), request.params.key),
  );
  app.get<{ Params: { key: string } }>(
    "/api/v1/integrations/yourdash/tickets/:key/status-history",
    {
      schema: {
        tags: ["integrations"],
        summary: "Ticket status periods for the delegated viewer",
        params,
        security,
        response,
      },
    },
    (request, reply) => {
      const viewer = workViewer(request, reply);
      const { row } = tickets.load(viewer, request.params.key);
      const historyIncomplete = row.history_incomplete === 1;
      const items = isAbsenceType(row.type_id) || historyIncomplete ? [] : tickets.history.statusPeriods(row.id);
      return { key: row.key, items, ...(historyIncomplete ? { historyIncomplete } : {}) };
    },
  );
};
