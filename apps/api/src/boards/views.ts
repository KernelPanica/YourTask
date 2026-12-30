import { printExpr, type SavedFilter } from "@yourtask/contracts";
import { ticketsChanged } from "../events.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { UserRow } from "../auth/sessions.js";
import { requireAuth } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { boardService } from "./service.js";
import { ticketService, type TicketService } from "../tickets/service.js";
import { tqlService } from "../tickets/tql-service.js";

type CatalogRow = {
  id: string;
  origin_board_id: string;
  name: string;
  query: string;
  version: number;
  owner_id?: string | null;
  space_id?: string | null;
};
const dto = (row: CatalogRow) => ({
  id: row.id,
  originBoardId: row.origin_board_id,
  name: row.name,
  query: row.query,
  version: row.version,
});

/** Catalog visibility follows the origin board; execution always follows the requesting user's ticket ACL. */
export async function readBoardFilterCatalog(db: Database, tickets: TicketService, viewer: UserRow) {
  const rows = (await db
    .prepare(
      "SELECT c.*,b.owner_id,b.space_id FROM board_filter_catalog c JOIN boards b ON b.id=c.origin_board_id WHERE b.is_test=0 OR ?=1 ORDER BY lower(c.name),c.id",
    )
    .all(viewer.isTest ? 1 : 0)) as CatalogRow[];
  const ctx = await tickets.access.context(viewer);
  const spaces = await tickets.access.visibleSpaceIds(viewer, ctx);
  const attachments = (await db
    .prepare(
      "SELECT a.filter_id,b.owner_id,b.space_id FROM board_filter_attachments a JOIN boards b ON b.id=a.board_id WHERE b.is_test=0 OR ?=1",
    )
    .all(viewer.isTest ? 1 : 0)) as { filter_id: string; owner_id: string | null; space_id: string | null }[];
  const visible = (board: { owner_id?: string | null; space_id?: string | null }) =>
    board.owner_id === viewer.id || Boolean(board.space_id && (spaces === "all" || spaces.has(board.space_id)));
  const attached = new Set(attachments.filter(visible).map((row) => row.filter_id));
  const result = [];
  for (const row of rows) {
    if (!ctx.deletedSpaces?.has(row.space_id ?? "") && (visible(row) || attached.has(row.id))) result.push(dto(row));
  }
  return result;
}

