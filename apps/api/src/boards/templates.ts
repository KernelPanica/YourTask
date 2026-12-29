import { mapSeries } from "../db/series.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import {
  parseTql,
  printTql,
  TqlError,
  type Board,
  type BoardFilter,
  type BoardZone,
  type TqlExpr,
  type TqlQuery,
} from "@yourtask/contracts";
import { accessService } from "../access/service.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { createdAsTest, isUniqueViolation, visibleSql } from "../directory/common.js";
import { AppError, problemResponses } from "../errors.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { ticketService } from "../tickets/service.js";
import { tqlService } from "../tickets/tql-service.js";
import { boardService } from "./service.js";
import { loadZoneStatusCatalog, templateStatuses, type TemplateStatus } from "./zones.js";

type ParameterKind = "team" | "guild";
export interface BoardTemplateConfig {
  schemaVersion: 1;
  query: string;
  lanes: Board["lanes"];
  sort: Board["sort"];
  doneDays: number;
  chips: Board["chips"];
  tqlLanes: BoardFilter[];
  tqlChips: BoardFilter[];
  zones: BoardZone[];
  statuses?: TemplateStatus[];
}
interface TemplateRow {
  id: string;
  name: string;
  space_id: string;
  config: string;
  parameter_kind: ParameterKind | null;
  version: number;
  created_by: string;
  is_test: number;
  created_at: number;
  updated_at: number;
}
interface CaptureInput {
  name: string;
  parameterKind?: ParameterKind | null;
}
interface UpdateInput extends Partial<CaptureInput> {
  version: number;
  sourceBoardId?: string;
}
interface InstantiateInput {
  name: string;
  spaceId?: string | null;
  requestId: string;
  version?: number;
  parameterId?: string;
}

const invalid = (field: string, message: string): never => {
  throw new AppError(400, "validation_failed", message, [{ field, message }]);
};

