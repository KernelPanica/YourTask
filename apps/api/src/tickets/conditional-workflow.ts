import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Database } from "../db/index.js";
import { requireAuth } from "../auth/sessions.js";
import { accessService, forbidden } from "../access/service.js";
import { canEditTicketTypes } from "../access/type-editor.js";
import { typeService } from "../ticket-types/types.js";
import { schemeService } from "../ticket-types/schemes.js";
import { requireVisibleSpace } from "../spaces/service.js";
import { AppError, problemResponses } from "../errors.js";
import { toRule, type ConditionalRule, type RuleRow } from "./workflow-conditions.js";

export function registerConditionalWorkflow(app: FastifyInstance, db: Database) {
  const access = accessService(db);
  const types = typeService(db);
  const schemes = schemeService(db);
  const params = {
    type: "object",
    required: ["typeId"],
    properties: { typeId: { type: "string", maxLength: 64 } },
  } as const;
  const querystring = {
    type: "object",
    additionalProperties: false,
    properties: { spaceId: { type: "string", maxLength: 64 } },
  } as const;
  const loose = { type: "object", additionalProperties: true } as const;
  async function context(request: Parameters<typeof requireAuth>[0]) {
    const auth = requireAuth(request);
    const { typeId } = request.params as { typeId: string };
    await types.visibleType(auth.user, typeId);
    const requestedSpace = (request.query as { spaceId?: string }).spaceId;
    const space = requestedSpace ? (await requireVisibleSpace(db, auth.user, requestedSpace)).id : "";
    const canEdit =
      auth.user.role === "superadmin"
        ? await canEditTicketTypes(db, auth)
        : space
          ? (await access.spaceRights(auth.user, space)).has("configure")
          : await canEditTicketTypes(db, auth);
    return { typeId, space, canEdit, user: auth.user };
  }
  app.get(
    "/api/v1/ticket-types/:typeId/transition-rules",
    { schema: { params, querystring, response: { 200: loose, ...problemResponses } } },
    async (request) => {
      const { typeId, space, canEdit } = await context(request);
      const rows = (await db
        .prepare("SELECT * FROM conditional_workflow_rules WHERE type_id=? AND space_key=? ORDER BY name,id")
        .all(typeId, space)) as RuleRow[];
      return { items: rows.map(toRule), canEdit };
    },
  );
  app.post(
    "/api/v1/ticket-types/:typeId/transition-rules",
    { schema: { params, querystring, body: loose, response: { 200: loose, ...problemResponses } } },
    async (request) => {
      const { typeId, space, canEdit, user } = await context(request);
      if (!canEdit) throw forbidden("configure");
      const input = request.body as Partial<ConditionalRule>;
      if (
        (input.version !== undefined && (!Number.isInteger(input.version) || input.version < 0)) ||
        (input.id !== undefined && (typeof input.id !== "string" || !input.id || input.id.length > 64))
      )
        throw new AppError(400, "validation_failed", "Use a valid rule id and version");
      if (
        typeof input.name !== "string" ||
        !input.name.trim() ||
        input.name.length > 100 ||
        !Array.isArray(input.tagsAll) ||
        input.tagsAll.length > 50 ||
        input.tagsAll.some((tag) => typeof tag !== "string" || !tag.trim() || tag.length > 60) ||
        !input.fieldsEqual ||
        typeof input.fieldsEqual !== "object" ||
        Array.isArray(input.fieldsEqual) ||
        Object.keys(input.fieldsEqual).length > 100 ||
        (!input.tagsAll.length && !Object.keys(input.fieldsEqual).length) ||
        !Array.isArray(input.statusIds) ||
        !input.statusIds.length ||
        input.statusIds.length > 100 ||
        !Array.isArray(input.requirements) ||
        !input.requirements.length ||
        input.requirements.length > 100
      )
        throw new AppError(400, "validation_failed", "Choose conditions, target statuses and requirements");
      const scheme = await schemes.get(user, typeId, space || null);
      if (input.statusIds.some((id) => !scheme.statuses.some((status) => status.id === id)))
        throw new AppError(400, "validation_failed", "Choose target statuses from this scheme");
      const checkedConditions = await types.checkValues(user, typeId, input.fieldsEqual);
      const allowed = new Set([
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
      ]);
      const fields = (await db
        .prepare("SELECT f.key FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=?")
        .all(typeId)) as { key: string }[];
      for (const requirement of input.requirements) {
        if (!requirement || typeof requirement !== "object" || Array.isArray(requirement))
          throw new AppError(400, "validation_failed", "Choose structured workflow requirements");
        if (requirement.kind === "linked_complete") {
          if (
            typeof requirement.linkTypeId !== "string" ||
            requirement.linkTypeId.length > 64 ||
            !["in", "out"].includes(requirement.direction) ||
            (requirement.minCount !== undefined &&
              (!Number.isInteger(requirement.minCount) || requirement.minCount < 1 || requirement.minCount > 10000)) ||
            (requirement.singleTagged !== undefined &&
              (typeof requirement.singleTagged !== "string" ||
                !requirement.singleTagged.trim() ||
                requirement.singleTagged.length > 60 ||
                (requirement.minCount ?? 1) !== 1)) ||
            (requirement.targetTypeId !== undefined &&
              (typeof requirement.targetTypeId !== "string" ||
                !requirement.targetTypeId ||
                requirement.targetTypeId.length > 64)) ||
            (requirement.requiredFields !== undefined &&
              (!Array.isArray(requirement.requiredFields) ||
                requirement.requiredFields.length > 100 ||
                requirement.requiredFields.some((key) => typeof key !== "string" || key.length > 40))) ||
            (requirement.fieldsEqual !== undefined &&
              (!requirement.fieldsEqual ||
                typeof requirement.fieldsEqual !== "object" ||
                Array.isArray(requirement.fieldsEqual) ||
                Object.keys(requirement.fieldsEqual).length > 100 ||
                Object.entries(requirement.fieldsEqual).some(
                  ([key, value]) =>
                    key.length > 40 ||
                    !(
                      value === null ||
                      typeof value === "number" ||
                      (typeof value === "string" && value.length <= 5000) ||
                      (Array.isArray(value) &&
                        value.length <= 200 &&
                        value.every((item) => typeof item === "string" && item.length <= 64))
                    ),
                )))
          )
            throw new AppError(400, "validation_failed", "Choose a link direction and completion fields");
          if (requirement.targetTypeId !== undefined) await types.visibleType(user, requirement.targetTypeId);
          if (!(await db.prepare("SELECT id FROM link_types WHERE id=?").get(requirement.linkTypeId)))
            throw new AppError(400, "validation_failed", "Choose an existing link type");
        }
        if (
          requirement.kind === "comment" &&
          requirement.outcome &&
          !scheme.statuses.some(
            (status) => input.statusIds!.includes(status.id) && status.outcomes.includes(requirement.outcome!),
          )
        )
          throw new AppError(400, "validation_failed", "Choose an outcome of the target statuses");
        if (
          !requirement ||
          !allowed.has(requirement.kind) ||
          (requirement.kind === "field" && !fields.some((field) => field.key === requirement.fieldKey)) ||
          ((requirement.kind === "people" || requirement.kind === "comment") &&
            !["assignees", "tester", ...(requirement.kind === "people" ? ["customer"] : [])].includes(requirement.role))
        )
          throw new AppError(400, "validation_failed", "Choose supported requirements and fields of this type");
      }
      const id = typeof input.id === "string" && input.id.length <= 64 ? input.id : randomUUID();
      const version = input.version ?? 0;
      const conditions = JSON.stringify({ tagsAll: [...new Set(input.tagsAll)], fieldsEqual: checkedConditions });
      await db.transaction(async () => {
        if (version === 0) {
          const result = await db
            .prepare(
              "INSERT INTO conditional_workflow_rules(id,type_id,space_key,name,conditions_json,status_ids,requirements_json,version) VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING",
            )
            .run(
              id,
              typeId,
              space,
              input.name!.trim(),
              conditions,
              JSON.stringify(input.statusIds),
              JSON.stringify(input.requirements),
            );
          if (!result.changes) throw new AppError(409, "version_conflict", "The rule changed; reload before saving");
        } else {
          const result = await db
            .prepare(
              "UPDATE conditional_workflow_rules SET name=?,conditions_json=?,status_ids=?,requirements_json=?,version=version+1 WHERE id=? AND type_id=? AND space_key=? AND version=?",
            )
            .run(
              input.name!.trim(),
              conditions,
              JSON.stringify(input.statusIds),
              JSON.stringify(input.requirements),
              id,
              typeId,
              space,
              version,
            );
          if (!result.changes) throw new AppError(409, "version_conflict", "The rule changed; reload before saving");
        }
      })();
      return { ...input, id, version: version + 1 };
    },
  );
  app.delete(
    "/api/v1/ticket-types/:typeId/transition-rules/:ruleId",
    {
      schema: {
        params: {
          type: "object",
          required: ["typeId", "ruleId"],
          properties: { typeId: { type: "string", maxLength: 64 }, ruleId: { type: "string", maxLength: 64 } },
        },
        querystring,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version"],
          properties: { version: { type: "integer", minimum: 1 } },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) => {
      const { typeId, space, canEdit } = await context(request);
      if (!canEdit) throw forbidden("configure");
      const { ruleId } = request.params as { ruleId: string };
      const { version } = request.body as { version: number };
      const result = await db
        .prepare("DELETE FROM conditional_workflow_rules WHERE id=? AND type_id=? AND space_key=? AND version=?")
        .run(ruleId, typeId, space, version);
      if (!result.changes) throw new AppError(409, "version_conflict", "The rule changed; reload before removing it");
      return { removed: true };
    },
  );
}
