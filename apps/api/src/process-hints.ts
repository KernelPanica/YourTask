import { mapSeries } from "./db/series.js";
import { requireAdministrator } from "./access/administrator.js";
import { navigationUrl } from "./navigation-url.js";
import type { FastifyPluginAsync } from "fastify";
import { requireAuth, type UserRow } from "./auth/sessions.js";
import { accessService } from "./access/service.js";
import type { Database } from "./db/index.js";
import { visibleSql } from "./directory/common.js";
import { AppError, problemResponses } from "./errors.js";

type Kind = "type" | "status" | "field";
interface Target {
  kind: Kind;
  targetId: string;
  name: string;
  spaceId?: string | null;
  canEdit: boolean;
}
interface Hint extends Target {
  textRu: string;
  textEn: string;
  regulationUrl: string | null;
}
interface Input {
  textRu: string;
  textEn: string;
  regulationUrl?: string | null;
}

/** Validate against the public installation URL, including its optional mount path. */
function regulationTarget(value: string, wikiBase?: string): string | null {
  const target = navigationUrl(value);
  if (!target || !wikiBase) return null;
  const url = new URL(target);
  const base = new URL(wikiBase);
  const mount = base.pathname.replace(/\/+$/, "");
  if (url.protocol !== "https:" || url.origin !== base.origin) return null;
  if (
    mount &&
    (/%(?:2f|5c|25)/i.test(url.pathname) || (url.pathname !== mount && !url.pathname.startsWith(mount + "/")))
  )
    return null;
  return target;
}

