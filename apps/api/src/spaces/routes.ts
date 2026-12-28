import { activeSpaceSql } from "./lifecycle-state.js";
import { spaceConsolidationPreflight, spaceDeletionInventory } from "./inventory.js";
import { mapSeries } from "../db/series.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { RIGHTS, type Right, type Space, type SpaceRole } from "@yourtask/contracts";
import { accessService } from "../access/service.js";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireSuperadmin, requireAuth, type UserRow } from "../auth/sessions.js";
import { createdAsTest, idParams, isUniqueViolation, nameSchema, slugify, visibleSql } from "../directory/common.js";

const spaceSchema = {
  type: "object",
  required: [
    "id",
    "slug",
    "name",
    "role",
    "rights",
    "enforceSubordination",
    "agingDays",
    "waitingAgingDays",
    "createdAt",
  ],
  properties: {
    id: { type: "string" },
    slug: { type: "string" },
    name: { type: "string" },
    role: { anyOf: [{ type: "string", enum: ["owner", "member"] }, { type: "null" }] },
    canDelegate: { type: "boolean" },
    creationTeamIds: { type: "array", items: { type: "string" } },
    accessPolicy: { type: "string", enum: ["open", "pm", "direct"] },
    rights: { type: "array", items: { type: "string", enum: RIGHTS } },
    enforceSubordination: { type: "boolean" },
    agingDays: { type: ["integer", "null"], minimum: 1, maximum: 104249991 },
    waitingAgingDays: { type: ["integer", "null"], minimum: 1, maximum: 104249991 },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

interface SpaceRow {
  id: string;
  slug: string;
  name: string;
  enforce_subordination: number;
  aging_days: number | null;
  waiting_aging_days: number | null;
  created_at: number;
}

/**
 * Пространства (R-2.16) — граница прав: пространство видно, если зрителю выдано хоть что-то с правом «Смотреть»
 * в нём или шире (R-2.20, docs/adr/0014); суперадмин видит все. Тестовые пространства не видны обычным
 * пользователям (docs/adr/0006). Стартовые пространства создаёт миграция.
 */

export const spaceRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const access = accessService(db);

  async function find(viewer: UserRow, where: string, ...params: unknown[]): Promise<Space[]> {
    const ctx = await access.context(viewer);
    const visible = await access.visibleSpaceIds(viewer, ctx);
    return await mapSeries(
      (
        (await db
          .prepare(
            `SELECT s.id, s.slug, s.name, s.enforce_subordination, s.aging_days, s.waiting_aging_days, s.created_at FROM spaces s
           WHERE ${visibleSql(viewer, "s.is_test")} AND ${activeSpaceSql("s")} AND ${where}
           ORDER BY lower(s.name)`,
          )
          .all(...params)) as SpaceRow[]
      ).filter((row) => visible === "all" || visible.has(row.id)),
      async (row) => {
        const rights: Right[] = [...(await access.spaceRights(viewer, row.id, ctx))];
        const creationTeamIds = access.creationTeams(ctx, row.id);
        const granted = ctx.grants.some((grant) => grant.spaceId === row.id);
        const role: SpaceRole | null = ctx.superadmin
          ? null
          : rights.includes("grant")
            ? "owner"
            : granted || rights.includes("view")
              ? "member"
              : null;
        return {
          id: row.id,
          slug: row.slug,
          name: row.name,
          role,
          rights,
          ...(creationTeamIds !== null ? { creationTeamIds } : {}),
          accessPolicy: ctx.policies.get(row.id) ?? "open",
          ...(access.canDelegate(ctx, row.id) ? { canDelegate: true } : {}),
          enforceSubordination: row.enforce_subordination === 1,
          agingDays: row.aging_days,
          waitingAgingDays: row.waiting_aging_days,
          createdAt: new Date(row.created_at).toISOString(),
        };
      },
    );
  }

  async function one(viewer: UserRow, where: string, ...params: unknown[]) {
    const space = (await find(viewer, where, ...params))[0];
    if (!space) throw new AppError(404, "not_found", "Space not found");
    return space;
  }

  app.get(
    "/api/v1/spaces",
    {
      schema: {
        tags: ["spaces"],
        summary: "Spaces where the viewer sees at least some tickets (all for a superadmin), with the viewer's rights",
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: spaceSchema } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({ items: await find(requireAuth(request).user, "1 = 1") }),
  );

  app.get(
    "/api/v1/spaces/:slug",
    {
      schema: {
        tags: ["spaces"],
        summary: "One space by slug",
        params: { type: "object", required: ["slug"], properties: { slug: { type: "string", maxLength: 100 } } },
        response: { 200: spaceSchema, ...problemResponses },
      },
    },
    async (request) => await one(requireAuth(request).user, "s.slug = ?", (request.params as { slug: string }).slug),
  );

  app.get(
    "/api/v1/spaces/:id/deletion-inventory",
    {
      schema: {
        tags: ["spaces"],
        summary: "Read-only local dependency inventory; does not authorize or perform deletion",
        params: idParams,
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = requireSuperadmin(request);
      const { id } = request.params as { id: string };
      await one(user, "s.id = ?", id);
      return await spaceDeletionInventory(db, id);
    },
  );

  app.get(
    "/api/v1/spaces/:id/consolidation-preflight",
    {
      schema: {
        tags: ["spaces"],
        summary: "Read-only consolidation blockers and dependency counts; never authorizes execution",
        params: idParams,
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["targetId"],
          properties: { targetId: { type: "string", minLength: 1, maxLength: 100 } },
        },
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request) => {
      requireSuperadmin(request);
      return await spaceConsolidationPreflight(
        db,
        (request.params as { id: string }).id,
        (request.query as { targetId: string }).targetId,
      );
    },
  );

  app.post(
    "/api/v1/spaces",
    {
      schema: {
        tags: ["spaces"],
        summary: "Create a space (application or system administrator)",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: { name: nameSchema, slug: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,59}$" } },
        },
        response: { 201: spaceSchema, ...problemResponses },
      },
    },
    async (request, reply) => {
      const { user } = requireAuth(request);
      if (user.role === "superadmin" || !access.isAdmin(await access.context(user))) requireSuperadmin(request);
      const { name, slug } = request.body as { name: string; slug?: string };
      const id = randomUUID();
      const now = Date.now();
      const finalSlug = slug ?? slugify(name, "space");
      try {
        await db
          .prepare("INSERT INTO spaces (id, slug, name, is_test, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(id, finalSlug, name.trim(), createdAsTest(user), now, now);
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError(409, "conflict", `Space address "${finalSlug}" is already used`);
        throw error;
      }
      request.log.info({ adminId: user.id, spaceId: id }, "Space created");
      return reply.code(201).send(await one(user, "s.id = ?", id));
    },
  );

  app.patch(
    "/api/v1/spaces/:id",
    {
      schema: {
        tags: ["spaces"],
        summary:
          "Rename a space, configure aging thresholds or switch type subordination rules. The address (slug) stays the same.",
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: nameSchema,
            enforceSubordination: { type: "boolean" },
            agingDays: { type: ["integer", "null"], minimum: 1, maximum: 104249991 },
            waitingAgingDays: { type: ["integer", "null"], minimum: 1, maximum: 104249991 },
          },
        },
        response: { 200: spaceSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = requireAuth(request);
      const { id } = request.params as { id: string };
      if (user.role === "superadmin" || !access.management(await access.context(user), id).canDesign)
        requireSuperadmin(request);
      await one(user, "s.id = ?", id);
      const body = request.body as {
        name?: string;
        enforceSubordination?: boolean;
        agingDays?: number | null;
        waitingAgingDays?: number | null;
      };
      await db
        .prepare(
          "UPDATE spaces SET name = coalesce(?, name), enforce_subordination = coalesce(?, enforce_subordination), aging_days = CASE WHEN ? THEN ? ELSE aging_days END, waiting_aging_days = CASE WHEN ? THEN ? ELSE waiting_aging_days END, updated_at = ? WHERE id = ?",
        )
        .run(
          body.name?.trim() ?? null,
          body.enforceSubordination === undefined ? null : Number(body.enforceSubordination),
          Number(body.agingDays !== undefined),
          body.agingDays ?? null,
          Number(body.waitingAgingDays !== undefined),
          body.waitingAgingDays ?? null,
          Date.now(),
          id,
        );
      if (body.enforceSubordination !== undefined) {
        request.log.info(
          { adminId: user.id, spaceId: id, on: body.enforceSubordination },
          "Subordination rules switched",
        );
      }
      return await one(user, "s.id = ?", id);
    },
  );
};