export function registerBoardViews(app: FastifyInstance, db: Database, keyPrefix: string) {
  const boards = boardService(db, keyPrefix);
  const tickets = ticketService(db, keyPrefix);
  const tql = tqlService(db, tickets);
  // A shared search is scoped to its space even on a personal, cross-space board.
  // Never clone its text into a board: readers can lose access or the owner can unshare it.
  const sourcePrefix = "search:";
  async function searchView(filter: SavedFilter) {
    if (!filter.shared || !filter.spaceId) return undefined;
    const space = "space = " + JSON.stringify(filter.spaceId);
    let query = space;
    try {
      const { where } = await tql.parse(filter.query);
      if (where) query += " and (" + printExpr(where) + ")";
    } catch (error) {
      // An obsolete custom field must not disable the rest of the catalog.
      if (!(error instanceof AppError) || error.status !== 400) throw error;
      return undefined;
    }
    return { id: sourcePrefix + filter.id, name: filter.name, spaceId: filter.spaceId, query };
  }
  async function searchViews(viewer: UserRow, pinned?: Set<string>) {
    if (pinned?.size === 0) return [];
    const result = [];
    for (const filter of await tql.filters(viewer)) {
      if (pinned && !pinned.has(filter.id)) continue;
      const view = await searchView(filter);
      if (view) result.push(view);
    }
    return result;
  }
  const edit = async (viewer: UserRow, id: string) => {
    const board = await boards.get(viewer, id);
    if (!board.canEdit) throw new AppError(403, "forbidden", "Board editing permission required");
    return board;
  };
  const get = async (viewer: UserRow, id: string) => {
    const row = (await db.prepare("SELECT * FROM board_filter_catalog WHERE id=?").get(id)) as CatalogRow | undefined;
    if (!row) throw new AppError(404, "not_found", "Filter not found");
    if (!(await readBoardFilterCatalog(db, tickets, viewer)).some((filter) => filter.id === id))
      throw new AppError(404, "not_found", "Filter not found");
    return row;
  };
  const text = { type: "string", minLength: 1, maxLength: 200 };
  const filterBody = {
    type: "object",
    additionalProperties: false,
    required: ["name", "query"],
    properties: { name: text, query: { type: "string", maxLength: 4000 } },
  };
  app.get("/api/v1/board-filter-catalog", async (request) => {
    const viewer = requireAuth(request).user;
    return { items: [...(await readBoardFilterCatalog(db, tickets, viewer)), ...(await searchViews(viewer))] };
  });
  app.get<{ Params: { id: string } }>("/api/v1/boards/:id/shared-filters", async (request) => {
    const viewer = requireAuth(request).user;
    await boards.get(viewer, request.params.id);
    const ids = (await db
      .prepare("SELECT filter_id FROM board_filter_attachments WHERE board_id=?")
      .all(request.params.id)) as { filter_id: string }[];
    const attached = new Set(ids.map((row) => row.filter_id));
    const pinned = (await db
      .prepare("SELECT filter_id FROM board_saved_filters WHERE board_id=?")
      .all(request.params.id)) as { filter_id: string }[];
    return {
      items: [
        ...(await readBoardFilterCatalog(db, tickets, viewer)).filter((row) => attached.has(row.id)),
        ...(await searchViews(viewer, new Set(pinned.map((row) => row.filter_id)))),
      ],
    };
  });
  app.post<{ Params: { id: string }; Body: { name: string; query: string } }>(
    "/api/v1/boards/:id/shared-filters",
    { schema: { body: filterBody } },
    async (request, reply) => {
      const viewer = requireAuth(request).user;
      await edit(viewer, request.params.id);
      await tql.parse(request.body.query);
      if (!request.body.name.trim()) throw new AppError(400, "validation_failed", "Name required");
      const id = randomUUID(),
        now = Date.now();
      await db.transaction(async () => {
        await db
          .prepare(
            "INSERT INTO board_filter_catalog(id,origin_board_id,name,query,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
          )
          .run(id, request.params.id, request.body.name.trim(), request.body.query.trim(), viewer.id, now, now);
        await db
          .prepare("INSERT INTO board_filter_attachments(board_id,filter_id) VALUES(?,?)")
          .run(request.params.id, id);
      })();
      ticketsChanged(db, viewer.id);
      return reply.code(201).send(dto(await get(viewer, id)));
    },
  );
  app.post<{ Params: { id: string; filterId: string } }>(
    "/api/v1/boards/:id/shared-filters/:filterId",
    async (request) => {
      const viewer = requireAuth(request).user;
      await edit(viewer, request.params.id);
      if (request.params.filterId.startsWith(sourcePrefix)) {
        const id = request.params.filterId.slice(sourcePrefix.length);
        return db.transaction(async () => {
          const [filter] = id ? await tql.filters(viewer, undefined, id) : [];
          const view = filter && (await searchView(filter));
          if (!view) throw new AppError(404, "not_found", "Filter not found");
          if (view.query.length > 4000) throw new AppError(400, "validation_failed", "The scoped filter is too long");
          const source = await db
            .prepare(
              "SELECT id FROM saved_filters WHERE id=? AND shared=1 AND space_id=? AND dashboard_widgets IS NULL" +
                (db.dialect === "postgres" ? " FOR SHARE" : ""),
            )
            .get(id, view.spaceId);
          if (!source) throw new AppError(404, "not_found", "Filter not found");
          await db
            .prepare("INSERT INTO board_saved_filters(board_id,filter_id) VALUES(?,?) ON CONFLICT DO NOTHING")
            .run(request.params.id, id);
          ticketsChanged(db, viewer.id);
          return view;
        })();
      }
      const row = await get(viewer, request.params.filterId);
      await db
        .prepare("INSERT INTO board_filter_attachments(board_id,filter_id) VALUES(?,?) ON CONFLICT DO NOTHING")
        .run(request.params.id, row.id);
      ticketsChanged(db, viewer.id);
      return dto(row);
    },
  );
  app.delete<{ Params: { id: string; filterId: string } }>(
    "/api/v1/boards/:id/shared-filters/:filterId",
    async (request, reply) => {
      await edit(requireAuth(request).user, request.params.id);
      const id = request.params.filterId;
      if (id.startsWith(sourcePrefix)) {
        await db
          .prepare("DELETE FROM board_saved_filters WHERE board_id=? AND filter_id=?")
          .run(request.params.id, id.slice(sourcePrefix.length));
      } else {
        await db
          .prepare("DELETE FROM board_filter_attachments WHERE board_id=? AND filter_id=?")
          .run(request.params.id, id);
      }
      ticketsChanged(db, requireAuth(request).user.id);
      return reply.code(204).send();
    },
  );
  app.put<{ Params: { id: string }; Body: { name: string; query: string; version: number } }>(
    "/api/v1/board-filter-catalog/:id",
    {
      schema: {
        body: {
          ...filterBody,
          required: ["name", "query", "version"],
          properties: { ...filterBody.properties, version: { type: "integer", minimum: 1 } },
        },
      },
    },
    async (request) => {
      const viewer = requireAuth(request).user;
      const row = await get(viewer, request.params.id);
      await edit(viewer, row.origin_board_id);
      await tql.parse(request.body.query);
      if (!request.body.name.trim()) throw new AppError(400, "validation_failed", "Name required");
      const result = await db
        .prepare(
          "UPDATE board_filter_catalog SET name=?,query=?,version=version+1,updated_at=? WHERE id=? AND version=?",
        )
        .run(request.body.name.trim(), request.body.query.trim(), Date.now(), row.id, request.body.version);
      if (!result.changes) throw new AppError(409, "version_conflict", "Filter changed; reload before saving");
      ticketsChanged(db, viewer.id);
      return dto(await get(viewer, row.id));
    },
  );
  app.delete<{ Params: { id: string } }>("/api/v1/board-filter-catalog/:id", async (request, reply) => {
    const viewer = requireAuth(request).user;
    await db.transaction(async () => {
      const row = await get(viewer, request.params.id);
      await edit(viewer, row.origin_board_id);
      if (
        await db
          .prepare("SELECT board_id FROM board_filter_attachments WHERE filter_id=? AND board_id<>? LIMIT 1")
          .get(row.id, row.origin_board_id)
      )
        throw new AppError(
          409,
          "conflict",
          "Filter is attached to another board; detach it there before deleting the catalog entry",
        );
      await db.prepare("DELETE FROM board_filter_catalog WHERE id=?").run(row.id);
    })();
    ticketsChanged(db, viewer.id);
    return reply.code(204).send();
  });

  type Hierarchy = { name: string; typeIds: string[]; childDepth: number; version?: number };
  const hierarchyBody = {
    type: "object",
    additionalProperties: false,
    required: ["name", "typeIds", "childDepth"],
    properties: {
      name: text,
      typeIds: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        uniqueItems: true,
        items: { type: "string", minLength: 1, maxLength: 100 },
      },
      childDepth: { type: "integer", minimum: -1, maximum: 50 },
      version: { type: "integer", minimum: 1 },
    },
  };
  const hierarchyDto = (row: { id: string; name: string; type_ids: string; child_depth: number; version: number }) => ({
    id: row.id,
    name: row.name,
    typeIds: JSON.parse(row.type_ids) as string[],
    childDepth: row.child_depth,
    version: row.version,
  });
  app.get<{ Params: { id: string } }>("/api/v1/boards/:id/hierarchy-views", async (request) => {
    await boards.get(requireAuth(request).user, request.params.id);
    const rows = (await db
      .prepare("SELECT * FROM board_hierarchy_views WHERE board_id=? ORDER BY name,id")
      .all(request.params.id)) as Parameters<typeof hierarchyDto>[0][];
    return { items: rows.map(hierarchyDto) };
  });
  app.post<{ Params: { id: string }; Body: Hierarchy }>(
    "/api/v1/boards/:id/hierarchy-views",
    { schema: { body: hierarchyBody } },
    async (request, reply) => {
      const viewer = requireAuth(request).user;
      await edit(viewer, request.params.id);
      if (!request.body.name.trim()) throw new AppError(400, "validation_failed", "Name required");
      for (const id of request.body.typeIds) {
        const type = (await db.prepare("SELECT id,is_test FROM ticket_types WHERE id=?").get(id)) as
          | { id: string; is_test: number }
          | undefined;
        if (!type || (type.is_test && !viewer.isTest))
          throw new AppError(400, "validation_failed", "Unknown ticket type");
      }
      const id = randomUUID();
      await db
        .prepare("INSERT INTO board_hierarchy_views(id,board_id,name,type_ids,child_depth) VALUES(?,?,?,?,?)")
        .run(
          id,
          request.params.id,
          request.body.name.trim(),
          JSON.stringify(request.body.typeIds),
          request.body.childDepth,
        );
      return reply.code(201).send({ id, ...request.body, name: request.body.name.trim(), version: 1 });
    },
  );
  app.delete<{ Params: { id: string; viewId: string } }>(
    "/api/v1/boards/:id/hierarchy-views/:viewId",
    async (request, reply) => {
      await edit(requireAuth(request).user, request.params.id);
      await db
        .prepare("DELETE FROM board_hierarchy_views WHERE board_id=? AND id=?")
        .run(request.params.id, request.params.viewId);
      ticketsChanged(db, requireAuth(request).user.id);
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string }; Body: { keys: string[]; refine?: string } }>(
    "/api/v1/boards/:id/selection",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["keys"],
          properties: {
            keys: { type: "array", maxItems: 10000, uniqueItems: true, items: { type: "string", maxLength: 64 } },
            refine: { type: "string", maxLength: 4000 },
          },
        },
      },
    },
    async (request, reply) => {
      const viewer = requireAuth(request).user;
      const view = await boards.view(viewer, request.params.id, request.body.refine);
      const keys = new Set(request.body.keys);
      const ids = view.cards.filter((card) => keys.has(card.key)).map((card) => card.id);
      if (ids.length !== keys.size)
        throw new AppError(409, "conflict", "Selection changed; refresh the board before navigating");
      const id = randomUUID(),
        expiresAt = Date.now() + 3600000;
      await db.transaction(async () => {
        await db.prepare("DELETE FROM board_selection_snapshots WHERE expires_at<=?").run(Date.now());
        await db
          .prepare(
            "INSERT INTO board_selection_snapshots(id,board_id,actor_id,expires_at,ticket_ids) VALUES(?,?,?,?,?)",
          )
          .run(id, request.params.id, viewer.id, expiresAt, JSON.stringify(ids));
      })();
      return reply.code(201).send({ query: `boardSelection("${id}")`, expiresAt });
    },
  );
}
