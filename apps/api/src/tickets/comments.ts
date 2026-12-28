import { json } from "../ticket-types/common.js";
import type { FastifyPluginAsync } from "fastify";
import { writeDescriptionSection, type HistoryValue } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { problemResponses } from "../errors.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import { personRefSchema } from "../directory/common.js";
import { ABSENCE_REASON, canReadAbsenceReason, isAbsenceType } from "./absence.js";
import { historyService } from "./history.js";
import { ticketService } from "./service.js";
import { createCommentService } from "./comment-service.js";

export function commentService(db: Database, keyPrefix: string) {
  return createCommentService(db, keyPrefix, ticketService(db, keyPrefix));
}

const commentSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    ticketId: { type: "string" },
    author: { anyOf: [personRefSchema, { type: "null" }] },
    authorName: { type: "string" },
    body: { type: "string", description: "Markdown; empty when deleted" },
    createdAt: { type: "string" },
    editedAt: { type: ["string", "null"] },
    deleted: { type: "boolean" },
    mentions: {
      type: "object",
      properties: {
        people: {
          type: "array",
          items: {
            type: "object",
            properties: { login: { type: "string" }, id: { type: "string" }, name: { type: "string" } },
          },
        },
        tickets: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: { type: "string" },
              title: { type: "string" },
              statusName: { type: ["string", "null"] },
            },
          },
        },
      },
    },
    createdTicket: {
      anyOf: [
        {
          type: "object",
          properties: {
            key: { type: "string" },
            title: { type: "string" },
            statusName: { type: ["string", "null"] },
            category: { type: ["string", "null"] },
          },
        },
        { type: "null" },
      ],
    },
    canEdit: { type: "boolean" },
    canDelete: { type: "boolean" },
  },
} as const;

const historySchema = {
  type: "object",
  properties: {
    id: { type: "integer" },
    at: { type: "string" },
    actor: { anyOf: [personRefSchema, { type: "null" }] },
    actorName: { type: ["string", "null"] },
    source: { type: "string", enum: ["person", "system", "rule", "assistant"] },
    sourceDetail: { type: ["string", "null"] },
    field: { type: "string" },
    fieldLabel: { type: ["string", "null"] },
    from: { anyOf: [{ type: "object", additionalProperties: true }, { type: "null" }] },
    to: { anyOf: [{ type: "object", additionalProperties: true }, { type: "null" }] },
  },
} as const;

const keyParams = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", maxLength: 64 } },
} as const;
const idParams = { type: "object", required: ["id"], properties: { id: { type: "string", maxLength: 64 } } } as const;
/** Записи журнала, ссылающиеся на другой тикет: raw — его id. */
const LINK_FIELDS = new Set(["parents", "children", "links", "mergedFrom", "mergedInto"]);
const SPREADSHEET_FORMULA_PREFIX = /^\s*[=+\-@\t\r]/u;

/** Keep exported values as text when a spreadsheet could otherwise interpret them as formulas. */
export function spreadsheetSafeCsvCell(value: unknown) {
  const text = String(value ?? "");
  const safe = SPREADSHEET_FORMULA_PREFIX.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

const bodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["body"],
  properties: { body: { type: "string", maxLength: 50_000 } },
} as const;

export async function projectTicketHistory(
  db: Database,
  tickets: ReturnType<typeof ticketService>,
  viewer: UserRow,
  key: string,
) {
  const history = historyService(db);
  const { row, acc } = await tickets.load(viewer, key);
  // Маска полей и недоступные связанные тикеты действуют и в журнале (R-2.20, R-2.17).
  const masked = await tickets.access.maskedFields(acc.profiles);
  if (isAbsenceType(row.type_id) && !(await canReadAbsenceReason(db, viewer, row.id, acc.rights)))
    masked.add(ABSENCE_REASON);
  // The old journal is never rewritten. Each absorbed journal keeps its original access masks.
  const aliases = (await db.prepare("SELECT source_id FROM ticket_redirects WHERE target_id = ?").all(row.id)) as {
    source_id: string;
  }[];
  const sections = json<Record<string, string>>(row.description_sections, {});
  const redactSections = (
    entry: Awaited<ReturnType<typeof history.list>>[number],
    hidden: Set<string>,
    mapping: Record<string, string>,
  ) => {
    if (entry.field !== "description") return entry;
    const redact = (value: HistoryValue | null) => {
      if (!value) return null;
      let text = String(value.raw ?? value.text ?? "");
      for (const [key, heading] of Object.entries(mapping))
        if (hidden.has(key)) text = writeDescriptionSection(text, heading, "");
      return { raw: text, text };
    };
    return { ...entry, from: redact(entry.from), to: redact(entry.to) };
  };
  const items = (await history.list(row.id))
    .map((entry) => redactSections(entry, masked, sections))
    .filter((entry) => !(entry.field.startsWith("values.") && masked.has(entry.field.slice(7))));
  for (const alias of aliases) {
    const sourceAccess = await tickets.access.evaluate(viewer, alias.source_id);
    if (sourceAccess.level !== "full") continue;
    const sourceMasks = await tickets.access.maskedFields(sourceAccess.profiles);
    const sourceRow = (await db
      .prepare("SELECT description_sections FROM tickets WHERE id=?")
      .get(alias.source_id)) as { description_sections: string };
    const sourceSections = json<Record<string, string>>(sourceRow.description_sections, {});
    items.push(
      ...(await history.list(alias.source_id))
        .map((entry) => redactSections(entry, new Set([...sourceMasks, ...masked]), sourceSections))
        .filter(
          (entry) =>
            !(
              entry.field.startsWith("values.") &&
              (sourceMasks.has(entry.field.slice(7)) || masked.has(entry.field.slice(7)))
            ),
        ),
    );
  }
  items.sort((a, b) => b.id - a.id);
  const linked = items
    .filter((entry) => LINK_FIELDS.has(entry.field))
    .flatMap((entry) => [entry.from?.raw, entry.to?.raw])
    .filter((raw): raw is string => typeof raw === "string");
  const accs = await tickets.access.evaluateMany(viewer, linked);
  const hide = (value: HistoryValue | null) =>
    value && typeof value.raw === "string" && (accs.get(value.raw)?.level ?? "none") === "none"
      ? { raw: null, text: "" }
      : value;
  return {
    items: items.map((entry) =>
      LINK_FIELDS.has(entry.field) ? { ...entry, from: hide(entry.from), to: hide(entry.to) } : entry,
    ),
  };
}

