import { readSprintReports } from "./sprint-report.js";
import { mapSeries, someSeries } from "./db/series.js";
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
  async function manager(viewer: UserRow, boardId: string) {
    const board = await boards.get(viewer, boardId);
    const ctx = await access.context(viewer);
    return (
      ctx.superadmin ||
      (board.canEdit && access.canPlan(ctx, board.owner.kind === "space" ? board.owner.spaceId : undefined))
    );
  }
  async function manage(viewer: UserRow, boardId: string) {
    if (!(await manager(viewer, boardId)))
      throw new AppError(403, "forbidden", "Only a PM with board configuration permission can manage sprints");
  }
  async function load(viewer: UserRow, boardId: string, sprintId: string) {
    await boards.get(viewer, boardId);
    const row = (await db
      .prepare("SELECT * FROM board_sprints WHERE id = ? AND board_id = ?")
      .get(sprintId, boardId)) as SprintRow | undefined;
    if (!row) throw new AppError(404, "not_found", "Sprint not found");
    return row;
  }
  async function tickets(viewer: UserRow, row: SprintRow): Promise<TicketRow[]> {
    const sql =
      row.state === "closed"
        ? `SELECT t.id, c.ticket_key AS key, c.title, c.status_name, c.category FROM sprint_closing_tickets c JOIN tickets t ON t.id = c.ticket_id WHERE c.sprint_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}`
        : `SELECT t.id, t.key, t.title, s.name AS status_name, s.category FROM sprint_tickets m JOIN tickets t ON t.id = m.ticket_id JOIN scheme_statuses s ON s.id = t.status_id WHERE m.sprint_id = ? AND t.deleted_at IS NULL AND ${visibleSql(viewer, "t.is_test")}`;
    const rows = (await db.prepare(sql).all(row.id)) as TicketRow[];
    const rights = await access.evaluateMany(
      viewer,
      rows.map((r) => r.id),
    );
    return rows.filter((r) => rights.get(r.id)?.level === "full");
  }
  async function scoped(viewer: UserRow, row: SprintRow) {
    await manage(viewer, row.board_id);
    // Do not let a board configurator move a different team's work or silently close hidden work.
    const ids = (await db.prepare("SELECT ticket_id AS id FROM sprint_tickets WHERE sprint_id = ?").all(row.id)) as {
      id: string;
    }[];
    if (await someSeries(ids, async (t) => !(await access.canManageMilestone(viewer, t.id))))
      throw new AppError(403, "forbidden", "PM permission is required for every sprint ticket");
  }
  async function output(viewer: UserRow, row: SprintRow, withTickets = true) {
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
      tickets: (withTickets ? await tickets(viewer, row) : []).map((t) => ({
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
  app.get(`${base}/report`, async (request) => {
    const viewer = requireAuth(request).user;
    return readSprintReports(db, keyPrefix, viewer, (request.params as { id: string }).id);
  });
  app.put(
    `${base}/settings`,
    {
      schema: {
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["enabled", "version"],
          properties: { enabled: { type: "boolean" }, version: { type: "integer", minimum: 0 } },
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { id } = request.params as { id: string };
      await manage(viewer, id);
      const { enabled, version } = request.body as { enabled: boolean; version: number };
      return db.transaction(async () => {
        const current = (await db.prepare("SELECT version FROM board_sprint_settings WHERE board_id=?").get(id)) as
          | { version: number }
          | undefined;
        if ((current?.version ?? 0) !== version)
          throw new AppError(409, "version_conflict", "Sprint settings changed; reload before saving");
        if (
          !enabled &&
          (await db.prepare("SELECT id FROM board_sprints WHERE board_id=? AND state <> 'closed' LIMIT 1").get(id))
        )
          throw new AppError(409, "conflict", "Close open sprints before disabling planning");
        await db
          .prepare(
            "INSERT INTO board_sprint_settings(board_id,enabled,version) VALUES(?,?,1) ON CONFLICT(board_id) DO UPDATE SET enabled=excluded.enabled,version=board_sprint_settings.version+1",
          )
          .run(id, enabled ? 1 : 0);
        return { enabled, version: version + 1 };
      })();
    },
  );
  app.get<{ Querystring: { include?: string } }>(
    base,
    { schema: { params, querystring: { type: "object", properties: { include: key } } } },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { id } = request.params as { id: string };
      await boards.get(viewer, id);
      const rows = (await db
        .prepare("SELECT * FROM board_sprints WHERE board_id = ? ORDER BY created_at DESC, id")
        .all(id)) as SprintRow[];
      const include = request.query.include;
      return {
        items: await mapSeries(rows, async (r) => await output(viewer, r, !include || include === r.id)),
        backlogTickets:
          include === "backlog"
            ? await (async () => {
                const open = (await db
                  .prepare(
                    "SELECT m.ticket_id AS id FROM sprint_tickets m JOIN board_sprints s ON s.id=m.sprint_id WHERE s.board_id=? AND s.state<>'closed'",
                  )
                  .all(id)) as { id: string }[];
                const assigned = new Set(open.map((ticket) => ticket.id));
                return (await boards.view(viewer, id)).cards
                  .filter((ticket) => ticket.category !== "done" && !assigned.has(ticket.id))
                  .map((ticket) => ({
                    id: ticket.id,
                    key: ticket.key,
                    title: ticket.title,
                    statusName: ticket.statusName,
                    category: ticket.category,
                  }));
              })()
            : [],
        canManage: await manager(viewer, id),
        settings: await (async () => {
          const setting = (await db
            .prepare("SELECT enabled,version FROM board_sprint_settings WHERE board_id=?")
            .get(id)) as { enabled: number; version: number } | undefined;
          return { enabled: setting ? Boolean(setting.enabled) : rows.length > 0, version: setting?.version ?? 0 };
        })(),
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
      await manage(viewer, id);
      const setting = (await db.prepare("SELECT enabled FROM board_sprint_settings WHERE board_id=?").get(id)) as
        | { enabled: number }
        | undefined;
      if (setting && !setting.enabled)
        throw new AppError(409, "conflict", "Enable sprint planning on this board first");
      const body = request.body as SprintInput;
      dates(body.startDate ?? null, body.endDate ?? null);
      const sprintId = randomUUID();
      const now = Date.now();
      await db
        .prepare(
          "INSERT INTO board_sprints (id, board_id, name, goal, start_date, end_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(sprintId, id, body.name.trim(), body.goal ?? "", body.startDate ?? null, body.endDate ?? null, now, now);
      return reply.code(201).send(await output(viewer, await load(viewer, id, sprintId)));
    },
  );
  app.patch(
    `${base}/:sprintId`,
    { schema: { params, body: { type: "object", additionalProperties: false, properties: fields } } },
    async (request) => {
      const viewer = requireAuth(request).user;
      const { id, sprintId } = request.params as { id: string; sprintId: string };
      return await db.transaction(async () => {
        const row = await load(viewer, id, sprintId);
        await scoped(viewer, row);
        if (row.state === "closed") throw new AppError(409, "conflict", "Closed sprints cannot change");
        const body = request.body as Partial<SprintInput>;
        const start = body.startDate === undefined ? row.start_date : body.startDate;
        const end = body.endDate === undefined ? row.end_date : body.endDate;
        dates(start, end);
        await db
          .prepare(
            "UPDATE board_sprints SET name = ?, goal = ?, start_date = ?, end_date = ?, updated_at = ? WHERE id = ?",
          )
          .run(body.name?.trim() ?? row.name, body.goal ?? row.goal, start, end, Date.now(), sprintId);
        return await output(viewer, await load(viewer, id, sprintId));
      })();
    },
  );
  app.put(`${base}/:sprintId/tickets/:ticketKey`, { schema: { params } }, async (request) => {
    const viewer = requireAuth(request).user;
    const { id, sprintId, ticketKey } = request.params as { id: string; sprintId: string; ticketKey: string };
    return await db.transaction(async () => {
      const row = await load(viewer, id, sprintId);
      await scoped(viewer, row);
      if (row.state === "closed") throw new AppError(409, "conflict", "Closed sprints cannot change");
      const ticket = (await boards.view(viewer, id)).cards.find((t) => t.key === ticketKey.toUpperCase());
      if (!ticket) throw new AppError(404, "not_found", "Ticket must be visible on this board");
      if (!(await access.canManageMilestone(viewer, ticket.id)))
        throw new AppError(403, "forbidden", "PM permission is required for this ticket");
      const other = await db
        .prepare(
          "SELECT m.sprint_id FROM sprint_tickets m JOIN board_sprints s ON s.id = m.sprint_id WHERE m.ticket_id = ? AND s.board_id = ? AND s.state <> 'closed' AND s.id <> ?",
        )
        .get(ticket.id, id, sprintId);
      if (other) throw new AppError(409, "conflict", "Ticket already belongs to another open sprint on this board");
      await db
        .prepare("INSERT INTO sprint_tickets (sprint_id, ticket_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
        .run(sprintId, ticket.id);
      return await output(viewer, await load(viewer, id, sprintId));
    })();
  });
  app.delete(`${base}/:sprintId/tickets/:ticketKey`, { schema: { params } }, async (request, reply) => {
    const viewer = requireAuth(request).user;
    const { id, sprintId, ticketKey } = request.params as { id: string; sprintId: string; ticketKey: string };
    await db.transaction(async () => {
      const row = await load(viewer, id, sprintId);
      await scoped(viewer, row);
      if (row.state === "closed") throw new AppError(409, "conflict", "Closed sprints cannot change");
      await db
        .prepare(
          "DELETE FROM sprint_tickets WHERE sprint_id = ? AND ticket_id IN (SELECT id FROM tickets WHERE key = ?)",
        )
        .run(sprintId, ticketKey.toUpperCase());
    })();
    return reply.code(204).send();
  });
  app.post(`${base}/:sprintId/start`, { schema: { params } }, async (request) => {
    const viewer = requireAuth(request).user;
    const { id, sprintId } = request.params as { id: string; sprintId: string };
    return await db.transaction(async () => {
      const row = await load(viewer, id, sprintId);
      await scoped(viewer, row);
      if (
        row.state !== "planned" ||
        (await db.prepare("SELECT id FROM board_sprints WHERE board_id = ? AND state = 'active'").get(id))
      )
        throw new AppError(409, "conflict", "Only one sprint can be active on a board");
      if (!row.start_date || !row.end_date)
        throw new AppError(400, "validation_failed", "Set sprint start and end dates first");
      await db
        .prepare("UPDATE board_sprints SET state = 'active', started_at = ?, updated_at = ? WHERE id = ?")
        .run(Date.now(), Date.now(), sprintId);
      return await output(viewer, await load(viewer, id, sprintId));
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
      return await db.transaction(async () => {
        const row = await load(viewer, id, sprintId);
        await scoped(viewer, row);
        if (row.state !== "active") throw new AppError(409, "conflict", "Only active sprints can close");
        const members = await tickets(viewer, row);
        const keys = (body.carryTicketKeys ?? []).map((k) => k.toUpperCase());
        if (keys.some((k) => !members.some((t) => t.key === k && t.category !== "done")))
          throw new AppError(400, "validation_failed", "Only unfinished sprint members can carry forward");

        if (body.targetSprintId) {
          const target = await load(viewer, id, body.targetSprintId);
          await scoped(viewer, target);
          if (target.id === row.id || target.state !== "planned")
            throw new AppError(409, "conflict", "Carry target must be another planned sprint on this board");
        }
        for (const t of members)
          await db
            .prepare(
              "INSERT INTO sprint_closing_tickets (sprint_id, ticket_id, ticket_key, title, status_name, category) VALUES (?, ?, ?, ?, ?, ?)",
            )
            .run(sprintId, t.id, t.key, t.title, t.status_name, t.category);
        await db
          .prepare("UPDATE board_sprints SET state = 'closed', closed_at = ?, updated_at = ? WHERE id = ?")
          .run(Date.now(), Date.now(), sprintId);
        for (const t of members.filter((t) => body.targetSprintId && keys.includes(t.key)))
          await db
            .prepare("INSERT INTO sprint_tickets (sprint_id, ticket_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
            .run(body.targetSprintId, t.id);
        return await output(viewer, await load(viewer, id, sprintId));
      })();
    },
  );
};
