import { loadZoneStatusCatalog, preserveBoardColumns } from "../boards/zones.js";
import { remapWorkflowSchemeBindings } from "../tickets/workflow-bindings.js";
import { forEachSeries } from "../db/series.js";
import { requireAdministrator } from "../access/administrator.js";
import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import {
  CANCELLED_OUTCOME,
  isCancellableField,
  mapStatusOnTypeChange,
  RESPONSIBLE_ROLES,
  STATUS_CATEGORIES,
  validateScheme,
  type EntryRequirement,
  type StatusScheme,
  type StatusSchemeInput,
  type ZoneStatusList,
  type WorkflowStatus,
  type TicketType,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth, type UserRow } from "../auth/sessions.js";
import { idParams } from "../directory/common.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { json } from "./common.js";
import { typeService } from "./types.js";
import { historyService } from "../tickets/history.js";
import { accessService, forbidden } from "../access/service.js";

/**
 * Схемы статусов (R-2.10, R-5.1; YT-05, docs/adr/0011). Схема — на тип; у пространства может быть своя,
 * иначе действует схема по умолчанию. Статусы сохраняют id при правке: на них ссылаются тикеты.
 */
interface StatusRow {
  id: string;
  name: string;
  category: WorkflowStatus["category"];
  waiting: number;
  counts_load: number | null;
  counts_person_limit: number;
  outcomes: string;
  requirements: string;
  responsible_roles: string;
  freeze_requirements: number;
}

const requirementSchema = {
  type: "object",
  allOf: [
    {
      if: { type: "object", properties: { kind: { const: "linked_complete" } } },
      then: { required: ["linkTypeId", "direction"] },
    },
  ],
  required: ["kind"],
  additionalProperties: false,
  properties: {
    kind: {
      type: "string",
      enum: [
        "field",
        "people",
        "description",
        "checklist_done",
        "checklist_present",
        "goal_or_milestone",
        "no_blocking_bugs",
        "bug_report",
        "tester_if_required",
        "comment",
        "linked_complete",
      ],
    },
    fieldKey: { type: "string", maxLength: 40 },
    allowEmptyOnCancel: { type: "boolean" },
    linkTypeId: { type: "string", maxLength: 64 },
    direction: { type: "string", enum: ["in", "out"] },
    minCount: { type: "integer", minimum: 1, maximum: 10000 },
    requiredFields: { type: "array", maxItems: 100, items: { type: "string", maxLength: 40 } },
    fieldsEqual: {
      type: "object",
      maxProperties: 100,
      additionalProperties: {
        anyOf: [
          { type: "null" },
          { type: "number" },
          { type: "string", maxLength: 5000 },
          { type: "array", maxItems: 200, items: { type: "string", maxLength: 64 } },
        ],
      },
    },
    role: { type: "string", enum: ["assignees", "customer", "tester"] },
    outcome: { type: "string", maxLength: 40 },
  },
} as const;

const statusProperties = {
  id: { type: "string", maxLength: 64 },
  name: { type: "string", maxLength: 60 },
  category: { type: "string", enum: STATUS_CATEGORIES },
  waiting: { type: "boolean" },
  countsLoad: { type: ["boolean", "null"] },
  countsPersonLimit: { type: "boolean" },
  outcomes: { type: "array", maxItems: 20, items: { type: "string", maxLength: 40 } },
  requirements: { type: "array", maxItems: 30, items: requirementSchema },
  responsibleRoles: { type: "array", maxItems: 4, items: { type: "string", enum: RESPONSIBLE_ROLES } },
  freezeRequirements: { type: "boolean" },
} as const;

export const schemeSchema = {
  type: "object",
  required: ["typeId", "spaceId", "inherited", "strictOrder", "statuses"],
  properties: {
    typeId: { type: "string" },
    spaceId: { type: ["string", "null"] },
    inherited: { type: "boolean" },
    wipLimit: { type: ["integer", "null"], minimum: 1, maximum: 1000 },
    strictOrder: { type: "boolean", description: "Only to the next status or back to any earlier one" },
    statuses: {
      type: "array",
      items: {
        type: "object",
        required: [
          "id",
          "name",
          "category",
          "waiting",
          "outcomes",
          "requirements",
          "responsibleRoles",
          "freezeRequirements",
        ],
        properties: statusProperties,
      },
    },
  },
} as const;

