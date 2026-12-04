import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { accessService } from "./access/service.js";
import { requireAuth, type UserRow } from "./auth/sessions.js";
import type { Database } from "./db/index.js";
import { visibleSql } from "./directory/common.js";
import { AppError, problemResponses } from "./errors.js";
import { requireVisibleSpace } from "./spaces/routes.js";

interface Source {
  id: string;
  key: string;
  title: string;
  category: string;
}
interface Pin extends Source {
  pin_id: string;
  pinned_at: number;
}
const keySchema = { type: "string", minLength: 1, maxLength: 64 } as const;
const params = { type: "object", required: ["id"], properties: { id: keySchema, ticketKey: keySchema } } as const;
const itemSchema = {
  type: "object",
  required: ["id", "ticketKey", "title", "pinnedAt", "canManage"],
  properties: {
    id: keySchema,
    ticketKey: keySchema,
    title: { type: "string" },
    pinnedAt: { type: "string" },
    canManage: { type: "boolean" },
  },
} as const;

/** Permanent references to completed source tickets; all content is read live under existing ACLs. */
export const milestoneRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const access = accessService(db);
  function source(viewer: UserRow, spaceId: string, key: string): Source {
    requireVisibleSpace(db, viewer, spaceId);
    const row = db
      .prepare(
        `SELECT t.id, t.key, t.title, s.category FROM tickets t
      JOIN scheme_statuses s ON s.id = t.status_id
      WHERE t.key = ? AND t.space_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}`,
      )
      .get(key.toUpperCase(), spaceId) as Source | undefined;
    if (!row || access.evaluate(viewer, row.id).level !== "full")
      throw new AppError(404, "not_found", "Ticket not found");
    return row;
  }
  function requireManager(viewer: UserRow, row: Source) {
    if (!access.canManageMilestone(viewer, row.id))
      throw new AppError(403, "forbidden", "Only a PM with permission for this ticket can change milestones");
  }
  const item = (viewer: UserRow, row: Pin) => ({
    id: row.pin_id,
    ticketKey: row.key,
    title: row.title,
    pinnedAt: new Date(row.pinned_at).toISOString(),
    canManage: access.canManageMilestone(viewer, row.id),
  });
  const url = "/api/v1/spaces/:id/milestones";
  app.get(
    url,
    {
      schema: {
        tags: ["spaces"],
        summary: "Permanent milestones visible in this space",
        params,
        querystring: { type: "object", properties: { ticketKey: keySchema } },
        response: {
          200: {
            type: "object",
            required: ["items", "canManage"],
            properties: {
              items: { type: "array", items: itemSchema },
              canManage: { type: "boolean" },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { id } = request.params as { id: string };
      requireVisibleSpace(db, viewer, id);
      const { ticketKey } = request.query as { ticketKey?: string };
      const selected = ticketKey ? source(viewer, id, ticketKey) : undefined;
      const ctx = access.context(viewer);
      const rows = db
        .prepare(
          `SELECT t.id, t.key, t.title, s.category, m.id AS pin_id, m.pinned_at
      FROM space_milestones m JOIN tickets t ON t.id = m.ticket_id JOIN scheme_statuses s ON s.id = t.status_id
      WHERE m.space_id = ? AND t.space_id = m.space_id AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
      ORDER BY m.pinned_at DESC, m.id`,
        )
        .all(id) as Pin[];
      const permissions = access.evaluateMany(
        viewer,
        rows.map((row) => row.id),
        ctx,
      );
      return {
        items: rows
          .filter((row) => (!selected || row.id === selected.id) && permissions.get(row.id)?.level === "full")
          .map((row) => item(viewer, row)),
        canManage: selected
          ? access.canManageMilestone(viewer, selected.id, ctx)
          : ctx.superadmin ||
            ctx.grants.some(
              (grant) => grant.profileId === "profile-team-pm" && (!grant.spaceId || grant.spaceId === id),
            ),
      };
    },
  );
  app.post(
    url,
    {
      schema: {
        tags: ["spaces"],
        summary: "Pin a completed source ticket (PM)",
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["ticketKey"],
          properties: { ticketKey: keySchema },
        },
        response: { 200: itemSchema, 201: itemSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const viewer = requireAuth(request).user;
      const { id } = request.params as { id: string };
      const { ticketKey } = request.body as { ticketKey: string };
      const result = db.transaction(() => {
        const row = source(viewer, id, ticketKey);
        requireManager(viewer, row);
        if (row.category !== "done")
          throw new AppError(400, "validation_failed", "Only tickets in the Done category can be pinned");
        const existing = db
          .prepare("SELECT id AS pin_id, pinned_at FROM space_milestones WHERE space_id = ? AND ticket_id = ?")
          .get(id, row.id) as { pin_id: string; pinned_at: number } | undefined;
        if (existing) return { created: false, value: item(viewer, { ...row, ...existing }) };
        const pin = { pin_id: randomUUID(), pinned_at: Date.now() };
        db.prepare(
          "INSERT INTO space_milestones (id, space_id, ticket_id, pinned_by, pinned_at) VALUES (?, ?, ?, ?, ?)",
        ).run(pin.pin_id, id, row.id, viewer.id, pin.pinned_at);
        return { created: true, value: item(viewer, { ...row, ...pin }) };
      })();
      return reply.code(result.created ? 201 : 200).send(result.value);
    },
  );
  app.delete(
    `${url}/:ticketKey`,
    {
      schema: {
        tags: ["spaces"],
        summary: "Unpin a milestone (PM)",
        params: { ...params, required: ["id", "ticketKey"] },
        response: problemResponses,
      },
    },
    async (request, reply) => {
      const viewer = requireAuth(request).user;
      const { id, ticketKey } = request.params as { id: string; ticketKey: string };
      db.transaction(() => {
        const row = source(viewer, id, ticketKey);
        requireManager(viewer, row);
        db.prepare("DELETE FROM space_milestones WHERE space_id = ? AND ticket_id = ?").run(id, row.id);
      })();
      return reply.code(204).send();
    },
  );
};
