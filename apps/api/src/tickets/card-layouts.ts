import type { FastifyInstance } from "fastify";
import { requireAuth } from "../auth/sessions.js";
import { accessService, forbidden } from "../access/service.js";
import { canEditTicketTypes } from "../access/type-editor.js";
import { typeService } from "../ticket-types/types.js";
import { requireVisibleSpace } from "../spaces/service.js";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";

export interface CardFieldGroup {
  id: string;
  name: string;
  fieldKeys: string[];
  collapsed: boolean;
}
const groupsSchema = {
  type: "array",
  maxItems: 30,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "name", "fieldKeys", "collapsed"],
    properties: {
      id: { type: "string", minLength: 1, maxLength: 64 },
      name: { type: "string", minLength: 1, maxLength: 100 },
      fieldKeys: { type: "array", maxItems: 100, uniqueItems: true, items: { type: "string", maxLength: 64 } },
      collapsed: { type: "boolean" },
    },
  },
} as const;
export function registerCardLayouts(app: FastifyInstance, db: Database) {
  const access = accessService(db);
  const types = typeService(db);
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
    return { typeId, space, canEdit };
  }
  app.get(
    "/api/v1/ticket-types/:typeId/card-layout",
    {
      schema: {
        params,
        querystring,
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request) => {
      const { typeId, space, canEdit } = await context(request);
      const row = (await db
        .prepare(
          "SELECT groups_json, version, space_key FROM ticket_card_layouts WHERE type_id=? AND space_key IN (?, '') ORDER BY CASE WHEN space_key=? THEN 0 ELSE 1 END LIMIT 1",
        )
        .get(typeId, space, space)) as { groups_json: string; version: number; space_key: string } | undefined;
      return {
        groups: row ? (JSON.parse(row.groups_json) as CardFieldGroup[]) : [],
        version: row?.space_key === space ? row.version : 0,
        inherited: Boolean(row && row.space_key !== space),
        canEdit,
      };
    },
  );
  app.put(
    "/api/v1/ticket-types/:typeId/card-layout",
    {
      schema: {
        params,
        querystring,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["version", "groups"],
          properties: { version: { type: "integer", minimum: 0 }, groups: groupsSchema },
        },
        response: { 200: { type: "object", additionalProperties: true }, ...problemResponses },
      },
    },
    async (request) => {
      const { typeId, space, canEdit } = await context(request);
      if (!canEdit) throw forbidden("configure");
      const { version, groups } = request.body as { version: number; groups: CardFieldGroup[] };
      const fields = (await db
        .prepare("SELECT f.key FROM ticket_type_fields tf JOIN ticket_fields f ON f.id=tf.field_id WHERE tf.type_id=?")
        .all(typeId)) as { key: string }[];
      const allowed = new Set(fields.map((field) => field.key));
      const keys = groups.flatMap((group) => group.fieldKeys);
      if (
        new Set(groups.map((group) => group.id)).size !== groups.length ||
        new Set(keys).size !== keys.length ||
        keys.some((key) => !allowed.has(key)) ||
        groups.some((group) => !group.name.trim())
      )
        throw new AppError(400, "validation_failed", "Use unique groups and fields belonging to this type");
      await db.transaction(async () => {
        if (version === 0) {
          const result = await db
            .prepare(
              "INSERT INTO ticket_card_layouts(type_id,space_key,groups_json,version) VALUES(?,?,?,1) ON CONFLICT(type_id,space_key) DO NOTHING",
            )
            .run(typeId, space, JSON.stringify(groups));
          if (!result.changes)
            throw new AppError(409, "version_conflict", "The card layout changed; reload before saving");
        } else {
          const result = await db
            .prepare(
              "UPDATE ticket_card_layouts SET groups_json=?,version=version+1 WHERE type_id=? AND space_key=? AND version=?",
            )
            .run(JSON.stringify(groups), typeId, space, version);
          if (!result.changes)
            throw new AppError(409, "version_conflict", "The card layout changed; reload before saving");
        }
      })();
      return { groups, version: version + 1, inherited: false, canEdit };
    },
  );
}
