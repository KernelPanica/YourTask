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
    (request, reply) => {
      const viewer = workViewer(request, reply);
      const result = tql.search(viewer, request.query);
      const fullItems = result.items.filter((item) => !item.titleOnly);
      if (!fullItems.length) return result;

      const ids = fullItems.map((item) => item.id);
      const marks = ids.map(() => "?").join(",");
      const rows = db
        .prepare(
          `SELECT t.id, t.start_date, t.end_date, t.history_incomplete, s.name AS status_name
         FROM tickets t JOIN scheme_statuses s ON s.id = t.status_id
         WHERE t.id IN (${marks})`,
        )
        .all(...ids) as {
        id: string;
        start_date: string | null;
        end_date: string | null;
        history_incomplete: number;
        status_name: string;
      }[];
      const byId = new Map(rows.map((row) => [row.id, row]));
      const historyRows = db
        .prepare(
          `SELECT ticket_id, at, to_value FROM ticket_history
         WHERE field = 'status' AND ticket_id IN (${marks}) ORDER BY ticket_id, id`,
        )
        .all(...ids) as { ticket_id: string; at: number; to_value: string | null }[];
      const histories = new Map<string, { at: number; category: string }[]>();
      for (const row of historyRows) {
        if (!row.to_value) continue;
        let category = "";
        try {
          const value = JSON.parse(row.to_value) as { raw?: { category?: unknown } };
          if (typeof value.raw?.category === "string") category = value.raw.category;
        } catch {
          continue;
        }
        const periods = histories.get(row.ticket_id) ?? [];
        periods.push({ at: row.at, category });
        histories.set(row.ticket_id, periods);
      }

      return {
        ...result,
        items: result.items.map((item) => {
          if (item.titleOnly) return item;
          const row = byId.get(item.id);
          const historyIncomplete = row?.history_incomplete === 1;
          const periods = historyIncomplete || isAbsenceType(item.typeId) ? [] : (histories.get(item.id) ?? []);
          const startedAt = periods.find((period) => period.category === "in_progress")?.at;
          const doneAt =
            startedAt === undefined
              ? undefined
              : periods.find((period) => period.category === "done" && period.at >= startedAt)?.at;
          return {
            ...item,
            timeline: {
              statusName: row?.status_name ?? null,
              startDate: row?.start_date ?? null,
              endDate: row?.end_date ?? null,
              observedStart: startedAt === undefined ? null : new Date(startedAt).toISOString(),
              observedEnd: doneAt === undefined ? null : new Date(doneAt).toISOString(),
              historyIncomplete,
            },
          };
        }),
      };
    },
  );

  app.get<{ Querystring: { q: string; limit: number; offset: number } }>(
    "/api/v1/integrations/yourdash/activity-tickets",
    {
      schema: {
        tags: ["integrations"],
        summary: "Bounded activity projections with the delegated viewer's ticket and history permissions",
        security,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            q: { type: "string", maxLength: 4000, default: "" },
            limit: { type: "integer", minimum: 1, maximum: 20, default: 20 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
        response,
      },
    },
    (request, reply) => {
      const viewer = workViewer(request, reply);
      const result = tql.search(viewer, request.query);
      return {
        total: result.total,
        items: result.items.map((summary) => {
          if (summary.titleOnly) return { key: summary.key, titleOnly: true };
          try {
            // These are the same projections as the existing detail/history routes.
            const ticket = tickets.get(viewer, summary.key);
            const journal = projectTicketHistory(db, tickets, viewer, summary.key);
            const { row } = tickets.load(viewer, summary.key);
            const historyIncomplete = row.history_incomplete === 1;
            return {
              key: summary.key,
              titleOnly: false,
              detail: {
                key: ticket.key,
                title: ticket.title,
                typeId: ticket.typeId,
                statusId: ticket.statusId,
                startDate: ticket.startDate,
                endDate: ticket.endDate,
                outcome: ticket.outcome,
                cancelReason: Boolean(ticket.cancelReason),
                updatedAt: ticket.updatedAt,
                historyIncomplete,
                people: { assignees: ticket.people.assignees.map(({ id }) => ({ id })) },
              },
              history: {
                // Retain every timestamp so the consumer can detect changes after detail.updatedAt.
                items: journal.items.map((entry) => ({
                  id: entry.id,
                  at: entry.at,
                  field: entry.field,
                  ...(entry.field === "people.assignees"
                    ? { to: entry.to === null ? null : { raw: entry.to.raw } }
                    : {}),
                })),
              },
              status: {
                items: isAbsenceType(row.type_id) || historyIncomplete ? [] : tickets.history.statusPeriods(row.id),
                ...(historyIncomplete ? { historyIncomplete } : {}),
              },
            };
          } catch (error) {
            if (!(error instanceof AppError) || ![403, 404].includes(error.status)) throw error;
            // Access can be reduced after search, so omit all ticket content in that case.
            return { key: summary.key, titleOnly: false };
          }
        }),
      };
    },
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