export function schemeService(db: Database) {
  const types = typeService(db);
  const history = historyService(db);

  async function schemeRow(typeId: string, spaceId: string | null) {
    return (await db
      .prepare(
        `SELECT id, strict_order, wip_limit FROM status_schemes WHERE type_id = ? AND ${spaceId === null ? "space_id IS NULL" : "space_id = ?"}`,
      )
      .get(...(spaceId === null ? [typeId] : [typeId, spaceId]))) as
      | { id: string; strict_order: number; wip_limit: number | null }
      | undefined;
  }

  async function statuses(schemeId: string): Promise<WorkflowStatus[]> {
    return (
      (await db
        .prepare("SELECT * FROM scheme_statuses WHERE scheme_id = ? ORDER BY position")
        .all(schemeId)) as StatusRow[]
    ).map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      waiting: row.waiting === 1,
      countsPersonLimit: row.counts_person_limit === 1,
      countsLoad: row.counts_load == null ? null : row.counts_load === 1,
      outcomes: json<string[]>(row.outcomes, []),
      requirements: json<EntryRequirement[]>(row.requirements, []),
      responsibleRoles: json<WorkflowStatus["responsibleRoles"]>(row.responsible_roles, []),
      freezeRequirements: row.freeze_requirements === 1,
    }));
  }

  /** Тикеты типа в пространстве(ах), которые смотрят на эту схему. */
  function ticketScope(typeId: string, spaceId: string | null) {
    if (spaceId !== null) return { sql: "type_id = ? AND space_id = ?", params: [typeId, spaceId] };
    return {
      sql: "type_id = ? AND space_id NOT IN (SELECT space_id FROM status_schemes WHERE type_id = ? AND space_id IS NOT NULL)",
      params: [typeId, typeId],
    };
  }

  /** Переносит тикеты со старых статусов на новые по правилу смены типа: имя, категория, первый подходящий. */
  async function remapTickets(typeId: string, spaceId: string | null, from: WorkflowStatus[], to: WorkflowStatus[]) {
    const replacements = new Map<string, string | null>();
    const scope = ticketScope(typeId, spaceId);
    for (const status of from) {
      if (to.some((item) => item.id === status.id)) continue;
      const mapping = mapStatusOnTypeChange(status, to);
      const target = mapping.kind === "ask" ? mapping.candidates[0] : mapping.statusId;
      replacements.set(status.id, target ?? null);
      if (!target) continue;
      const targetStatus = to.find((item) => item.id === target)!;
      const done = targetStatus.category === "done";
      const semanticChange =
        status.name !== targetStatus.name ||
        status.category !== targetStatus.category ||
        status.waiting !== targetStatus.waiting;
      const moved = (await db
        .prepare(`SELECT id FROM tickets WHERE status_id = ? AND ${scope.sql}`)
        .all(status.id, ...scope.params)) as { id: string }[];
      await db
        .prepare(
          `UPDATE tickets SET status_id = ?, outcome = CASE WHEN ? THEN outcome ELSE NULL END, status_changed_at = CASE WHEN ? THEN ? ELSE status_changed_at END, version = version + 1
         WHERE status_id = ? AND ${scope.sql}`,
        )
        .run(target, done ? 1 : 0, Number(semanticChange), Date.now(), status.id, ...scope.params);
      // Перенос — изменение тикета: пишем в журнал от имени системы (R-2.25). «Было» — из старой схемы:
      // имена в базе на этот момент уже временно подменены.
      const from = {
        raw: { id: status.id, name: status.name, category: status.category },
        text: status.name,
      };
      for (const ticket of moved) {
        await history.record(ticket.id, { id: null, name: null, source: "system", detail: "status scheme changed" }, [
          { field: "status", from, to: await history.statusValue(target) },
        ]);
      }
    }
    return replacements;
  }

  const service = {
    // Zone configuration must include types which have no cards in the current selection.
    // Read names in a single query with the same space precedence and type visibility as get().
    async zoneStatuses(viewer: UserRow, spaceId: string | null): Promise<ZoneStatusList[]> {
      return loadZoneStatusCatalog(db, spaceId, viewer.isTest);
    },
    /** Действующая схема: своя у пространства или по умолчанию. */
    async get(viewer: UserRow, typeId: string, spaceId: string | null): Promise<StatusScheme> {
      return service.forType(await types.visibleType(viewer, typeId), spaceId);
    },
    async forType({ id: typeId }: Pick<TicketType, "id">, spaceId: string | null): Promise<StatusScheme> {
      const own = spaceId === null ? undefined : await schemeRow(typeId, spaceId);
      const row = own ?? (await schemeRow(typeId, null));
      if (!row) throw new AppError(404, "not_found", "The type has no status scheme");
      return {
        typeId,
        spaceId,
        inherited: spaceId !== null && !own,
        strictOrder: row.strict_order === 1,
        wipLimit: row.wip_limit,
        statuses: await statuses(row.id),
      };
    },

    async put(viewer: UserRow, typeId: string, input: StatusSchemeInput) {
      const type = await types.get(viewer, typeId);
      const spaceId = input.spaceId ?? null;
      const problems = validateScheme(input, type.outcomes);
      if (
        input.wipLimit !== undefined &&
        input.wipLimit !== null &&
        (!Number.isInteger(input.wipLimit) || input.wipLimit < 1 || input.wipLimit > 1000)
      )
        problems.push({ field: "wipLimit", message: "choose a whole number from 1 to 1000, or leave unlimited" });
      const fieldKeys = new Set(
        (
          (await db
            .prepare(
              "SELECT f.key FROM ticket_type_fields tf JOIN ticket_fields f ON f.id = tf.field_id WHERE tf.type_id = ?",
            )
            .all(typeId)) as { key: string }[]
        ).map((row) => row.key),
      );
      input.statuses.forEach((status, index) => {
        status.requirements.forEach((requirement, position) => {
          const field = `statuses/${index}/requirements/${position}`;
          if (
            "allowEmptyOnCancel" in requirement &&
            requirement.allowEmptyOnCancel &&
            (!isCancellableField(requirement) ||
              status.category !== "done" ||
              !status.outcomes.includes(CANCELLED_OUTCOME))
          )
            problems.push({ field, message: "Only fields of a cancellation status may be left empty on cancellation" });
          if (requirement.kind === "field" && !fieldKeys.has(requirement.fieldKey ?? "")) {
            problems.push({ field, message: `the type has no field "${requirement.fieldKey ?? ""}"` });
          }
          if (requirement.kind === "people" && !requirement.role) problems.push({ field, message: "choose a role" });
          if (requirement.kind === "comment" && requirement.role !== "tester" && requirement.role !== "assignees")
            problems.push({ field, message: "choose tester or assignees" });
          if (
            requirement.kind === "comment" &&
            requirement.outcome &&
            !type.outcomes.some((outcome) => outcome.key === requirement.outcome)
          )
            problems.push({ field, message: "choose an outcome of this type" });
        });
      });
      if (problems.length) throw new AppError(400, "validation_failed", "The status scheme is invalid", problems);

      const before = await service.get(viewer, typeId, spaceId);
      const now = Date.now();
      await db.transaction(async () => {
        let row = await schemeRow(typeId, spaceId);
        const inherited = !row;
        if (!row) {
          const id = randomUUID();
          await db
            .prepare(
              "INSERT INTO status_schemes (id, type_id, space_id, strict_order, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)",
            )
            .run(id, typeId, spaceId, now, now);
          row = { id, strict_order: 0, wip_limit: before.wipLimit ?? null };
        }
        const schemeId = row.id;
        const existing = new Set((await statuses(schemeId)).map((status) => status.id));
        const kept = new Set<string>();
        const saved: WorkflowStatus[] = input.statuses.map((status) => {
          // Свой id статус сохраняет только в своей схеме; новая схема пространства получает новые id.
          const id = status.id && existing.has(status.id) ? status.id : randomUUID();
          kept.add(id);
          return {
            id,
            name: status.name.trim(),
            category: status.category,
            waiting: status.waiting,
            countsPersonLimit:
              status.countsPersonLimit ??
              before.statuses.find((old) => old.id === status.id)?.countsPersonLimit ??
              true,
            countsLoad:
              status.countsLoad === undefined
                ? (before.statuses.find((old) => old.id === status.id)?.countsLoad ?? null)
                : status.countsLoad,
            outcomes: status.category === "done" ? [...new Set(status.outcomes)] : [],
            requirements: status.requirements.map((item): EntryRequirement => {
              const omission = isCancellableField(item) && item.allowEmptyOnCancel ? { allowEmptyOnCancel: true } : {};
              if (item.kind === "field") return { kind: item.kind, fieldKey: item.fieldKey, ...omission };
              if (item.kind === "people") return { kind: item.kind, role: item.role, ...omission };
              if (item.kind === "description") return { kind: item.kind, ...omission };
              if (item.kind === "comment")
                return { kind: item.kind, role: item.role, ...(item.outcome ? { outcome: item.outcome } : {}) };
              if (item.kind === "linked_complete") return item;
              return { kind: item.kind };
            }),
            responsibleRoles: [...new Set(status.responsibleRoles)],
            freezeRequirements: status.freezeRequirements,
          };
        });
        const changedIds = new Map<string, string | null>();
        for (const previous of before.statuses) {
          const index = input.statuses.findIndex((x) => x.id === previous.id);
          if (index < 0) changedIds.set(previous.id, null);
          else if (inherited || saved[index]!.name !== previous.name) changedIds.set(previous.id, saved[index]!.id);
        }
        if (changedIds.size) await preserveBoardColumns(db, spaceId, typeId, changedIds);
        // Сначала уводим старые имена, чтобы не упереться в уникальность при перестановке.
        await db
          .prepare("UPDATE scheme_statuses SET name = id, position = position + 10000 WHERE scheme_id = ?")
          .run(schemeId);
        const upsert = db.prepare(
          `INSERT INTO scheme_statuses (id, scheme_id, name, category, waiting, counts_load, counts_person_limit, outcomes, requirements, responsible_roles, freeze_requirements, position)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, category = excluded.category, waiting = excluded.waiting, counts_load = excluded.counts_load, counts_person_limit = excluded.counts_person_limit,
             outcomes = excluded.outcomes, requirements = excluded.requirements, responsible_roles = excluded.responsible_roles,
             freeze_requirements = excluded.freeze_requirements, position = excluded.position`,
        );
        await forEachSeries(
          saved,
          async (status, position) =>
            await upsert.run(
              status.id,
              schemeId,
              status.name,
              status.category,
              Number(status.waiting),
              status.countsLoad == null ? null : Number(status.countsLoad),
              Number(status.countsPersonLimit),
              JSON.stringify(status.outcomes),
              JSON.stringify(status.requirements),
              JSON.stringify(status.responsibleRoles),
              Number(status.freezeRequirements),
              position,
            ),
        );
        // A space override gets new IDs. Keep the workflow attached to those IDs
        // and clear roles whose status was removed rather than matching by label.
        if (inherited || [...changedIds.values()].includes(null)) {
          const source = inherited ? await schemeRow(typeId, null) : row;
          if (!source) throw new AppError(409, "conflict", "The source scheme changed");
          await remapWorkflowSchemeBindings(db, source.id, schemeId, changedIds);
        }
        await remapTickets(typeId, spaceId, before.statuses, saved);
        for (const id of existing)
          if (!kept.has(id)) await db.prepare("DELETE FROM scheme_statuses WHERE id = ?").run(id);
        await db
          .prepare("UPDATE status_schemes SET strict_order = ?, wip_limit = ?, updated_at = ? WHERE id = ?")
          .run(
            Number(input.strictOrder),
            input.wipLimit === undefined ? (before.wipLimit ?? null) : input.wipLimit,
            now,
            schemeId,
          );
      })();
      return await service.get(viewer, typeId, spaceId);
    },

    /** Убирает схему пространства: снова действует схема по умолчанию, тикеты переносятся по имени. */
    async reset(viewer: UserRow, typeId: string, spaceId: string) {
      const own = await schemeRow(typeId, spaceId);
      if (!own) return await service.get(viewer, typeId, spaceId);
      const before = await statuses(own.id);
      const fallback = (await service.get(viewer, typeId, null)).statuses;
      await db.transaction(async () => {
        const replacements = await remapTickets(typeId, spaceId, before, fallback);
        await preserveBoardColumns(db, spaceId, typeId, replacements);
        await db.prepare("DELETE FROM status_schemes WHERE id = ?").run(own.id);
      })();
      return await service.get(viewer, typeId, spaceId);
    },
  };
  return service;
}