/** A template is a detached snapshot. Instances never read this row again. */
export function boardTemplateService(db: Database, keyPrefix: string) {
  const boards = boardService(db, keyPrefix);
  const access = accessService(db);
  const tql = tqlService(db, ticketService(db, keyPrefix));
  const row = async (id: string) =>
    (await db.prepare("SELECT * FROM board_templates WHERE id = ?").get(id)) as TemplateRow | undefined;
  const canEdit = async (viewer: UserRow, spaceId: string) =>
    (await access.spaceRights(viewer, spaceId)).has("boards_space");
  const requireEdit = async (viewer: UserRow, spaceId: string) => {
    await requireVisibleSpace(db, viewer, spaceId);
    if (!(await canEdit(viewer, spaceId))) {
      throw new AppError(403, "forbidden", "Board templates need the «Configure space boards» right");
    }
  };
  const load = async (viewer: UserRow, id: string) => {
    const current = await row(id);
    if (!current || (current.is_test && !viewer.isTest))
      throw new AppError(404, "not_found", "Board template not found");
    await requireVisibleSpace(db, viewer, current.space_id);
    return current;
  };
  const output = async (viewer: UserRow, current: TemplateRow) => ({
    id: current.id,
    name: current.name,
    spaceId: current.space_id,
    parameterKind: current.parameter_kind,
    version: current.version,
    config: JSON.parse(current.config) as BoardTemplateConfig,
    canEdit: await canEdit(viewer, current.space_id),
    createdAt: new Date(current.created_at).toISOString(),
  });
  const parse = async (query: string): Promise<TqlQuery> => {
    try {
      const fields = (await db.prepare("SELECT key FROM ticket_fields").all()) as { key: string }[];
      return parseTql(query, { customFields: fields.map((field) => field.key) });
    } catch (error) {
      // Board filters also permit plain text search through the canonical search parser.
      if (error instanceof TqlError) return await tql.parse(query);
      throw error;
    }
  };
  const snapshot = (board: Board): BoardTemplateConfig => ({
    schemaVersion: 1,
    query: board.query,
    lanes: board.lanes,
    sort: board.sort,
    doneDays: board.doneDays,
    chips: board.chips,
    tqlLanes: board.tqlLanes,
    tqlChips: board.tqlChips,
    zones: board.zones,
  });
  async function fromBoard(viewer: UserRow, id: string, spaceId?: string) {
    const board = await boards.get(viewer, id);
    if (board.owner.kind !== "space") return invalid("sourceBoardId", "Save a space board as a template");
    if (spaceId && board.owner.spaceId !== spaceId) invalid("sourceBoardId", "Choose a board in the template's space");
    await requireEdit(viewer, board.owner.spaceId);
    const config = snapshot(board);
    config.statuses = templateStatuses(
      board.zones,
      await loadZoneStatusCatalog(db, board.owner.spaceId, viewer.isTest),
    );
    return { board, config };
  }
  async function transform(
    query: string,
    kind: ParameterKind,
    value: string,
    includeShared = false,
  ): Promise<{ query: string; count: number }> {
    let count = 0;
    const matches = (field: string) =>
      kind === "team"
        ? ["team", "involvedteams"].includes(field.toLowerCase())
        : field.toLowerCase() === "stream" || field.toLowerCase().endsWith(".guild");
    const visit = (expr: TqlExpr): TqlExpr => {
      const valueOperators = ["=", "!=", "in", "not in", ...(kind === "guild" ? ["~"] : [])];
      if (expr.kind === "cond" && matches(expr.field) && valueOperators.includes(expr.op)) {
        count++;
        const replacement = { kind: "string" as const, text: value };
        const changed: TqlExpr =
          expr.op === "in" || expr.op === "not in"
            ? { ...expr, values: [replacement] }
            : { ...expr, value: replacement };
        if (includeShared && kind === "team" && expr.field.toLowerCase() === "team" && ["=", "in"].includes(expr.op)) {
          return {
            kind: "group",
            item: { kind: "or", items: [changed, { ...changed, field: "involvedTeams" }] },
          };
        }
        return changed;
      }
      if (expr.kind === "and" || expr.kind === "or") return { ...expr, items: expr.items.map(visit) };
      if (expr.kind === "not" || expr.kind === "group") return { ...expr, item: visit(expr.item) };
      return expr;
    };
    const parsed = await parse(query);
    const rendered = printTql({ ...parsed, where: parsed.where ? visit(parsed.where) : null });
    await parse(rendered);
    return { query: rendered, count };
  }
  async function parameterize(config: BoardTemplateConfig, kind: ParameterKind | null, value: string) {
    if (!kind) return config;
    let count = 0;
    const query = async (text: string, includeShared = false) => {
      const changed = await transform(text, kind, value, includeShared);
      count += changed.count;
      return changed.query;
    };
    const changed: BoardTemplateConfig = {
      ...config,
      query: await query(config.query, kind === "team"),
      lanes: kind === "team" && config.lanes === "none" ? "parent" : config.lanes,
      tqlLanes: await mapSeries(config.tqlLanes, async (filter) => ({ ...filter, query: await query(filter.query) })),
      tqlChips: await mapSeries(config.tqlChips, async (filter) => ({ ...filter, query: await query(filter.query) })),
    };
    if (!count) {
      invalid(
        "parameterKind",
        kind === "team"
          ? "The board filter needs a team or involvedTeams condition to parameterize"
          : "The board filter needs a stream or person.guild condition to parameterize",
      );
    }
    return changed;
  }
  const checkVersion = (current: TemplateRow, version: number | undefined) => {
    if (version !== undefined && current.version !== version) {
      throw new AppError(409, "version_conflict", "The board template changed; reload it before applying", undefined, {
        currentVersion: current.version,
      });
    }
  };
  const unique = (error: unknown): never => {
    if (isUniqueViolation(error))
      throw new AppError(409, "conflict", "A board template with this name already exists in the space");
    throw error;
  };
  return {
    async list(viewer: UserRow, spaceId?: string) {
      if (spaceId) await requireVisibleSpace(db, viewer, spaceId);
      const rows = (await db
        .prepare(
          `SELECT * FROM board_templates WHERE ${visibleSql(viewer)} ${spaceId ? "AND space_id = ?" : ""} ORDER BY lower(name)`,
        )
        .all(...(spaceId ? [spaceId] : []))) as TemplateRow[];
      const visible = await access.visibleSpaceIds(viewer);
      return await mapSeries(
        rows.filter((current) => visible === "all" || visible.has(current.space_id)),
        async (current) => await output(viewer, current),
      );
    },
    async get(viewer: UserRow, id: string) {
      return await output(viewer, await load(viewer, id));
    },
    async capture(viewer: UserRow, boardId: string, input: CaptureInput) {
      try {
        return await db.transaction(async () => {
          const { board, config } = await fromBoard(viewer, boardId);
          if (board.owner.kind !== "space") throw new Error("Expected a space board");
          const kind = input.parameterKind ?? null;
          await parameterize(config, kind, "template-parameter");
          const name = input.name.trim();
          if (!name) invalid("name", "A template name is required");
          const id = randomUUID();
          const now = Date.now();
          await db
            .prepare(
              `INSERT INTO board_templates (id,name,space_id,config,parameter_kind,version,created_by,is_test,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?,?)`,
            )
            .run(
              id,
              name,
              board.owner.spaceId,
              JSON.stringify(config),
              kind,
              viewer.id,
              createdAsTest(viewer),
              now,
              now,
            );
          return await output(viewer, await load(viewer, id));
        })();
      } catch (error) {
        return unique(error);
      }
    },
    async update(viewer: UserRow, id: string, input: UpdateInput) {
      try {
        return await db.transaction(async () => {
          const current = await load(viewer, id);
          await requireEdit(viewer, current.space_id);
          checkVersion(current, input.version);
          const config = input.sourceBoardId
            ? (await fromBoard(viewer, input.sourceBoardId, current.space_id)).config
            : (JSON.parse(current.config) as BoardTemplateConfig);
          const kind = input.parameterKind === undefined ? current.parameter_kind : input.parameterKind;
          await parameterize(config, kind, "template-parameter");
          const name = (input.name ?? current.name).trim();
          if (!name) invalid("name", "A template name is required");
          const updated = await db
            .prepare(
              "UPDATE board_templates SET name=?,config=?,parameter_kind=?,version=version+1,updated_at=? WHERE id=? AND version=?",
            )
            .run(name, JSON.stringify(config), kind, Date.now(), id, input.version);
          if (!updated.changes) checkVersion(await load(viewer, id), input.version);
          return await output(viewer, await load(viewer, id));
        })();
      } catch (error) {
        return unique(error);
      }
    },
    async remove(viewer: UserRow, id: string) {
      await db.transaction(async () => {
        const current = await load(viewer, id);
        await requireEdit(viewer, current.space_id);
        await db.prepare("DELETE FROM board_templates WHERE id=?").run(id);
      })();
    },
    async instantiate(viewer: UserRow, id: string, input: InstantiateInput): Promise<Board> {
      return await db.transaction(async () => {
        const current = await load(viewer, id);
        if (input.spaceId) await requireEdit(viewer, input.spaceId);
        const fingerprint = JSON.stringify({
          id,
          name: input.name.trim(),
          spaceId: input.spaceId ?? null,
          parameterId: input.parameterId ?? null,
          version: input.version ?? null,
        });
        const replay = (await db
          .prepare("SELECT fingerprint,board_id FROM board_template_instances WHERE actor_id=? AND request_id=?")
          .get(viewer.id, input.requestId)) as { fingerprint: string; board_id: string } | undefined;
        if (replay) {
          if (replay.fingerprint !== fingerprint)
            throw new AppError(409, "conflict", "Request id was already used with different board template options");
          return await boards.get(viewer, replay.board_id);
        }
        checkVersion(current, input.version);
        let value = "";
        if (current.parameter_kind) {
          if (!input.parameterId) invalid("parameterId", "Choose the team or well for the new board");
          const table = current.parameter_kind === "team" ? "feature_teams" : "guilds";
          const group = (await db
            .prepare(`SELECT name,is_test FROM ${table} WHERE id=? AND ${visibleSql(viewer)}`)
            .get(input.parameterId)) as { name: string; is_test: number } | undefined;
          if (!group) return invalid("parameterId", "The selected team or well is unavailable");
          if (group.is_test && !createdAsTest(viewer))
            invalid("parameterId", "Test groups cannot be used by a production board");
          value = group.name;
        } else if (input.parameterId) invalid("parameterId", "This template has no team or well parameter");
        const config = await parameterize(
          JSON.parse(current.config) as BoardTemplateConfig,
          current.parameter_kind,
          value,
        );
        if (config.schemaVersion !== 1) throw new AppError(409, "conflict", "Unsupported board template version");
        const board = await boards.create(
          viewer,
          { ...config, name: input.name, spaceId: input.spaceId ?? null },
          { spaceId: current.space_id, zones: config.zones, ...(config.statuses ? { statuses: config.statuses } : {}) },
        );
        await db
          .prepare(
            "INSERT INTO board_template_instances (actor_id,request_id,template_id,fingerprint,board_id,created_at) VALUES (?,?,?,?,?,?)",
          )
          .run(viewer.id, input.requestId, id, fingerprint, board.id, Date.now());
        return await boards.get(viewer, board.id);
      })();
    },
  };
}

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;
const name = { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" } as const;
const parameterKind = { anyOf: [{ type: "null" }, { type: "string", enum: ["team", "guild"] }] } as const;
const loose = { type: "object", additionalProperties: true } as const;

export const boardTemplateRoutes: FastifyPluginAsync<{ db: Database; keyPrefix: string }> = async (
  app,
  { db, keyPrefix },
) => {
  const service = boardTemplateService(db, keyPrefix);
  const tags = ["board-templates"];
  app.get(
    "/api/v1/board-templates",
    {
      schema: {
        tags,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { spaceId: { type: "string", minLength: 1, maxLength: 64 } },
        },
        response: {
          200: { type: "object", properties: { items: { type: "array", items: loose } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({
      items: await service.list(requireAuth(request).user, (request.query as { spaceId?: string }).spaceId),
    }),
  );
  app.get(
    "/api/v1/board-templates/:id",
    { schema: { tags, params: idParams, response: { 200: loose, ...problemResponses } } },
    async (request) => await service.get(requireAuth(request).user, (request.params as { id: string }).id),
  );
  app.post(
    "/api/v1/boards/:id/templates",
    {
      schema: {
        tags,
        params: idParams,
        body: { type: "object", additionalProperties: false, required: ["name"], properties: { name, parameterKind } },
        response: { 201: loose, ...problemResponses },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await service.capture(
            requireAuth(request).user,
            (request.params as { id: string }).id,
            request.body as CaptureInput,
          ),
        ),
  );
  app.patch(
    "/api/v1/board-templates/:id",
    {
      schema: {
        tags,
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version"],
          properties: {
            name,
            parameterKind,
            version: { type: "integer", minimum: 1 },
            sourceBoardId: { type: "string", minLength: 1, maxLength: 64 },
          },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) =>
      await service.update(
        requireAuth(request).user,
        (request.params as { id: string }).id,
        request.body as UpdateInput,
      ),
  );
  app.delete(
    "/api/v1/board-templates/:id",
    { schema: { tags, params: idParams, response: problemResponses } },
    async (request, reply) => {
      await service.remove(requireAuth(request).user, (request.params as { id: string }).id);
      return reply.code(204).send();
    },
  );
  app.post(
    "/api/v1/board-templates/:id/instantiate",
    {
      schema: {
        tags,
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "requestId"],
          properties: {
            name,
            spaceId: { anyOf: [{ type: "null" }, { type: "string", minLength: 1, maxLength: 64 }] },
            requestId: { type: "string", minLength: 1, maxLength: 100 },
            parameterId: { type: "string", minLength: 1, maxLength: 64 },
            version: { type: "integer", minimum: 1 },
          },
        },
        response: { 201: loose, ...problemResponses },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await service.instantiate(
            requireAuth(request).user,
            (request.params as { id: string }).id,
            request.body as InstantiateInput,
          ),
        ),
  );
};
