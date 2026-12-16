import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import {
  searchToTql,
  printTql,
  type Board,
  type Space,
  type StatusScheme,
  type TicketField,
  type TicketTemplate,
  type TicketType,
  type TqlExpr,
  type TqlValue,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { requireSuperadmin, type UserRow } from "../auth/sessions.js";
import { accessService } from "../access/service.js";
import { AppError, problemResponses } from "../errors.js";
import { createdAsTest, idParams, isUniqueViolation, nameSchema, slugify, visibleSql } from "../directory/common.js";
import { typeService } from "../ticket-types/types.js";
import { fieldService } from "../ticket-types/fields.js";
import { schemeService } from "../ticket-types/schemes.js";
import { requireVisibleSpace } from "./routes.js";

interface TemplateRow {
  id: string;
  name: string;
  config: string;
  version: number;
  created_at: number;
  is_test: number;
}
interface SourceSpace {
  id: string;
  name: string;
  slug: string;
  enforce_subordination: number;
  is_test: number;
}
interface BoardRow {
  name: string;
  query: string;
  lanes: Board["lanes"];
  sort: Board["sort"];
  done_days: number;
  chips: string;
  tql_lanes: string;
  tql_chips: string;
  zones: string;
}
interface Snapshot {
  schemaVersion: 1;
  source: { id: string; name: string; slug: string; isTest: boolean };
  enforceSubordination: boolean;
  /** Catalog definitions are shared globally; this copy records the captured configuration. */
  catalog: { types: TicketType[]; fields: TicketField[]; ticketTemplates: TicketTemplate[] };
  schemes: StatusScheme[];
  boards: BoardRow[];
}
interface InstantiateInput {
  requestId: string;
  name: string;
  slug?: string;
}

const loose = { type: "object", additionalProperties: true } as const;
const summarySchema = {
  type: "object",
  required: ["id", "name", "version", "createdAt"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    version: { type: "integer" },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;
const notFound = () => new AppError(404, "not_found", "Space template not found");
const validation = (field: string, message: string): never => {
  throw new AppError(400, "validation_failed", message, [{ field, message }]);
};
const summary = (row: TemplateRow) => ({
  id: row.id,
  name: row.name,
  version: row.version,
  createdAt: new Date(row.created_at).toISOString(),
});

/** Replace only exact source-space operands, keeping unrelated filters and quoted values intact. */
function rebindSpace(query: string, source: Snapshot["source"], targetSlug: string) {
  const ast = searchToTql(query);
  const names = new Set([source.id, source.name, source.slug].map((value) => value.toLocaleLowerCase()));
  const value = (input: TqlValue): TqlValue =>
    (input.kind === "string" || input.kind === "word") && names.has(input.text.toLocaleLowerCase())
      ? { kind: "string", text: targetSlug }
      : input;
  const visit = (expr: TqlExpr): TqlExpr => {
    if (expr.kind === "cond" && expr.field.toLowerCase() === "space" && ["=", "!=", "in", "not in"].includes(expr.op)) {
      return {
        ...expr,
        ...(expr.value ? { value: value(expr.value) } : {}),
        ...(expr.values ? { values: expr.values.map(value) } : {}),
      };
    }
    if (expr.kind === "and" || expr.kind === "or") return { ...expr, items: expr.items.map(visit) };
    if (expr.kind === "not" || expr.kind === "group") return { ...expr, item: visit(expr.item) };
    return expr;
  };
  return printTql({ ...ast, where: ast.where ? visit(ast.where) : null });
}

/** Space templates snapshot global catalog references and materialize independent workflows and boards. */
export const spaceTemplateRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const types = typeService(db);
  const fields = fieldService(db);
  const schemes = schemeService(db);
  const access = accessService(db);
  const tags = ["space-templates"];

  function load(viewer: UserRow, id: string) {
    const row = db.prepare(`SELECT * FROM space_templates WHERE id = ? AND ${visibleSql(viewer)}`).get(id) as
      | TemplateRow
      | undefined;
    if (!row) throw notFound();
    return row;
  }
  function capture(viewer: UserRow, spaceId: string): Snapshot {
    requireVisibleSpace(db, viewer, spaceId);
    const source = db.prepare("SELECT * FROM spaces WHERE id = ?").get(spaceId) as SourceSpace;
    const catalogTypes = types.list(viewer);
    return {
      schemaVersion: 1,
      source: { id: source.id, name: source.name, slug: source.slug, isTest: source.is_test === 1 },
      enforceSubordination: source.enforce_subordination === 1,
      catalog: {
        types: catalogTypes,
        fields: fields.list(viewer),
        ticketTemplates: catalogTypes.flatMap((type) =>
          type.templates.map((template) => types.template(viewer, template.id)),
        ),
      },
      schemes: catalogTypes.map((type) => schemes.get(viewer, type.id, source.id)),
      boards: db
        .prepare(
          `SELECT name, query, lanes, sort, done_days, chips, tql_lanes, tql_chips, zones FROM boards
           WHERE space_id = ? AND ${visibleSql(viewer)} ORDER BY created_at, id`,
        )
        .all(source.id) as BoardRow[],
    };
  }
  function readSnapshot(row: TemplateRow): Snapshot {
    const snapshot = JSON.parse(row.config) as Snapshot;
    if (
      snapshot.schemaVersion !== 1 ||
      !snapshot.source?.id ||
      !Array.isArray(snapshot.catalog?.types) ||
      !Array.isArray(snapshot.catalog?.fields) ||
      !Array.isArray(snapshot.catalog?.ticketTemplates) ||
      !Array.isArray(snapshot.schemes) ||
      !Array.isArray(snapshot.boards)
    ) {
      throw new AppError(
        409,
        "conflict",
        "This space template has an unsupported snapshot; save it from a space again",
      );
    }
    return snapshot;
  }
  function result(viewer: UserRow, id: string): Space {
    requireVisibleSpace(db, viewer, id);
    const row = db.prepare("SELECT * FROM spaces WHERE id = ?").get(id) as SourceSpace & {
      created_at: number;
      aging_days: number | null;
      waiting_aging_days: number | null;
    };
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      role: null,
      rights: [...access.spaceRights(viewer, row.id)],
      enforceSubordination: row.enforce_subordination === 1,
      agingDays: row.aging_days,
      waitingAgingDays: row.waiting_aging_days,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }
  function handleUnique(error: unknown): never {
    if (isUniqueViolation(error))
      throw new AppError(409, "conflict", "This template name or space address is already used");
    throw error;
  }

  app.get(
    "/api/v1/space-templates",
    {
      schema: {
        tags,
        summary: "Space templates available to a superadmin",
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: summarySchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => {
      const { user } = requireSuperadmin(request);
      const rows = db
        .prepare(`SELECT * FROM space_templates WHERE ${visibleSql(user)} ORDER BY lower(name), id`)
        .all() as TemplateRow[];
      return { items: rows.map(summary) };
    },
  );

  app.post(
    "/api/v1/spaces/:id/templates",
    {
      schema: {
        tags,
        summary: "Save a space configuration as an independent template (superadmin)",
        params: idParams,
        body: { type: "object", additionalProperties: false, required: ["name"], properties: { name: nameSchema } },
        response: { 201: summarySchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireSuperadmin(request);
      const { id: sourceId } = request.params as { id: string };
      const { name } = request.body as { name: string };
      const id = randomUUID();
      try {
        db.transaction(() => {
          const config = capture(user, sourceId);
          const now = Date.now();
          db.prepare(
            "INSERT INTO space_templates (id, name, config, version, created_by, is_test, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)",
          ).run(id, name.trim(), JSON.stringify(config), user.id, createdAsTest(user), now, now);
        })();
      } catch (error) {
        handleUnique(error);
      }
      return reply.code(201).send(summary(load(user, id)));
    },
  );

  app.patch(
    "/api/v1/space-templates/:id",
    {
      schema: {
        tags,
        summary: "Rename or recapture a space template without changing existing spaces (superadmin)",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version"],
          properties: {
            version: { type: "integer", minimum: 1 },
            name: nameSchema,
            sourceSpaceId: { type: "string", minLength: 1, maxLength: 64 },
          },
        },
        response: { 200: summarySchema, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = requireSuperadmin(request);
      const { id } = request.params as { id: string };
      const input = request.body as { version: number; name?: string; sourceSpaceId?: string };
      try {
        return db.transaction(() => {
          const row = load(user, id);
          if (row.is_test !== createdAsTest(user))
            throw new AppError(403, "forbidden", "Test accounts cannot change real space templates");
          if (row.version !== input.version)
            throw new AppError(409, "version_conflict", "The template changed; reload it before saving", undefined, {
              current: summary(row),
            });
          if (input.name === undefined && input.sourceSpaceId === undefined)
            validation("name", "Choose a name or a source space to update");
          const fresh = input.sourceSpaceId ? capture(user, input.sourceSpaceId) : null;
          if (fresh?.source.isTest && !row.is_test)
            validation("sourceSpaceId", "A real template cannot capture a test space");
          const config = fresh ? JSON.stringify(fresh) : row.config;
          const updated = db
            .prepare(
              "UPDATE space_templates SET name = ?, config = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?",
            )
            .run(input.name?.trim() ?? row.name, config, Date.now(), id, input.version);
          if (!updated.changes)
            throw new AppError(409, "version_conflict", "The template changed; reload it before saving", undefined, {
              current: summary(load(user, id)),
            });
          return summary(load(user, id));
        })();
      } catch (error) {
        return handleUnique(error);
      }
    },
  );

  app.delete(
    "/api/v1/space-templates/:id",
    {
      schema: {
        tags,
        summary: "Delete a template; its created spaces remain (superadmin)",
        params: idParams,
        response: { ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireSuperadmin(request);
      const { id } = request.params as { id: string };
      db.transaction(() => {
        const row = load(user, id);
        if (row.is_test !== createdAsTest(user))
          throw new AppError(403, "forbidden", "Test accounts cannot delete real space templates");
        db.prepare("DELETE FROM space_templates WHERE id = ?").run(id);
      })();
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/v1/space-templates/:id/instantiate",
    {
      schema: {
        tags,
        summary:
          "Create a space with copied workflows and boards; catalog references stay shared (superadmin, idempotent)",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "requestId"],
          properties: {
            name: nameSchema,
            requestId: { type: "string", minLength: 1, maxLength: 100 },
            slug: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,59}$" },
          },
        },
        response: { 201: loose, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireSuperadmin(request);
      const { id } = request.params as { id: string };
      const input = request.body as InstantiateInput;
      const name = input.name.trim();
      const fingerprint = JSON.stringify({ id, name, slug: input.slug ?? null });
      try {
        const space = db.transaction(() => {
          const replay = db
            .prepare("SELECT fingerprint, space_id FROM space_template_instances WHERE actor_id = ? AND request_id = ?")
            .get(user.id, input.requestId) as { fingerprint: string; space_id: string } | undefined;
          if (replay) {
            if (replay.fingerprint !== fingerprint)
              throw new AppError(409, "conflict", "This request id was already used for different space options");
            return result(user, replay.space_id);
          }
          const row = load(user, id);
          const snapshot = readSnapshot(row);
          // Definitions remain global: only resolve existing visible IDs, never create global duplicates.
          for (const type of snapshot.catalog.types) types.get(user, type.id);
          for (const field of snapshot.catalog.fields) fields.get(user, field.id);
          for (const template of snapshot.catalog.ticketTemplates) types.template(user, template.id);
          const typeIds = new Set(snapshot.catalog.types.map((type) => type.id));
          if (snapshot.schemes.some((scheme) => !typeIds.has(scheme.typeId)))
            validation("template", "The snapshot refers to a type outside its catalog");
          const spaceId = randomUUID();
          const slug = input.slug ?? slugify(name, "space");
          const now = Date.now();
          db.prepare(
            "INSERT INTO spaces (id, slug, name, enforce_subordination, is_test, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ).run(spaceId, slug, name, Number(snapshot.enforceSubordination), createdAsTest(user), now, now);
          for (const scheme of snapshot.schemes) {
            schemes.put(user, scheme.typeId, {
              spaceId,
              strictOrder: scheme.strictOrder,
              statuses: scheme.statuses,
            });
          }
          const insertBoard = db.prepare(
            "INSERT INTO boards (id, name, kind, space_id, owner_id, query, lanes, sort, done_days, chips, tql_lanes, tql_chips, zones, is_test, created_by, created_at, updated_at) VALUES (?, ?, 'custom', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          );
          const rebindFilters = (json: string) =>
            JSON.stringify(
              (JSON.parse(json) as { id: string; name: string; query: string }[]).map((filter) => ({
                ...filter,
                query: rebindSpace(filter.query, snapshot.source, slug),
              })),
            );
          for (const board of snapshot.boards) {
            insertBoard.run(
              randomUUID(),
              board.name,
              spaceId,
              rebindSpace(board.query, snapshot.source, slug),
              board.lanes,
              board.sort,
              board.done_days,
              board.chips,
              rebindFilters(board.tql_lanes),
              rebindFilters(board.tql_chips),
              board.zones,
              createdAsTest(user),
              user.id,
              now,
              now,
            );
          }
          db.prepare(
            "INSERT INTO space_template_installs (space_id, template_id, template_version, snapshot, created_at) VALUES (?, ?, ?, ?, ?)",
          ).run(spaceId, id, row.version, row.config, now);
          db.prepare(
            "INSERT INTO space_template_instances (actor_id, request_id, template_id, fingerprint, space_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          ).run(user.id, input.requestId, id, fingerprint, spaceId, now);
          return result(user, spaceId);
        })();
        return reply.code(201).send(space);
      } catch (error) {
        return handleUnique(error);
      }
    },
  );
};