export const schemeRoutes: FastifyPluginAsync<{ db: Database }> = async (app, { db }) => {
  const schemes = schemeService(db);
  const access = accessService(db);
  const tags = ["ticket-types"];
  const spaceQuery = {
    type: "object",
    additionalProperties: false,
    properties: { spaceId: { type: "string", maxLength: 64 } },
  } as const;
  const spaceOf = async (user: UserRow, spaceId: string | undefined) =>
    spaceId ? (await requireVisibleSpace(db, user, spaceId)).id : null;
  async function editor(request: Parameters<typeof requireAuth>[0], requestedSpace: string | undefined) {
    const auth = requireAuth(request);
    const spaceId = await spaceOf(auth.user, requestedSpace);
    if (spaceId === null || auth.user.role === "superadmin") {
      await requireAdministrator(request, db);
    } else if (!(await access.spaceRights(auth.user, spaceId)).has("configure")) {
      throw forbidden("configure");
    }
    return { user: auth.user, spaceId };
  }

  app.get(
    "/api/v1/ticket-types/schemes/status-names",
    {
      schema: {
        tags,
        summary: "Effective board column choices for all visible ticket types",
        querystring: spaceQuery,
        response: {
          200: {
            type: "object",
            required: ["items"],
            properties: {
              items: {
                type: "array",
                items: {
                  type: "object",
                  required: ["typeId", "typeName", "statuses"],
                  properties: {
                    typeId: { type: "string" },
                    typeName: { type: "string" },
                    statusIds: { type: "array", items: { type: "string" } },
                    statuses: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request, reply) => {
      const { user } = requireAuth(request);
      const { spaceId } = request.query as { spaceId?: string };
      reply.header("Cache-Control", "private, no-store");
      return { items: await schemes.zoneStatuses(user, await spaceOf(user, spaceId)) };
    },
  );

  app.get(
    "/api/v1/ticket-types/:id/scheme",
    {
      schema: {
        tags,
        summary: "Status scheme of a type: the space's own or the default one",
        params: idParams,
        querystring: spaceQuery,
        response: { 200: schemeSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = requireAuth(request);
      const { spaceId } = request.query as { spaceId?: string };
      return await schemes.get(user, (request.params as { id: string }).id, await spaceOf(user, spaceId));
    },
  );

  app.put(
    "/api/v1/ticket-types/:id/scheme",
    {
      schema: {
        tags,
        summary: "Replace a default or space status scheme",
        description:
          "Every status needs a category; a done status needs at least one outcome; one done status must allow " +
          '"cancelled". Keep a status id to keep tickets on it; removed statuses move their tickets by name, then category.',
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["strictOrder", "statuses"],
          properties: {
            spaceId: { type: ["string", "null"], maxLength: 64 },
            strictOrder: { type: "boolean" },
            wipLimit: { type: ["integer", "null"], minimum: 1, maximum: 1000 },
            statuses: {
              type: "array",
              maxItems: 50,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "waiting", "outcomes", "requirements", "responsibleRoles", "freezeRequirements"],
                properties: statusProperties,
              },
            },
          },
        },
        response: { 200: schemeSchema, ...problemResponses },
      },
    },
    async (request) => {
      const input = request.body as StatusSchemeInput;
      const { user, spaceId } = await editor(request, input.spaceId ?? undefined);
      const scheme = await schemes.put(user, (request.params as { id: string }).id, { ...input, spaceId });
      request.log.info({ adminId: user.id, typeId: scheme.typeId, spaceId }, "Status scheme saved");
      return scheme;
    },
  );

  app.delete(
    "/api/v1/ticket-types/:id/scheme",
    {
      schema: {
        tags,
        summary: "Drop a space's own scheme; the default one applies again",
        params: idParams,
        querystring: { ...spaceQuery, required: ["spaceId"] },
        response: { 200: schemeSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { spaceId } = request.query as { spaceId: string };
      const { user, spaceId: visibleSpaceId } = await editor(request, spaceId);
      return await schemes.reset(user, (request.params as { id: string }).id, visibleSpaceId!);
    },
  );
};
