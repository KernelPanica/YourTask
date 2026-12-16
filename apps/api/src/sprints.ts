import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { accessService } from "./access/service.js";
import { requireAuth, type UserRow } from "./auth/sessions.js";
import { boardService } from "./boards/service.js";
import type { Database } from "./db/index.js";
import { visibleSql } from "./directory/common.js";
import { AppError } from "./errors.js";

interface SprintRow {
  id: string;
  board_id: string;
  name: string;
  goal: string;
  start_date: string | null;
  end_date: string | null;
  state: "planned" | "active" | "closed";
  started_at: number | null;
  closed_at: number | null;
}
interface TicketRow {
  id: string;
  key: string;
  title: string;
  status_name: string;
  category: string;
}
interface SprintInput {
  name: string;
  goal?: string;
  startDate?: string | null;
  endDate?: string | null;
}
const key = { type: "string", minLength: 1, maxLength: 64 } as const;
const fields = {
  name: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
  goal: { type: "string", maxLength: 4000 },
  startDate: { type: ["string", "null"], format: "date" },
  endDate: { type: ["string", "null"], format: "date" },
} as const;

/** Sprint membership and closing history belong to one board; ticket content always follows live ACLs. */
export const sprintRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (app, { db, keyPrefix }) => {
  const boards = boardService(db, keyPrefix);
  const access = accessService(db);
  const base = "/api/v1/boards/:id/sprints";
  function manager(viewer: UserRow, boardId: string) {
    const board = boards.get(viewer, boardId);
    const ctx = access.context(viewer);
    return (
      ctx.superadmin ||
      (board.canEdit &&
        ctx.grants.some(
          (g) =>
            g.profileId === "profile-team-pm" &&
            (!g.spaceId || (board.owner.kind === "space" && g.spaceId === board.owner.spaceId)),
        ))
    );
  }
  function manage(viewer: UserRow, boardId: string) {
    if (!manager(viewer, boardId))
      throw new AppError(403, "forbidden", "Only a PM with board configuration permission can manage sprints");
  }
  function load(viewer: UserRow, boardId: string, sprintId: string) {
    boards.get(viewer, boardId);
    const row = db.prepare("SELECT * FROM board_sprints WHERE id = ? AND board_id = ?").get(sprintId, boardId) as
      | SprintRow
      | undefined;
    if (!row) throw new AppError(404, "not_found", "Sprint not found");
    return row;
  }
  function tickets(viewer: UserRow, row: SprintRow): TicketRow[] {
    const sql =
      row.state === "closed"
        ? `SELECT t.id, c.ticket_key AS key, c.title, c.status_name, c.category FROM sprint_closing_tickets c JOIN tickets t ON t.id = c.ticket_id WHERE c.sprint_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}`
        : `SELECT t.id, t.key, t.title, s.name AS status_name, s.category FROM sprint_tickets m JOIN tickets t ON t.id = m.ticket_id JOIN scheme_statuses s ON s.id = t.status_id WHERE m.sprint_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}`;
    const rows = db.prepare(sql).all(row.id) as TicketRow[];
    const rights = access.evaluateMany(
      viewer,
      rows.map((r) => r.id),
    );
    return rows.filter((r) => rights.get(r.id)?.level === "full");
  }
  function scoped(viewer: UserRow, row: SprintRow) {
    manage(viewer, row.board_id);
    // Do not let a board configurator move a different team's work or silently close hidden work.
    const ids = db.prepare("SELECT ticket_id AS id FROM sprint_tickets WHERE sprint_id = ?").all(row.id) as {
      id: string;
    }[];
    if (ids.some((t) => !access.canManageMilestone(viewer, t.id)))
      throw new AppError(403, "forbidden", "PM permission is required for every sprint ticket");
  }
  function output(viewer: UserRow, row: SprintRow, withTickets = true) {
    return {
      id: row.id,
      boardId: row.board_id,
      name: row.name,
      goal: row.goal,
      startDate: row.start_date,
      endDate: row.end_date,
      state: row.state,
      startedAt: row.started_at,
      closedAt: row.closed_at,
      tickets: (withTickets ? tickets(viewer, row) : []).map((t) => ({
        id: t.id,
        key: t.key,
        title: t.title,
        statusName: t.status_name,
        category: t.category,
      })),
    };
  }
  function dates(start: string | null, end: string | null) {
    if (start && end && start > end) throw new AppError(400, "validation_failed", "Sprint end must not precede start");
  }
  const params = { type: "object", required: ["id"], properties: { id: key, sprintId: key, ticketKey: key } } as const;
  app.get<{ Querystring: { include?: string } }>(
    base,
    { schema: { params, querystring: { type: "object", properties: { include: key } } } },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { id } = request.params as { id: string };
      boards.get(viewer, id);
      const rows = db
        .prepare("SELECT * FROM board_sprints WHERE board_id = ? ORDER BY created_at DESC, id")
        .all(id) as SprintRow[];
      const include = request.query.include;
      return {
        items: rows.map((r) => output(viewer, r, !include || include === r.id)),
        canManage: manager(viewer, id),
      };
    },
  );
  app.post(
    base,
    {
      schema: { params, body: { type: "object", additionalProperties: false, required: ["name"], properties: fields } },
    },
    async (request, reply) => {
      const viewer = requireAuth(request).user;
      const { id } = request.params as { id: string };
      manage(viewer, id);
      const body = request.body as SprintInput;
      dates(body.startDate ?? null, body.endDate ?? null);
      const sprintId = randomUUID();
      const now = Date.now();
      db.prepare(
        "INSERT INTO board_sprints (id, board_id, name, goal, start_date, end_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(sprintId, id, body.name.trim(), body.goal ?? "", body.startDate ?? null, body.endDate ?? null, now, now);
      return reply.code(201).send(output(viewer, load(viewer, id, sprintId)));
    },
  );
  app.patch(
    `${base}/:sprintId`,
    { schema: { params, body: { type: "object", additionalProperties: false, properties: fields } } },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { id, sprintId } = request.params as { id: string; sprintId: string };
      return db.transaction(() => {
        const row = load(viewer, id, sprintId);
        scoped(viewer, row);
        if (row.state === "closed") throw new AppError(409, "conflict", "Closed sprints cannot change");
        const body = request.body as Partial<SprintInput>;
        const start = body.startDate === undefined ? row.start_date : body.startDate;
        const end = body.endDate === undefined ? row.end_date : body.endDate;
        dates(start, end);
        db.prepare(
          "UPDATE board_sprints SET name = ?, goal = ?, start_date = ?, end_date = ?, updated_at = ? WHERE id = ?",
        ).run(body.name?.trim() ?? row.name, body.goal ?? row.goal, start, end, Date.now(), sprintId);
        return output(viewer, load(viewer, id, sprintId));
      })();
    },
  );
  app.put(`${base}/:sprintId/tickets/:ticketKey`, { schema: { params } }, async (request) => {
    const viewer = requireAuth(request).user;
    const { id, sprintId, ticketKey } = request.params as { id: string; sprintId: string; ticketKey: string };
    return db.transaction(() => {
      const row = load(viewer, id, sprintId);
      scoped(viewer, row);
      if (row.state === "closed") throw new AppError(409, "conflict", "Closed sprints cannot change");
      const ticket = boards.view(viewer, id).cards.find((t) => t.key === ticketKey.toUpperCase());
      if (!ticket) throw new AppError(404, "not_found", "Ticket must be visible on this board");
      if (!access.canManageMilestone(viewer, ticket.id))
        throw new AppError(403, "forbidden", "PM permission is required for this ticket");
      const other = db
        .prepare(
          "SELECT m.sprint_id FROM sprint_tickets m JOIN board_sprints s ON s.id = m.sprint_id WHERE m.ticket_id = ? AND s.board_id = ? AND s.state <> 'closed' AND s.id <> ?",
        )
        .get(ticket.id, id, sprintId);
      if (other) throw new AppError(409, "conflict", "Ticket already belongs to another open sprint on this board");
      db.prepare("INSERT INTO sprint_tickets (sprint_id, ticket_id) VALUES (?, ?) ON CONFLICT DO NOTHING").run(
        sprintId,
        ticket.id,
      );
      return output(viewer, load(viewer, id, sprintId));
    })();
  });
  app.delete(`${base}/:sprintId/tickets/:ticketKey`, { schema: { params } }, async (request, reply) => {
    const viewer = requireAuth(request).user;
    const { id, sprintId, ticketKey } = request.params as { id: string; sprintId: string; ticketKey: string };
    db.transaction(() => {
      const row = load(viewer, id, sprintId);
      scoped(viewer, row);
      if (row.state === "closed") throw new AppError(409, "conflict", "Closed sprints cannot change");
      db.prepare(
        "DELETE FROM sprint_tickets WHERE sprint_id = ? AND ticket_id IN (SELECT id FROM tickets WHERE key = ?)",
      ).run(sprintId, ticketKey.toUpperCase());
    })();
    return reply.code(204).send();
  });
  app.post(`${base}/:sprintId/start`, { schema: { params } }, async (request) => {
    const viewer = requireAuth(request).user;
    const { id, sprintId } = request.params as { id: string; sprintId: string };
    return db.transaction(() => {
      const row = load(viewer, id, sprintId);
      scoped(viewer, row);
      if (
        row.state !== "planned" ||
        db.prepare("SELECT id FROM board_sprints WHERE board_id = ? AND state = 'active'").get(id)
      )
        throw new AppError(409, "conflict", "Only one sprint can be active on a board");
      if (!row.start_date || !row.end_date)
        throw new AppError(400, "validation_failed", "Set sprint start and end dates first");
      db.prepare("UPDATE board_sprints SET state = 'active', started_at = ?, updated_at = ? WHERE id = ?").run(
        Date.now(),
        Date.now(),
        sprintId,
      );
      return output(viewer, load(viewer, id, sprintId));
    })();
  });
  app.post(
    `${base}/:sprintId/close`,
    {
      schema: {
        params,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            targetSprintId: key,
            carryTicketKeys: { type: "array", uniqueItems: true, maxItems: 1000, items: key },
          },
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { id, sprintId } = request.params as { id: string; sprintId: string };
      const body = (request.body ?? {}) as { targetSprintId?: string; carryTicketKeys?: string[] };
      return db.transaction(() => {
        const row = load(viewer, id, sprintId);
        scoped(viewer, row);
        if (row.state !== "active") throw new AppError(409, "conflict", "Only active sprints can close");
        const members = tickets(viewer, row);
        const keys = (body.carryTicketKeys ?? []).map((k) => k.toUpperCase());
        if (keys.some((k) => !members.some((t) => t.key === k && t.category !== "done")))
          throw new AppError(400, "validation_failed", "Only unfinished sprint members can carry forward");
        if (keys.length && !body.targetSprintId) throw new AppError(400, "validation_failed", "Choose a target sprint");
        if (body.targetSprintId) {
          const target = load(viewer, id, body.targetSprintId);
          scoped(viewer, target);
          if (target.id === row.id || target.state !== "planned")
            throw new AppError(409, "conflict", "Carry target must be another planned sprint on this board");
        }
        for (const t of members)
          db.prepare(
            "INSERT INTO sprint_closing_tickets (sprint_id, ticket_id, ticket_key, title, status_name, category) VALUES (?, ?, ?, ?, ?, ?)",
          ).run(sprintId, t.id, t.key, t.title, t.status_name, t.category);
        db.prepare("UPDATE board_sprints SET state = 'closed', closed_at = ?, updated_at = ? WHERE id = ?").run(
          Date.now(),
          Date.now(),
          sprintId,
        );
        for (const t of members.filter((t) => keys.includes(t.key)))
          db.prepare("INSERT INTO sprint_tickets (sprint_id, ticket_id) VALUES (?, ?) ON CONFLICT DO NOTHING").run(
            body.targetSprintId,
            t.id,
          );
        return output(viewer, load(viewer, id, sprintId));
      })();
    },
  );
};