export const historyRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (
  app,
  { db, keyPrefix },
) => {
  const tickets = ticketService(db, keyPrefix);
  const history = historyService(db);
  const comments = commentService(db, keyPrefix);
  const tags = ["history"];

  app.get(
    "/api/v1/tickets/:key/history",
    {
      schema: {
        tags,
        summary: "Append-only change log of a ticket: who, when, what, from, to, source",
        description: "There is no way to change or delete an entry: neither in the API nor in the database.",
        params: keyParams,
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: historySchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      return await projectTicketHistory(db, tickets, viewer, (request.params as { key: string }).key);
    },
  );

  app.get(
    "/api/v1/tickets/:key/status-history",
    {
      schema: {
        tags,
        summary: "Status sequence with dates, for flow metrics (JSON or CSV)",
        params: keyParams,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { format: { type: "string", enum: ["json", "csv"], default: "json" } },
        },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const { row: ticket, acc } = await tickets.load(auth.user, (request.params as { key: string }).key);
      const historyIncomplete = ticket.history_incomplete === 1;
      const periods = isAbsenceType(ticket.type_id) || historyIncomplete ? [] : await history.statusPeriods(ticket.id);
      if ((request.query as { format: string }).format !== "csv")
        return { key: ticket.key, items: periods, ...(historyIncomplete ? { historyIncomplete } : {}) };
      // Выгрузка — отдельное право; каждый экспорт пишется в журнал безопасности (R-2.20, R-3.2).
      tickets.requireRight(acc, "export");
      await tickets.access.log(auth.user, "export.status_history", { key: ticket.key, format: "csv" });
      const csv = [
        ["key", "status", "category", "outcome", "entered_at", "left_at", "by"].join(","),
        ...periods.map((period) =>
          [ticket.key, period.name, period.category, period.outcome, period.enteredAt, period.leftAt, period.actorName]
            .map(spreadsheetSafeCsvCell)
            .join(","),
        ),
      ].join("\n");
      if (historyIncomplete) reply.header("X-YourTask-History-Incomplete", "true");
      return reply
        .type("text/csv; charset=utf-8")
        .header("Content-Disposition", `attachment; filename="${ticket.key}-statuses.csv"`)
        .send(`${csv}\n`);
    },
  );

  app.get(
    "/api/v1/tickets/:key/mentions",
    {
      schema: {
        tags,
        summary: "Mentions in the ticket description, resolved for the viewer: people by @login and tickets by key",
        params: keyParams,
        response: {
          200: {
            type: "object",
            additionalProperties: true,
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const ticket = await tickets.get(viewer, (request.params as { key: string }).key);
      return await comments.mentions(viewer, ticket.description);
    },
  );

  const one = { 200: commentSchema, ...problemResponses };

  app.get(
    "/api/v1/tickets/:key/comments",
    {
      schema: {
        tags: ["comments"],
        summary: "Comments of a ticket, oldest first",
        params: keyParams,
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: commentSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({
      items: await comments.list(requireAuth(request).user, (request.params as { key: string }).key),
    }),
  );

  app.post(
    "/api/v1/tickets/:key/comments",
    {
      schema: {
        tags: ["comments"],
        summary: "Comment in Markdown; mention people with @login and tickets by key",
        params: keyParams,
        body: bodySchema,
        response: { 201: commentSchema, ...problemResponses },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await comments.create(
            requireAuth(request).user,
            (request.params as { key: string }).key,
            (request.body as { body: string }).body,
          ),
        ),
  );

  app.patch(
    "/api/v1/comments/:id",
    { schema: { tags: ["comments"], summary: "Edit my comment", params: idParams, body: bodySchema, response: one } },
    async (request) =>
      await comments.update(
        requireAuth(request).user,
        (request.params as { id: string }).id,
        (request.body as { body: string }).body,
      ),
  );

  app.delete(
    "/api/v1/comments/:id",
    {
      schema: {
        tags: ["comments"],
        summary: "Delete a comment: mine, or any as superadmin. A placeholder stays in the thread.",
        params: idParams,
        response: one,
      },
    },
    async (request) => await comments.remove(requireAuth(request).user, (request.params as { id: string }).id),
  );

  app.post(
    "/api/v1/comments/:id/make-ticket",
    {
      schema: {
        tags: ["comments"],
        summary: "Make a task from a comment: it links back to the comment, the comment shows its status",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["title"],
          properties: {
            title: { type: "string", minLength: 1, maxLength: 500, pattern: "\\S" },
            assigneeId: { type: ["string", "null"], maxLength: 64 },
            typeId: { type: "string", maxLength: 64 },
          },
        },
        response: {
          201: { type: "object", properties: { comment: commentSchema, ticketKey: { type: "string" } } },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      const { user } = requireAuth(request);
      const result = await comments.makeTicket(
        user,
        (request.params as { id: string }).id,
        request.body as { title: string; assigneeId?: string | null; typeId?: string },
      );
      return reply.code(201).send(result);
    },
  );
};
