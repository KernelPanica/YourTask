import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Database } from "../db/index.js";
import { requireAdministrator } from "../access/administrator.js";
import { accessService } from "../access/service.js";
import { typeService } from "../ticket-types/types.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { AppError, problemResponses } from "../errors.js";

export async function assertTypeCreationEnabled(db: Database, typeId: string) {
  // Retirement and creation serialize on the same row on PostgreSQL. History remains readable.
  if (isPostgresDatabase(db) && db.inTransaction)
    await db.prepare("SELECT id FROM ticket_types WHERE id=? FOR SHARE").get(typeId);
  const row = (await db
    .prepare("SELECT creation_disabled FROM ticket_type_retirements WHERE type_id=?")
    .get(typeId)) as { creation_disabled: number } | undefined;
  if (row?.creation_disabled)
    throw new AppError(409, "conflict", "This type is retired from creation. Choose an active type.");
}
export function registerTypeRetirement(app: FastifyInstance, db: Database) {
  const types = typeService(db);
  const access = accessService(db);
  const params = {
    type: "object",
    required: ["typeId"],
    properties: { typeId: { type: "string", maxLength: 64 } },
  } as const;
  const loose = { type: "object", additionalProperties: true } as const;
  async function preview(user: Parameters<typeof types.visibleType>[0], typeId: string, targetTypeId: string | null) {
    const source = await types.get(user, typeId);
    const target = targetTypeId ? await types.get(user, targetTypeId) : null;
    if (targetTypeId === typeId) throw new AppError(400, "validation_failed", "Choose another target type");
    const retirement = (await db.prepare("SELECT * FROM ticket_type_retirements WHERE type_id=?").get(typeId)) as
      | { version: number; creation_disabled: number }
      | undefined;
    const tickets = (await db
      .prepare("SELECT id,key,version,status_id,archived_at,deleted_at FROM tickets WHERE type_id=? ORDER BY id")
      .all(typeId)) as {
      id: string;
      key: string;
      version: number;
      status_id: string;
      archived_at: number | null;
      deleted_at: number | null;
    }[];
    const accs = await access.evaluateMany(
      user,
      tickets.map((ticket) => ticket.id),
    );
    const visible = tickets.filter((ticket) => accs.get(ticket.id)?.level === "full");
    const sourceStatuses = (await db
      .prepare(
        "SELECT s.name,s.category,s.id FROM scheme_statuses s JOIN status_schemes ss ON ss.id=s.scheme_id WHERE ss.type_id=? ORDER BY ss.id,s.position",
      )
      .all(typeId)) as { id: string; name: string; category: string }[];
    const targetStatuses = targetTypeId
      ? ((await db
          .prepare(
            "SELECT s.name,s.category,s.id FROM scheme_statuses s JOIN status_schemes ss ON ss.id=s.scheme_id WHERE ss.type_id=? ORDER BY ss.id,s.position",
          )
          .all(targetTypeId)) as { id: string; name: string; category: string }[])
      : [];
    const rules = await db
      .prepare("SELECT id,version FROM conditional_workflow_rules WHERE type_id=? ORDER BY id")
      .all(typeId);
    const fields = (await db
      .prepare(
        "SELECT f.id,f.key,f.name FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=? ORDER BY tf.position",
      )
      .all(typeId)) as { id: string; key: string; name: string }[];
    const parentReferences = await db
      .prepare(
        "SELECT type_id,parent_type_id FROM ticket_type_parents WHERE type_id=? OR parent_type_id=? ORDER BY type_id,parent_type_id",
      )
      .all(typeId, typeId);
    const templateContents = await db
      .prepare(
        "SELECT id,name,description,description_field_ids,creator_as_coordinator,checklist,field_values,tags,updated_at FROM ticket_templates WHERE type_id=? ORDER BY id",
      )
      .all(typeId);
    const snapshot = {
      source,
      target,
      retirement: retirement ?? null,
      tickets: visible,
      sourceStatuses,
      targetStatuses,
      rules,
      fields,
      parentReferences,
      templateContents,
    };
    return {
      typeId,
      targetTypeId,
      creationEnabled: !retirement?.creation_disabled,
      version: retirement?.version ?? 0,
      previewToken: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"),
      limited: user.role !== "superadmin",
      tickets: {
        total: visible.length,
        active: visible.filter((item) => item.deleted_at === null && item.archived_at === null).length,
        archived: visible.filter((item) => item.archived_at !== null).length,
        deleted: visible.filter((item) => item.deleted_at !== null).length,
      },
      fieldsNotInTarget: target ? source.fieldIds.filter((id) => !target.fieldIds.includes(id)) : [],
      statusMapping: sourceStatuses.map((status) => ({
        sourceId: status.id,
        name: status.name,
        targets: targetStatuses.filter((item) => item.name === status.name).map((item) => item.id),
      })),
      dependencies: {
        fields,
        parentTypeReferences: parentReferences,
        coordinator: fields.some((field) => field.key === "coordinator"),
        sharedTeams: fields.some((field) => ["team", "involvedTeams"].includes(field.key)),
        conditionalRuleCount: rules.length,
        accessAndNotifications: "existing ticket ACLs, assignments and notifications are preserved; no grant changes",
        historicalTypeReferences: "retained; no conversion performed",
      },
      templates: source.templates,
      rollups: source.rollups,
      targetRollups: target?.rollups ?? null,
      operations: {
        retireCreation: "explicit opt-in; reversible",
        convertExistingTickets: "not applied; requires a separate mapped migration",
        seedsOrPolicies: "unchanged",
        history: "preserved",
      },
    };
  }
  app.get(
    "/api/v1/ticket-types/:typeId/retirement-preview",
    {
      schema: {
        params,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { targetTypeId: { type: "string", maxLength: 64 } },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = await requireAdministrator(request, db);
      return preview(
        user,
        (request.params as { typeId: string }).typeId,
        (request.query as { targetTypeId?: string }).targetTypeId ?? null,
      );
    },
  );
  app.post(
    "/api/v1/ticket-types/:typeId/retirement",
    {
      schema: {
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version", "previewToken", "creationDisabled"],
          properties: {
            version: { type: "integer", minimum: 0 },
            previewToken: { type: "string", minLength: 64, maxLength: 64 },
            creationDisabled: { type: "boolean" },
            targetTypeId: { type: ["string", "null"], maxLength: 64 },
          },
        },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = await requireAdministrator(request, db);
      const { typeId } = request.params as { typeId: string };
      const input = request.body as {
        version: number;
        previewToken: string;
        creationDisabled: boolean;
        targetTypeId?: string | null;
      };
      return db.transaction(async () => {
        if (isPostgresDatabase(db)) await db.prepare("SELECT id FROM ticket_types WHERE id=? FOR UPDATE").get(typeId);
        const current = await preview(user, typeId, input.targetTypeId ?? null);
        if (current.previewToken !== input.previewToken || current.version !== input.version)
          throw new AppError(409, "version_conflict", "The retirement preview changed; preview again before applying");
        if (input.version === 0) {
          const result = await db
            .prepare(
              "INSERT INTO ticket_type_retirements(type_id,target_type_id,creation_disabled,version,updated_by,updated_at) VALUES(?,?,?,1,?,?) ON CONFLICT(type_id) DO NOTHING",
            )
            .run(typeId, input.targetTypeId ?? null, Number(input.creationDisabled), user.id, Date.now());
          if (!result.changes) throw new AppError(409, "version_conflict", "The retirement option changed");
        } else {
          const result = await db
            .prepare(
              "UPDATE ticket_type_retirements SET target_type_id=?,creation_disabled=?,version=version+1,updated_by=?,updated_at=? WHERE type_id=? AND version=?",
            )
            .run(
              input.targetTypeId ?? null,
              Number(input.creationDisabled),
              user.id,
              Date.now(),
              typeId,
              input.version,
            );
          if (!result.changes) throw new AppError(409, "version_conflict", "The retirement option changed");
        }
        return preview(user, typeId, input.targetTypeId ?? null);
      })();
    },
  );
}