export function processHintService(db: Database, wikiBase?: string) {
  async function targets(user: UserRow): Promise<Target[]> {
    const spaces = await accessService(db).visibleSpaceIds(user);
    const catalog = async (table: string, kind: Kind) =>
      (
        (await db.prepare(`SELECT id AS "targetId", name FROM ${table} WHERE ${visibleSql(user)}`).all()) as Omit<
          Target,
          "kind"
        >[]
      ).map((row) => ({ ...row, kind, canEdit: user.role === "superadmin" }));
    const statuses = (await db
      .prepare(
        `SELECT s.id AS "targetId", s.name || ' · ' || t.name || CASE WHEN sp.name IS NULL THEN '' ELSE ' · ' || sp.name END AS name, sc.space_id AS "spaceId" FROM scheme_statuses s JOIN status_schemes sc ON sc.id = s.scheme_id JOIN ticket_types t ON t.id = sc.type_id LEFT JOIN spaces sp ON sp.id = sc.space_id WHERE ${visibleSql(user, "t.is_test")}`,
      )
      .all()) as { targetId: string; name: string; spaceId: string | null }[];
    return [
      ...(await catalog("ticket_types", "type")),
      ...(await catalog("ticket_fields", "field")),
      ...(await mapSeries(
        statuses.filter((s) => !s.spaceId || spaces === "all" || spaces.has(s.spaceId)),
        async ({ targetId, name, spaceId }) => ({
          kind: "status" as const,
          targetId,
          name,
          spaceId,
          canEdit:
            user.role === "superadmin" ||
            Boolean(spaceId && (await accessService(db).spaceRights(user, spaceId)).has("configure")),
        }),
      )),
    ];
  }
  async function requireTarget(user: UserRow, kind: Kind, id: string) {
    const target = (await targets(user)).find((t) => t.kind === kind && t.targetId === id);
    if (!target) throw new AppError(404, "not_found", "Process guidance target not found");
    return target;
  }
  async function editableTarget(user: UserRow, kind: Kind, id: string) {
    const target = await requireTarget(user, kind, id);
    if (!target.canEdit)
      throw new AppError(403, "forbidden", "Configuring this process guidance requires the configure right");
    return target;
  }
  return {
    target: requireTarget,
    async list(user: UserRow) {
      const allowed = await targets(user);
      const rows = (await db
        .prepare(
          `SELECT kind, target_id AS "targetId", text_ru AS "textRu", text_en AS "textEn", regulation_url AS "regulationUrl" FROM process_hints WHERE ${visibleSql(user)} ORDER BY is_test DESC`,
        )
        .all()) as Hint[];
      const seen = new Set<string>();
      const items = rows.flatMap((row) => {
        const target = allowed.find((t) => t.kind === row.kind && t.targetId === row.targetId);
        const key = `${row.kind}:${row.targetId}`;
        if (!target || seen.has(key)) return [];
        seen.add(key);
        return [
          {
            ...row,
            ...target,
            regulationUrl: row.regulationUrl ? regulationTarget(row.regulationUrl, wikiBase) : null,
          },
        ];
      });
      return { items, targets: allowed };
    },
    async save(user: UserRow, kind: Kind, targetId: string, input: Input) {
      return await db.transaction(async () => {
        const target = await editableTarget(user, kind, targetId);
        const textRu = input.textRu.trim();
        const textEn = input.textEn.trim();
        if (!textRu && !textEn)
          throw new AppError(400, "validation_failed", "Enter process guidance in Russian or English");
        const value = input.regulationUrl?.trim();
        const regulationUrl = value ? regulationTarget(value, wikiBase) : null;
        if (value && !regulationUrl)
          throw new AppError(400, "validation_failed", "Use an HTTPS URL from the configured YourWiki installation", [
            { field: "regulationUrl", message: "URL must belong to the configured YourWiki" },
          ]);
        await db
          .prepare(
            `INSERT INTO process_hints(kind,target_id,text_ru,text_en,regulation_url,is_test,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(kind,target_id,is_test) DO UPDATE SET text_ru=excluded.text_ru,text_en=excluded.text_en,regulation_url=excluded.regulation_url,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
          )
          .run(kind, targetId, textRu, textEn, regulationUrl, user.isTest ? 1 : 0, user.id, Date.now());
        return { ...target, textRu, textEn, regulationUrl };
      })();
    },
    async remove(user: UserRow, kind: Kind, targetId: string) {
      await editableTarget(user, kind, targetId);
      await db
        .prepare("DELETE FROM process_hints WHERE kind = ? AND target_id = ? AND is_test = ?")
        .run(kind, targetId, user.isTest ? 1 : 0);
    },
  };
}

export const processHintRoutes: FastifyPluginAsync<{ db: Database; wikiBase: string | undefined }> = async (
  app,
  { db, wikiBase },
) => {
  const service = processHintService(db, wikiBase);
  async function editor(request: Parameters<typeof requireAuth>[0], kind: Kind, targetId: string) {
    const { user } = requireAuth(request);
    const target = await service.target(user, kind, targetId);
    if (!target.spaceId || user.role === "superadmin") await requireAdministrator(request, db);
    else if (!target.canEdit)
      throw new AppError(403, "forbidden", "Configuring this process guidance requires the configure right");
    return user;
  }
  const params = {
    type: "object",
    required: ["kind", "targetId"],
    properties: {
      kind: { type: "string", enum: ["type", "status", "field"] },
      targetId: { type: "string", minLength: 1, maxLength: 200 },
    },
  };
  const targetSchema = {
    type: "object",
    required: ["kind", "targetId", "name", "canEdit"],
    properties: {
      kind: { type: "string", enum: ["type", "status", "field"] },
      targetId: { type: "string" },
      name: { type: "string" },
      canEdit: { type: "boolean" },
      spaceId: { type: ["string", "null"] },
    },
  };
  const hintSchema = {
    ...targetSchema,
    required: [...targetSchema.required, "textRu", "textEn", "regulationUrl"],
    properties: {
      ...targetSchema.properties,
      textRu: { type: "string" },
      textEn: { type: "string" },
      regulationUrl: { type: ["string", "null"] },
    },
  };
  app.get(
    "/api/v1/process-hints",
    {
      schema: {
        tags: ["process-hints"],
        summary: "Visible process guidance and its catalog targets",
        response: {
          200: {
            type: "object",
            required: ["items", "targets"],
            properties: {
              items: { type: "array", items: hintSchema },
              targets: { type: "array", items: targetSchema },
            },
          },
          ...problemResponses,
        },
      },
    },
    async (request) => await service.list(requireAuth(request).user),
  );
  app.put(
    "/api/v1/process-hints/:kind/:targetId",
    {
      schema: {
        tags: ["process-hints"],
        summary: "Configure process guidance (global administrator with MFA, or scoped configure right)",
        params,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["textRu", "textEn"],
          properties: {
            textRu: { type: "string", maxLength: 4000 },
            textEn: { type: "string", maxLength: 4000 },
            regulationUrl: { type: ["string", "null"], maxLength: 2048 },
          },
        },
        response: { 200: hintSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { kind, targetId } = request.params as { kind: Kind; targetId: string };
      const user = await editor(request, kind, targetId);
      return await service.save(user, kind, targetId, request.body as Input);
    },
  );
  app.delete(
    "/api/v1/process-hints/:kind/:targetId",
    {
      schema: {
        tags: ["process-hints"],
        summary: "Remove process guidance (global administrator with MFA, or scoped configure right)",
        params,
        response: { ...problemResponses },
      },
    },
    async (request, reply) => {
      const { kind, targetId } = request.params as { kind: Kind; targetId: string };
      const user = await editor(request, kind, targetId);
      await service.remove(user, kind, targetId);
      return reply.code(204).send();
    },
  );
};
